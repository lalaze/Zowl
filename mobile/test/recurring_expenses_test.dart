import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:zowl_mobile/core/api.dart';
import 'package:zowl_mobile/core/l10n.dart';
import 'package:zowl_mobile/core/models.dart';
import 'package:zowl_mobile/core/providers.dart';
import 'package:zowl_mobile/core/recurring_expenses.dart';
import 'package:zowl_mobile/core/repository.dart';
import 'package:zowl_mobile/features/recurring/recurring_screen.dart';
import 'package:zowl_mobile/main.dart';

import 'support/test_harness.dart';

const _path = '/api/recurring-expenses';

Map<String, dynamic> _page({
  int? amount = 2399,
  List<String> matches = const [],
  bool pending = true,
  int version = 3,
}) => {
  'pending': [
    if (pending)
      {
        'id': 'period',
        'name': 'Rent',
        'amountMinor': amount,
        'version': version,
        'categoryId': 'food',
        'dueDate': '2025-01-31',
        'matches': [
          for (final id in matches)
            {
              'id': id,
              'merchantName': 'Store $id',
              'amountMinor': 2399,
              'transactionTime': '2025-01-30T16:00:00Z',
            },
        ],
      },
  ],
  'rules': [
    {
      'id': 'rule',
      'version': 7,
      'name': 'Rent',
      'dayOfMonth': 31,
      'amountMinor': amount,
      'categoryId': 'food',
      'nextDueDate': '2025-02-28',
      'pausedAt': null,
      'settled': [
        {
          'id': 'old',
          'version': 2,
          'status': 'auto_linked',
          'transactionVoided': true,
          'dueDate': '2024-12-31',
        },
        {
          'id': 'older',
          'version': 2,
          'status': 'posted',
          'transactionVoided': false,
          'dueDate': '2024-11-30',
        },
      ],
    },
  ],
};

