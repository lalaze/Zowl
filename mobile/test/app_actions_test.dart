import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:zowl_mobile/core/theme.dart';
import 'package:zowl_mobile/core/api.dart';
import 'package:zowl_mobile/core/models.dart';
import 'package:zowl_mobile/core/providers.dart';
import 'package:zowl_mobile/features/common/feedback.dart';
import 'package:zowl_mobile/features/imports/import_screen.dart';
import 'package:zowl_mobile/features/imports/notification_capture_screen.dart';
import 'package:zowl_mobile/features/transactions/transaction_detail_screen.dart';
import 'package:zowl_mobile/features/transactions/transaction_list_screen.dart';
import 'package:zowl_mobile/main.dart';

import 'support/fixtures.dart';
import 'support/test_harness.dart';

const _offline = ApiException(
  statusCode: 0,
  code: 'NETWORK',
  message: 'Offline',
);

Future<FakeZowlRepository> _open(WidgetTester tester, String route) async {
  await tester.binding.setSurfaceSize(const Size(390, 844));
  addTearDown(() => tester.binding.setSurfaceSize(null));
  final harness = await MobileTestHarness.create();
  harness.repository.user = SessionUser.fromJson({
    ...testUserJson,
    'role': 'admin',
  });
  await tester.pumpWidget(
    ProviderScope(
      overrides: harness.overrides,
      retry: (_, _) => null,
      child: const ZowlApp(),
    ),
  );
  await tester.pumpAndSettle();
  final router = ProviderScope.containerOf(
    tester.element(find.byType(ZowlApp)),
  ).read(routerProvider);
  if (route == '/settings' || route == '/transactions') {
    router.go(route);
  } else {
    router.push(route);
  }
  await tester.pumpAndSettle();
  return harness.repository;
}

Future<void> _tap(WidgetTester tester, String label) async {
  final target = find.text(label).last;
  await tester.ensureVisible(target);
  await tester.pumpAndSettle();
  await tester.tap(target);
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 500));
}