void main() {
  late MobileTestHarness harness;
  late Map<String, dynamic> page;
  late List<RequestOptions> requests;
  int status = 200;
  Completer<void>? hold;

  setUp(() async {
    harness = await MobileTestHarness.create();
    page = _page();
    requests = [];
    status = 200;
    hold = null;
    final repo = ZowlRepository(harness.api, harness.tokens);
    harness.repository.loadExpenses = repo.recurringExpenses;
    harness.api.dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) async {
          requests.add(request);
          if (request.method != 'GET') await hold?.future;
          handler.resolve(
            Response(
              requestOptions: request,
              statusCode: request.method == 'GET' ? 200 : status,
              data: {
                'data': request.method == 'GET' ? page : {},
                'error': {
                  'message': 'Review the updated expense and try again',
                  'code': 'EXPENSE_CHANGED',
                },
              },
            ),
          );
        },
      ),
    );
  });

  Future<void> open(WidgetTester tester, {double scale = 1}) async {
    await tester.binding.setSurfaceSize(const Size(360, 800));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      harness.screen(
        const RecurringScreen(),
        brightness: Brightness.dark,
        textScale: scale,
      ),
    );
    await tester.pumpAndSettle();
  }

  // The whole app, with one due expense as the only thing to review.
  Future<void> openApp(WidgetTester tester) async {
    harness.repository.notificationCapturePage = const NotificationCapturePage(
      items: [],
      pagination: Pagination(page: 1, limit: 20, total: 0, totalPages: 1),
      pendingCount: 0,
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: harness.overrides,
        retry: (_, _) => null,
        child: const ZowlApp(),
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> tap(WidgetTester tester, Finder finder) async {
    await Scrollable.ensureVisible(tester.element(finder), alignment: .5);
    await tester.pumpAndSettle();
    await tester.tap(finder);
    await tester.pumpAndSettle();
  }

  test('rule changes and deletion use the reviewed version', () async {
    final repo = harness.repository;
    final rule = (await repo.recurringExpenses()).rules.single;
    expect(requests.single.path, _path);
    expect(rule.settled.first.status, Settlement.autoLinked);
    await repo.saveExpenseRule(
      name: 'Water',
      merchantName: null,
      amountMinor: null,
      categoryId: null,
      day: 31,
      month: null,
    );
    await repo.saveExpenseRule(
      rule: rule,
      name: 'Water',
      merchantName: 'River',
      amountMinor: 1205,
      categoryId: 'food',
      day: 29,
      month: 2,
    );
    await repo.setExpensePaused(rule, true);
    await repo.setExpensePaused(rule, false);
    await repo.deleteExpenseRule(rule);
    expect(requests.skip(1).map((r) => r.method), [
      'POST',
      'PATCH',
      'PATCH',
      'PATCH',
      'DELETE',
    ]);
    expect(requests[1].path, _path);
    expect(requests[1].data, {
      'name': 'Water',
      'merchantName': null,
      'amountMinor': null,
      'categoryId': null,
      'dayOfMonth': 31,
      'cadence': 'monthly',
      'monthOfYear': null,
    });
    expect(requests.skip(2).map((r) => r.path), everyElement('$_path/rule'));
    expect(requests[2].data, {
      'version': 7,
      'name': 'Water',
      'merchantName': 'River',
      'amountMinor': 1205,
      'categoryId': 'food',
      'dayOfMonth': 29,
      'cadence': 'yearly',
      'monthOfYear': 2,
    });
    expect(requests[3].data, {'version': 7, 'paused': true});
    expect(requests[4].data, {'version': 7, 'paused': false});
    expect(requests[5].data, {'version': 7});
  });

  testWidgets('one tap posts the due amount and date once while waiting', (
    tester,
  ) async {
    hold = Completer<void>();
    await open(tester);
    final post = find.text('Confirm and post');
    await tester.tap(post);
    await tester.tap(post);
    await tester.pumpAndSettle();
    expect(requests, hasLength(2));
    expect(requests.last.path, '$_path/occurrences/period');
    expect(requests.last.method, 'POST');
    expect(requests.last.data, {
      'version': 3,
      'action': 'post',
      'amount': '23.99',
      'date': '2025-01-31',
      'categoryId': 'food',
      'acknowledgedTransactionIds': [],
    });
    page = _page(pending: false);
    hold!.complete();
    await tester.pumpAndSettle();
    expect(find.text('Nothing due today'), findsOneWidget);
  });

  testWidgets(
    'variable amount required, 409 keeps edits and refreshes visible matches without retry',
    (tester) async {
      page = _page(amount: null, matches: ['A', 'B']);
      await open(tester);
      final post = find.text('Record separately');
      await tap(tester, post);
      expect(find.textContaining('Enter a positive amount'), findsOneWidget);
      expect(requests, hasLength(1));
      await tester.enterText(find.byType(TextFormField), '8.40');
      status = 409;
      page = _page(amount: null, matches: ['C'], version: 4);
      await tap(tester, post);
      expect(requests[1].data['acknowledgedTransactionIds'], ['A', 'B']);
      expect(requests.map((r) => r.method), ['GET', 'POST', 'GET']);
      expect(
        find.text('Review the updated expense and try again'),
        findsOneWidget,
      );
      expect(find.text('8.40'), findsOneWidget);
      expect(find.text('Store C'), findsOneWidget);
      status = 200;
      await tap(tester, post);
      expect(requests[3].data['acknowledgedTransactionIds'], ['C']);
      expect(requests[3].data['version'], 4);
      expect(requests[3].data['amount'], '8.40');
    },
  );

  testWidgets('a payment of the entered amount is offered after a refusal', (
    tester,
  ) async {
    await open(tester);
    await tester.enterText(find.byType(TextFormField), '20.00');
    status = 409;
    page = _page(matches: ['actual']);
    await tap(tester, find.text('Confirm and post'));
    expect(requests[1].data['amount'], '20.00');
    expect(find.text('Store actual'), findsOneWidget);
    expect(find.text('20.00'), findsOneWidget);
    status = 200;
    await tap(tester, find.text('Record separately'));
    expect(requests[3].data['acknowledgedTransactionIds'], ['actual']);
    expect(requests[3].data['amount'], '20.00');
    await tap(tester, find.text('This one'));
    expect(requests[5].data, {
      'action': 'link',
      'version': 3,
      'transactionId': 'actual',
    });
  });

  testWidgets('link, skip, and undo target the selected period', (
    tester,
  ) async {
    page = _page(matches: ['A', 'B']);
    await open(tester, scale: 2);
    await tap(tester, find.text('This one').last);
    expect(requests[1].data, {
      'action': 'link',
      'version': 3,
      'transactionId': 'B',
    });
    await tap(tester, find.text('Skip this time'));
    expect(requests[3].data, {'action': 'skip', 'version': 3});
    expect(find.text('Transaction deleted'), findsOneWidget);
    expect(find.textContaining('Posted'), findsNothing);
    await tap(tester, find.text('Earlier periods'));
    expect(find.textContaining('Posted'), findsOneWidget);
    await tap(tester, find.text('Undo'));
    expect(requests[5].path, '$_path/occurrences/old');
    expect(requests[5].data, {'action': 'reopen', 'version': 2});
  });

  testWidgets('create and edit, pause and confirm deletion from the list', (
    tester,
  ) async {
    page = _page(pending: false);
    await open(tester);
    await tester.tap(find.byIcon(Icons.add_rounded));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextFormField).first, 'Water');
    await tap(tester, find.text('Yearly'));
    await tap(tester, find.text('Save'));
    expect(requests[1].data['name'], 'Water');
    expect(requests[1].data['amountMinor'], isNull);
    expect(requests[1].data['cadence'], 'yearly');
    Future<void> menu(String choice) async {
      await tap(tester, find.byTooltip('Manage Rent'));
      await tester.tap(find.text(choice));
      await tester.pumpAndSettle();
    }

    await menu('Edit');
    await tester.enterText(find.byType(TextFormField).at(1), '0.05');
    await tap(tester, find.text('Save'));
    expect(requests[3].data['amountMinor'], 5);
    await menu('Pause');
    expect(requests[5].data['paused'], true);
    await menu('Delete');
    expect(requests, hasLength(7));
    await tester.tap(find.text('Delete'));
    await tester.pumpAndSettle();
    expect(requests[7].method, 'DELETE');
  });

  testWidgets('a failed save keeps the rule draft for correction', (
    tester,
  ) async {
    status = 422;
    page = _page(pending: false);
    await open(tester);
    await tester.tap(find.byIcon(Icons.add_rounded));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextFormField).first, 'Membership');
    await tap(tester, find.text('Save'));
    expect(find.text('Membership'), findsOneWidget);
    expect(
      find.text('Review the updated expense and try again'),
      findsOneWidget,
    );
    expect(requests, hasLength(2));
  });

  testWidgets('a rule changed elsewhere closes the stale editor', (
    tester,
  ) async {
    page = _page(pending: false);
    await open(tester);
    status = 409;
    await tap(tester, find.byTooltip('Manage Rent'));
    await tester.tap(find.text('Edit'));
    await tester.pumpAndSettle();
    await tap(tester, find.text('Save'));
    expect(find.text('Edit fixed expense'), findsNothing);
    expect(
      find.text('Review the updated expense and try again'),
      findsOneWidget,
    );
    expect(requests.map((r) => r.method), ['GET', 'PATCH', 'GET']);
  });

  testWidgets('a due date after the phone\'s today still opens the calendar', (
    tester,
  ) async {
    (page['pending'] as List).single['dueDate'] = '2999-12-31';
    await open(tester);
    await tap(tester, find.text('2999-12-31'));
    expect(find.byType(CalendarDatePicker), findsOneWidget);
  });

  testWidgets('screen readers hear the date and the row menu as buttons', (
    tester,
  ) async {
    final handle = tester.ensureSemantics();
    await open(tester);
    for (final finder in [
      find.bySemanticsLabel(RegExp('Date')),
      find.byTooltip('Manage Rent'),
    ]) {
      await tester.ensureVisible(finder);
      await tester.pumpAndSettle();
      expect(
        tester.getSemantics(finder),
        containsSemantics(isButton: true, isEnabled: true, hasTapAction: true),
      );
    }
    handle.dispose();
  });

  test('a settlement this build does not know keeps the page readable', () {
    (page['rules'] as List).single['settled'][0]['status'] = 'reversed';
    final settled = RecurringExpenses.fromJson(page).rules.single.settled;
    expect(settled.first.status, Settlement.unknown);
    expect(settled.last.status, Settlement.posted);
  });

  testWidgets('leaving while a post is on its way still refreshes the ledger', (
    tester,
  ) async {
    hold = Completer<void>();
    await openApp(tester);
    await tester.tap(find.text('1 to review'));
    await tester.pumpAndSettle();
    await tap(tester, find.text('Confirm and post'));
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('1 to review'), findsOneWidget);
    page = _page(pending: false);
    hold!.complete();
    await tester.pumpAndSettle();
    expect(find.text('1 to review'), findsNothing);
  });

  testWidgets('another account never sees the last one\'s expenses', (
    tester,
  ) async {
    await openApp(tester);
    expect(find.text('1 to review'), findsOneWidget);
    final container = ProviderScope.containerOf(
      tester.element(find.byType(ZowlApp)),
    );
    await container.read(authControllerProvider.notifier).logout();
    await tester.pumpAndSettle();
    harness.repository
      ..user = const SessionUser(
        id: 'other-user',
        email: 'other@example.com',
        displayName: 'Other',
        avatarPreset: 'owl',
        timezone: 'Asia/Shanghai',
      )
      ..loadExpenses = () async => throw const ApiException(
        statusCode: 500,
        code: 'INTERNAL_ERROR',
        message: 'Unavailable',
      );
    await container
        .read(authControllerProvider.notifier)
        .login('other@example.com', 'made-up-password');
    await tester.pumpAndSettle();
    expect(find.text('1 to review'), findsNothing);
    await tester.tap(find.text('Me').last);
    await tester.pumpAndSettle();
    await tap(tester, find.text('Fixed expenses'));
    expect(find.text('Unavailable'), findsOneWidget);
    expect(find.textContaining('Rent'), findsNothing);
  });

  testWidgets('date picker uses the ledger day and category can be cleared', (
    tester,
  ) async {
    await open(tester);
    await tap(tester, find.text('2025-01-31'));
    final calendar = tester.widget<CalendarDatePicker>(
      find.byType(CalendarDatePicker),
    );
    final today = DateTime.now().toUtc().add(const Duration(hours: 8));
    expect(calendar.lastDate, DateTime(today.year, today.month, today.day));
    expect(calendar.currentDate, calendar.lastDate);
    await tester.tap(find.text('30'));
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    await tap(tester, find.text('Food'));
    await tester.tap(find.text('Uncategorized').last);
    await tester.pumpAndSettle();
    await tap(tester, find.text('Confirm and post'));
    expect(requests[1].data['date'], '2025-01-30');
    expect(requests[1].data['categoryId'], isNull);
  });

  for (final missing in [true, false]) {
    testWidgets(
      'Home counts captured payments with fixed expenses missing=$missing',
      (tester) async {
        if (missing) {
          harness.repository.loadExpenses = () async =>
              throw const ApiException(
                statusCode: 404,
                code: 'NOT_FOUND',
                message: 'Unavailable',
              );
        }
        await tester.pumpWidget(
          ProviderScope(
            overrides: harness.overrides,
            retry: (_, _) => null,
            child: const ZowlApp(),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.text('Unavailable'), findsNothing);
        final bubble = find.text(missing ? '1 to review' : '2 to review');
        expect(bubble, findsOneWidget);
        await tester.tap(bubble);
        await tester.pumpAndSettle();
        expect(find.text('Review inbox'), findsWidgets);
        if (!missing) {
          await tap(tester, find.text('Fixed expenses'));
          expect(find.byType(RecurringScreen), findsOneWidget);
        }
      },
    );
  }

  testWidgets('Home opens the only due item directly and Me opens the list', (
    tester,
  ) async {
    await openApp(tester);
    await tester.tap(find.text('1 to review'));
    await tester.pumpAndSettle();
    expect(find.byType(RecurringScreen), findsOneWidget);
    await tester.pageBack();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Me').last);
    await tester.pumpAndSettle();
    await tap(tester, find.text('Fixed expenses'));
    expect(find.byType(RecurringScreen), findsOneWidget);
  });

  testWidgets('Chinese editor and match fit at large text', (tester) async {
    applyLanguage(AppLanguage.zh);
    addTearDown(() => applyLanguage(AppLanguage.en));
    page = _page(matches: ['A']);
    await open(tester, scale: 2);
    expect(find.text('就是这笔'), findsOneWidget);
    await tester.tap(find.byIcon(Icons.add_rounded));
    await tester.pumpAndSettle();
    await tap(tester, find.text('每年'));
    expect(find.text('保存'), findsOneWidget);
  });
}