void main() {
  testWidgets('account management returns to the settings row that opened it', (
    tester,
  ) async {
    await _open(tester, '/settings');
    await _tap(tester, 'Account management');
    expect(find.text('System accounts'), findsOneWidget);
    expect(find.byType(BackButton), findsOneWidget);
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('Account management').hitTestable(), findsOneWidget);
    await _tap(tester, 'Account management');
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('Personal details'), findsOneWidget);
  });

  testWidgets('returning from screenshot entry preserves the manual draft', (
    tester,
  ) async {
    await _open(tester, '/transactions/new');
    await tester.enterText(find.byType(TextFormField).first, '12.34');
    await tester.tap(find.byTooltip('Recognize screenshots'));
    await tester.pumpAndSettle();
    expect(find.text('Record a payment screenshot'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('12.34'), findsOneWidget);
  });

  testWidgets('a failed save says so beside the button, wherever the form is', (
    tester,
  ) async {
    final repo = await _open(tester, '/transactions/new');
    repo.createHandler = (_) async => throw _offline;
    await tester.enterText(find.byType(TextFormField).first, '12.34');
    await tester.tap(find.text('Confirm and post'));
    await tester.pumpAndSettle();
    expect(find.text('Offline').hitTestable(), findsOneWidget);
    expect(
      tester.getBottomLeft(find.text('Offline')).dy,
      lessThan(tester.getTopLeft(find.text('Confirm and post')).dy),
    );
    expect(find.text('12.34'), findsOneWidget);
  });

  testWidgets('voiding names the payment and is not coloured as a plain step', (
    tester,
  ) async {
    await _open(tester, '/transactions/tx-1');
    await _tap(tester, 'Void');
    expect(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.text('-¥35.80'),
      ),
      findsOneWidget,
    );
    final confirm = find.widgetWithText(FilledButton, 'Confirm void');
    expect(
      tester.widget<FilledButton>(confirm).style?.backgroundColor?.resolve({}),
      tester.element(confirm).ze.danger,
    );
  });

  testWidgets('failed conflict reload leaves the amendment ready to retry', (
    tester,
  ) async {
    final repo = await _open(tester, '/transactions/tx-1');
    await _tap(tester, 'Amend transaction');
    await tester.enterText(find.byType(TextFormField).first, '21.76');
    repo.amendHandler = (_, _) async => throw const ApiException(
      statusCode: 409,
      code: 'CONFLICT',
      message: 'Conflict',
      data: {'status': 'revision_conflict'},
    );
    repo.transactionHandler = (_) async => throw _offline;
    await _tap(tester, 'Save amendment');
    expect(find.text('Offline'), findsOneWidget);
    expect(find.text('21.76'), findsOneWidget);
    expect(find.text('Save amendment').hitTestable(), findsOneWidget);
  });

  testWidgets(
    'a slow void cannot be confirmed twice and a failure allows retry',
    (tester) async {
      final repo = await _open(tester, '/transactions/tx-1');
      final pending = Completer<Map<String, dynamic>>();
      repo.voidHandler = (_, _, _) => pending.future;
      await _tap(tester, 'Void');
      await _tap(tester, 'Confirm void');
      await tester.tap(find.text('Void'));
      await tester.pump();
      pending.completeError(_offline);
      await tester.pumpAndSettle();
      expect(find.text('Confirm void'), findsNothing);
      expect(find.text('Offline'), findsOneWidget);
      await _tap(tester, 'Void');
      expect(find.text('Confirm void'), findsOneWidget);
    },
  );

  testWidgets('a failed payment candidate edit keeps the draft for retry', (
    tester,
  ) async {
    final repo = await _open(tester, '/imports/notifications');
    final pending = Completer<NotificationCaptureItem>();
    repo.updateNotificationCaptureHandler = (_, _) => pending.future;
    await _tap(tester, 'Edit');
    final amount = find.widgetWithText(TextFormField, 'Amount');
    await tester.enterText(amount, '41.25');
    await _tap(tester, 'Save changes');
    await tester.tap(find.text('Save changes'));
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(repo.notificationCaptureInputs, hasLength(1));
    pending.completeError(_offline);
    await tester.pumpAndSettle();
    expect(find.text('41.25'), findsOneWidget);
    expect(find.text('Offline'), findsOneWidget);
    repo.updateNotificationCaptureHandler = null;
    await _tap(tester, 'Save changes');
    await tester.pumpAndSettle();
    expect(repo.notificationCaptureInputs.last['amountMinor'], 4125);
    expect(find.text('Edit payment candidate'), findsNothing);
  });

  testWidgets('receipt field save sends one request and keeps failed input', (
    tester,
  ) async {
    final repo = await _open(tester, '/imports/screenshots/job-1');
    final pending = Completer<RecognitionItem>();
    repo.updateRecognitionHandler = (_, _, _) => pending.future;
    await _tap(tester, 'Edit fields');
    await tester.enterText(find.widgetWithText(TextField, 'Amount'), '13.02');
    await _tap(tester, 'Save and recheck');
    await tester.tap(find.text('Save and recheck'));
    pending.completeError(_offline);
    await tester.pumpAndSettle();
    expect(repo.recognitionInputs, hasLength(1));
    expect(find.text('13.02'), findsOneWidget);
    expect(find.text('Offline'), findsOneWidget);
  });

  for (final (name, route, open, save, setHandler) in [
    (
      'payment candidate',
      '/imports/notifications',
      'Edit',
      'Save changes',
      (FakeZowlRepository repo, Completer<Never> reply) =>
          repo.updateNotificationCaptureHandler = (_, _) => reply.future,
    ),
    (
      'receipt',
      '/imports/screenshots/job-1',
      'Edit fields',
      'Save and recheck',
      (FakeZowlRepository repo, Completer<Never> reply) =>
          repo.updateRecognitionHandler = (_, _, _) => reply.future,
    ),
  ]) {
    testWidgets('an unreadable reply does not trap the $name editor', (
      tester,
    ) async {
      final repo = await _open(tester, route);
      final reply = Completer<Never>();
      setHandler(repo, reply);
      await _tap(tester, open);
      await _tap(tester, save);
      final time = find.text('Transaction time').last;
      await tester.ensureVisible(time);
      await tester.tap(time, warnIfMissed: false);
      await tester.pumpAndSettle();
      expect(find.byType(DatePickerDialog), findsNothing);
      reply.completeError(const FormatException('bad reply'));
      await tester.pumpAndSettle();
      expect(find.text('Request failed. Try again later'), findsOneWidget);
      await tester.binding.handlePopRoute();
      await tester.pumpAndSettle();
      expect(find.text(save), findsNothing);
    });
  }

  testWidgets('receipt decisions cannot race or reload a closed review', (
    tester,
  ) async {
    final repo = await _open(tester, '/imports/screenshots/job-1');
    final pending = Completer<RecognitionItem>();
    repo.updateRecognitionHandler = (_, _, _) => pending.future;
    await _tap(tester, 'Skip');
    await tester.tap(find.text('Skip'));
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    pending.complete(testRecognitionItem);
    await tester.pumpAndSettle();
    expect(repo.recognitionInputs, hasLength(1));
    expect(find.text('Balance this month'), findsOneWidget);
  });

  testWidgets('receipt edit reports offline categories and allows retry', (
    tester,
  ) async {
    final repo = await _open(tester, '/imports/screenshots/job-1');
    repo.categoriesHandler = () async => throw _offline;
    await _tap(tester, 'Edit fields');
    expect(find.text('Offline'), findsOneWidget);
    repo.categoriesHandler = null;
    await _tap(tester, 'Edit fields');
    expect(find.text('Edit transaction'), findsOneWidget);
  });

  testWidgets('offline filters can be opened again after reconnecting', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    harness.repository.categoriesHandler = () async => throw _offline;
    await tester.pumpWidget(harness.screen(const TransactionListScreen()));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('More filters'));
    await tester.pumpAndSettle();
    expect(find.text('Offline'), findsOneWidget);
    harness.repository.categoriesHandler = null;
    await tester.tap(find.byTooltip('More filters'));
    await tester.pumpAndSettle();
    expect(find.text('Filter transactions'), findsOneWidget);
  });

  testWidgets('a failed ledger refresh keeps the categories to filter with', (
    tester,
  ) async {
    final repo = await _open(tester, '/transactions');
    repo.categoriesHandler = () async => throw _offline;
    refreshLedgerIn(
      ProviderScope.containerOf(tester.element(find.byType(ZowlApp))),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('More filters'));
    await tester.pumpAndSettle();
    expect(find.text('Filter transactions'), findsOneWidget);
    expect(find.widgetWithText(ChoiceChip, 'Food'), findsOneWidget);
  });
  testWidgets(
    'language and sign out remain reachable after rotating settings',
    (tester) async {
      await _open(tester, '/settings');
      for (final (sheet, action) in [
        ('Language', 'English'),
        ('Account and session', 'Sign out'),
      ]) {
        await _tap(tester, sheet);
        tester.platformDispatcher.textScaleFactorTestValue = 2;
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        await tester.binding.setSurfaceSize(const Size(740, 320));
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.text(action).last);
        await tester.pumpAndSettle();
        expect(find.text(action).last.hitTestable(), findsOneWidget);
        await tester.tap(find.text(action).last);
        await tester.pumpAndSettle();
        if (sheet == 'Language') {
          await tester.binding.handlePopRoute();
          tester.platformDispatcher.clearTextScaleFactorTestValue();
          await tester.binding.setSurfaceSize(const Size(390, 844));
          await tester.pumpAndSettle();
        }
      }
      expect(find.text('Welcome back'), findsOneWidget);
    },
  );

  testWidgets(
    'duplicate details are readable before choosing whether to post',
    (tester) async {
      await _open(tester, '/imports/notifications');
      await _tap(tester, 'Post');
      tester.platformDispatcher.textScaleFactorTestValue = 1.5;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await tester.binding.setSurfaceSize(const Size(740, 320));
      await tester.pumpAndSettle();
      final explanation = find.textContaining('A bank debit');
      await tester.ensureVisible(explanation);
      await tester.pumpAndSettle();
      expect(
        tester.getBottomLeft(explanation).dy,
        lessThanOrEqualTo(tester.getTopLeft(find.text('Cancel')).dy),
      );
      await tester.tap(find.text('Cancel'));
      await tester.pumpAndSettle();
      expect(find.text('Post anyway'), findsNothing);
    },
  );

  testWidgets('leaving the inbox while skipping still refreshes pending work', (
    tester,
  ) async {
    final repo = await _open(tester, '/imports/notifications');
    final pending = Completer<Map<String, dynamic>>();
    repo.confirmNotificationCaptureHandler = (_, _, _) => pending.future;
    await _tap(tester, 'Skip');
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    final container = ProviderScope.containerOf(
      tester.element(find.byType(ZowlApp)),
    );
    repo.notificationCapturePage = const NotificationCapturePage(
      items: [],
      pagination: Pagination(page: 1, limit: 20, total: 0, totalPages: 1),
      pendingCount: 0,
    );
    pending.complete({'status': 'completed'});
    await tester.pumpAndSettle();
    final account = container.read(currentAccount);
    expect(await container.read(pendingReviewCountProvider(account).future), 0);
  });
  testWidgets('adding a missing merchant keeps the name if posting fails', (
    tester,
  ) async {
    final repo = await _open(tester, '/imports/notifications');
    repo.notificationCapturePage = const NotificationCapturePage(
      items: [
        NotificationCaptureItem(
          id: 'missing',
          platform: 'alipay',
          notificationPostedAt: '2026-07-18T04:30:00Z',
          transactionTime: '2026-07-18T04:30:00Z',
          amountMinor: 1800,
          currency: 'CNY',
          confidenceBasisPoints: 9000,
          duplicateStatus: 'unique',
          status: 'reviewing',
        ),
      ],
      pagination: Pagination(page: 1, limit: 20, total: 1, totalPages: 1),
      pendingCount: 1,
    );
    final c = ProviderScope.containerOf(tester.element(find.byType(ZowlApp)));
    c.invalidate(notificationCapturePageProvider);
    await tester.pumpAndSettle();
    await _tap(tester, '+ Add merchant');
    final pending = Completer<Map<String, dynamic>>();
    repo.quickConfirmNotificationCaptureHandler = (_, _) => pending.future;
    await tester.enterText(find.byType(TextField), 'Rain Cafe');
    await _tap(tester, 'Save and post');
    pending.completeError(_offline);
    await tester.pumpAndSettle();
    expect(find.text('Rain Cafe'), findsOneWidget);
    expect(find.text('Offline'), findsOneWidget);
    repo.quickConfirmNotificationCaptureHandler = (_, _) =>
        Future.error(const FormatException('bad reply'));
    await _tap(tester, 'Save and post');
    await tester.pumpAndSettle();
    expect(find.text('Request failed. Try again later'), findsOneWidget);
    repo.quickConfirmNotificationCaptureHandler = null;
    await _tap(tester, 'Save and post');
    await tester.pumpAndSettle();
    expect(find.text('Add merchant'), findsNothing);
    expect(repo.notificationCaptureInputs.last['merchantName'], 'Rain Cafe');
  });

  testWidgets('a payment notification opens the inbox above home', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    harness.capture.pendingRouteForTest = '/imports/notifications';
    await tester.pumpWidget(
      ProviderScope(
        overrides: harness.overrides,
        retry: (_, _) => null,
        child: const ZowlApp(),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Payment candidates'), findsOneWidget);
    expect(find.byType(BackButton), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('Balance this month'), findsOneWidget);
  });
  testWidgets(
    'a long duplicate match can scroll to the amount before posting',
    (tester) async {
      final repo = await _open(tester, '/transactions/new');
      repo.transactionValue = TransactionItem.fromJson({
        ...testTransactionJson,
        'merchantName': 'Long shop name ' * 7,
      });
      repo.createHandler = (_) async => throw const ApiException(
        statusCode: 409,
        code: 'NEEDS_REVIEW',
        message: 'Duplicate',
        data: {
          'status': 'needs_review',
          'assessmentDigest': 'digest',
          'assessment': {'matchedTransactionId': 'tx-1'},
        },
      );
      await tester.enterText(find.byType(TextFormField).first, '35.80');
      await _tap(tester, 'Confirm and post');
      await tester.binding.setSurfaceSize(const Size(320, 640));
      tester.platformDispatcher.textScaleFactorTestValue = 1.5;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      final message = find.textContaining('Matching transaction:');
      final before = tester.getTopLeft(message).dy;
      await tester.dragFrom(
        tester.getCenter(find.byType(AlertDialog)),
        const Offset(0, -1100),
      );
      await tester.pump(const Duration(seconds: 1));
      expect(tester.getTopLeft(message).dy, lessThan(before));
      expect(
        tester.getBottomLeft(message).dy,
        lessThanOrEqualTo(tester.getTopLeft(find.text('Go back and edit')).dy),
      );
      await tester.tap(find.text('Go back and edit'));
      await tester.pumpAndSettle();
      expect(repo.createInputs, hasLength(1));
      expect(find.text('35.80'), findsOneWidget);
    },
  );
  testWidgets('opening an auto-post limit preserves fractional yuan', (
    tester,
  ) async {
    final repo = await _open(tester, '/settings/payment-capture');
    repo.notificationCaptureSettingsValue = const NotificationCaptureSettings(
      autoPostMaxAmountMinor: 12345,
      autoPostTrustedMaxAmountMinor: 45678,
    );
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.text('Auto-post limit per transaction'),
      380,
      scrollable: find.byType(Scrollable).first,
    );
    await _tap(tester, 'Auto-post limit per transaction');
    expect(find.text('123.45'), findsOneWidget);
    await _tap(tester, 'Save');
    expect(
      repo.notificationCaptureSettingsInputs.single['autoPostMaxAmountMinor'],
      12345,
    );
  });

  testWidgets('a failed auto-post limit save keeps the amount for retry', (
    tester,
  ) async {
    final repo = await _open(tester, '/settings/payment-capture');
    final pending = Completer<NotificationCaptureSettings>();
    repo.updateNotificationCaptureSettingsHandler = (_) => pending.future;
    await tester.scrollUntilVisible(
      find.text('Trusted merchant auto-post limit'),
      380,
      scrollable: find.byType(Scrollable).first,
    );
    await _tap(tester, 'Trusted merchant auto-post limit');
    await tester.enterText(find.byType(TextField), '125.12');
    await _tap(tester, 'Save');
    pending.completeError(_offline);
    await tester.pumpAndSettle();
    expect(find.text('125.12'), findsOneWidget);
    expect(find.textContaining('Offline'), findsOneWidget);
    repo.updateNotificationCaptureSettingsHandler = null;
    await _tap(tester, 'Save');
    await tester.pumpAndSettle();
    expect(
      repo
          .notificationCaptureSettingsInputs
          .last['autoPostTrustedMaxAmountMinor'],
      12512,
    );
    expect(find.byType(AlertDialog), findsNothing);
  });

  for (final (input, expected) in [('.5', 50), ('12.', 1200)]) {
    testWidgets('auto-post limit saves $input in cents', (tester) async {
      final repo = await _open(tester, '/settings/payment-capture');
      await tester.scrollUntilVisible(
        find.text('Auto-post limit per transaction'),
        380,
        scrollable: find.byType(Scrollable).first,
      );
      await _tap(tester, 'Auto-post limit per transaction');
      await tester.enterText(find.byType(TextField), input);
      await _tap(tester, 'Save');
      expect(
        repo.notificationCaptureSettingsInputs.single['autoPostMaxAmountMinor'],
        expected,
      );
    });
  }

  testWidgets(
    'auto-post limit rejects scientific notation and more than two decimal places',
    (tester) async {
      final repo = await _open(tester, '/settings/payment-capture');
      await tester.scrollUntilVisible(
        find.text('Auto-post limit per transaction'),
        380,
        scrollable: find.byType(Scrollable).first,
      );
      await _tap(tester, 'Auto-post limit per transaction');

      for (final (input, message) in [
        ('1e3', 'Enter an amount between 0 and 1000000'),
        ('12.345', 'Up to two decimal places'),
        ('-10', 'Enter an amount between 0 and 1000000'),
      ]) {
        await tester.enterText(find.byType(TextField), input);
        await _tap(tester, 'Save');
        expect(repo.notificationCaptureSettingsInputs, isEmpty, reason: input);
        expect(find.text(message), findsOneWidget);
      }
      await tester.enterText(find.byType(TextField), '0');
      await _tap(tester, 'Save');
      expect(
        repo.notificationCaptureSettingsInputs.single['autoPostMaxAmountMinor'],
        0,
      );
    },
  );

  testWidgets(
    'void confirmation keeps large amount and time readable at 2x text scale',
    (tester) async {
      for (final family in ['Nunito', 'Roboto']) {
        final loader = FontLoader(family);
        for (final weight in [
          'Regular',
          'Medium',
          'SemiBold',
          'Bold',
          'ExtraBold',
          'Black',
        ]) {
          loader.addFont(rootBundle.load('assets/fonts/Nunito-$weight.ttf'));
        }
        await loader.load();
      }
      await tester.binding.setSurfaceSize(const Size(360, 800));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final harness = await MobileTestHarness.create();
      harness.repository.transactionValue = TransactionItem.fromJson({
        ...testTransactionJson,
        'amountMinor': 1234567890,
        'currency': 'CNY',
        'merchantName': 'Long Name Chain Store West Lake Branch',
      });
      await tester.pumpWidget(
        harness.screen(
          const TransactionDetailScreen(id: 'tx-1'),
          textScale: 2.0,
        ),
      );
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(find.text('Void'), 200);
      await tester.pumpAndSettle();
      await tester.tap(find.text('Void'));
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      final dialogPayment = find.byType(DialogPayment);
      expect(dialogPayment, findsOneWidget);
      // Both at their full size, inside the dialog, neither over the other.
      final dialog = tester.getRect(find.byType(AlertDialog));
      final time = find.descendant(
        of: dialogPayment,
        matching: find.textContaining(RegExp(r'\d:\d\d')),
      );
      final amount = find.descendant(
        of: dialogPayment,
        matching: find.textContaining('12,345,678.90'),
      );
      expect(tester.getRect(time).size, tester.getSize(time));
      expect(tester.getRect(time).height, greaterThanOrEqualTo(24));
      expect(tester.getRect(amount).height, greaterThanOrEqualTo(24));
      for (final part in [time, amount]) {
        expect(tester.getRect(part).left, greaterThan(dialog.left));
        expect(tester.getRect(part).right, lessThan(dialog.right));
      }
      expect(tester.getRect(time).overlaps(tester.getRect(amount)), isFalse);
    },
  );

  testWidgets(
    'import screen pull to refresh while offline does not throw uncaught error',
    (tester) async {
      final harness = await MobileTestHarness.create();
      await tester.pumpWidget(harness.screen(const ImportScreen()));
      await tester.pumpAndSettle();

      harness.repository.jobsHandler = () async => throw _offline;
      harness.repository.notificationCapturesHandler = () async =>
          throw _offline;
      await tester.fling(
        find.byType(CustomScrollView),
        const Offset(0, 400),
        1000,
      );
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      expect(find.byType(RefreshProgressIndicator), findsNothing);
    },
  );

  testWidgets(
    'review inbox pull to refresh ends as soon as the request fails',
    (tester) async {
      final harness = await MobileTestHarness.create();
      await tester.pumpWidget(
        ZowlScope(
          overrides: harness.overrides,
          child: const MaterialApp(
            home: AfterSessionCheck(child: NotificationCaptureScreen()),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));

      harness.repository.notificationCapturesHandler = () async =>
          throw _offline;
      await tester.fling(
        find.byType(CustomScrollView),
        const Offset(0, 400),
        1000,
      );
      // The spinner takes a few frames to arrive and to leave.
      for (var i = 0; i < 6; i++) {
        await tester.pump(const Duration(milliseconds: 300));
      }

      expect(find.byType(RefreshProgressIndicator), findsNothing);

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    },
  );

  testWidgets(
    'transaction filters report offline categories at once',
    (tester) async {
      final harness = await MobileTestHarness.create();
      harness.repository.categoriesHandler = () async => throw _offline;
      await tester.pumpWidget(
        ZowlScope(
          overrides: harness.overrides,
          child: const MaterialApp(
            home: AfterSessionCheck(child: TransactionListScreen()),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));

      await tester.tap(find.byTooltip('More filters'));
      await tester.pump(const Duration(milliseconds: 500));

      expect(find.text('Offline'), findsOneWidget);

      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    },
  );

  testWidgets(
    'signing out and back into the same account refreshes recognition provider info',
    (tester) async {
      final harness = await MobileTestHarness.create();
      var calls = 0;
      harness.repository.providerHandler = () async {
        calls++;
        return RecognitionProviderInfo(
          id: 'prov-$calls',
          label: 'Provider V$calls',
          sendsImagesToThirdParty: calls > 1,
          disclosure: 'Disclosure V$calls',
          retentionPolicy: 'Policy V$calls',
        );
      };
      await tester.pumpWidget(
        ProviderScope(
          overrides: harness.overrides,
          retry: (_, _) => null,
          child: const ZowlApp(),
        ),
      );
      await tester.pumpAndSettle();
      final container = ProviderScope.containerOf(
        tester.element(find.byType(ZowlApp)),
      );
      container.read(routerProvider).push('/imports');
      await tester.pumpAndSettle();
      expect(find.textContaining('Provider V1'), findsOneWidget);

      await container.read(authControllerProvider.notifier).logout();
      await tester.pumpAndSettle();
      await container
          .read(authControllerProvider.notifier)
          .login(testUser.email, 'password123456');
      await tester.pumpAndSettle();
      container.read(routerProvider).push('/imports');
      await tester.pumpAndSettle();

      expect(calls, 2);
      expect(find.textContaining('Provider V2'), findsOneWidget);
    },
  );

  testWidgets('slow profile update completing after sign-out does not throw', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    final pending = Completer<SessionUser>();
    harness.repository.profileHandler = (_, _, _) => pending.future;
    await tester.pumpWidget(
      ProviderScope(
        overrides: harness.overrides,
        retry: (_, _) => null,
        child: const ZowlApp(),
      ),
    );
    await tester.pumpAndSettle();
    final container = ProviderScope.containerOf(
      tester.element(find.byType(ZowlApp)),
    );
    container.read(routerProvider).go('/settings');
    await tester.pumpAndSettle();

    await tester.tap(find.text('Personal details'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).first, 'Renamed');
    await tester.tap(find.text('Save nickname'));
    await tester.pump();

    await container.read(authControllerProvider.notifier).logout();
    await tester.pumpAndSettle();

    pending.complete(testUser.copyWith(displayName: 'Renamed'));
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(container.read(currentAccount), isNull);
  });

  for (final width in [320.0, 360.0]) {
    testWidgets('a large capture fits its card in large type at $width', (
      tester,
    ) async {
      tester.view.physicalSize =
          Size(width, 640) * tester.view.devicePixelRatio;
      addTearDown(tester.view.reset);
      final harness = await MobileTestHarness.create();
      harness.repository.notificationCapturePage = NotificationCapturePage(
        items: [
          NotificationCaptureItem(
            id: 'large',
            platform: 'alipay',
            notificationPostedAt: '2026-11-12T01:00:00.000Z',
            amountMinor: 123456789,
            currency: 'CNY',
            transactionTime: '2026-11-12T01:00:00.000Z',
            confidenceBasisPoints: 9500,
            merchantName: 'A Restaurant With a Rather Long Name',
            duplicateStatus: 'unique',
            status: 'reviewing',
          ),
        ],
        pagination: const Pagination(
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
        ),
        pendingCount: 1,
      );
      await tester.pumpWidget(
        harness.screen(const NotificationCaptureScreen(), textScale: 2),
      );
      await tester.pumpAndSettle();
      // An overflow fails the test by itself.
      for (final text in ['-¥1,234,567.89', 'Post']) {
        final rect = tester.getRect(find.text(text));
        expect(rect.left, greaterThanOrEqualTo(0), reason: text);
        expect(rect.right, lessThanOrEqualTo(width), reason: text);
      }
    });
  }
}
