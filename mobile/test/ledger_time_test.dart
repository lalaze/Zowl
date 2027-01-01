import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:zowl_mobile/core/api.dart';
import 'package:zowl_mobile/core/day_time.dart';
import 'package:zowl_mobile/core/formatters.dart';
import 'package:zowl_mobile/core/models.dart';
import 'package:zowl_mobile/core/payment_capture.dart';
import 'package:zowl_mobile/core/providers.dart';
import 'package:zowl_mobile/features/imports/import_screen.dart';
import 'package:zowl_mobile/features/imports/notification_capture_screen.dart';
import 'package:zowl_mobile/features/imports/receipt_review_screen.dart';
import 'package:zowl_mobile/features/settings/payment_capture_settings.dart';
import 'package:zowl_mobile/features/transactions/transaction_detail_screen.dart';
import 'package:zowl_mobile/features/transactions/transaction_form_screen.dart';
import 'package:zowl_mobile/features/transactions/transaction_list_screen.dart';

import 'support/fixtures.dart';
import 'support/ledger_clock.dart';
import 'support/test_harness.dart';

const _instant = '2024-12-31T16:30:45.123Z';
final _payment = TransactionItem.fromJson({
  ...testTransactionJson,
  'transactionTime': _instant,
});

Future<FakeZowlRepository> _open(
  WidgetTester tester,
  String zone,
  Widget page,
) async {
  await tester.binding.setSurfaceSize(const Size(640, 1100));
  addTearDown(() => tester.binding.setSurfaceSize(null));
  final harness = await MobileTestHarness.create();
  final repo = harness.repository;
  repo.user = SessionUser.fromJson({...testUserJson, 'timezone': zone});
  repo.transactionValue = _payment;
  repo.review = RecognitionReview.fromJson({
    ...testRecognitionReviewJson,
    'items': [
      {...testRecognitionItemJson, 'transactionTime': _instant},
    ],
  });
  repo.notificationCapturePage = const NotificationCapturePage(
    items: [
      NotificationCaptureItem(
        id: 'capture',
        platform: 'alipay',
        notificationPostedAt: _instant,
        amountMinor: 1880,
        currency: 'CNY',
        transactionTime: _instant,
        confidenceBasisPoints: 9500,
        merchantName: 'Cafe',
        duplicateStatus: 'possible_duplicate',
        duplicateTransactionId: 'tx-1',
        status: 'reviewing',
      ),
    ],
    pagination: Pagination(page: 1, limit: 20, total: 1, totalPages: 1),
    pendingCount: 1,
  );
  final router = GoRouter(
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => Consumer(
          builder: (_, ref, _) => ref.watch(authControllerProvider).hasValue
              ? page
              : const SizedBox.shrink(),
        ),
      ),
      GoRoute(
        path: '/transactions/:id',
        builder: (_, _) => const TransactionDetailScreen(id: 'tx-1'),
      ),
    ],
  );
  addTearDown(router.dispose);
  await tester.pumpWidget(
    ProviderScope(
      overrides: harness.overrides,
      retry: (_, _) => null,
      child: MaterialApp.router(routerConfig: router),
    ),
  );
  await tester.pumpAndSettle();
  return repo;
}

Future<void> _tap(WidgetTester tester, String label) async {
  final target = find.text(label);
  await tester.ensureVisible(target);
  await tester.pumpAndSettle();
  await tester.tap(target);
  await tester.pumpAndSettle();
}

Future<void> _pick(
  WidgetTester tester,
  DateTime chosen, {
  DateTime? initial,
  DateTime? today,
}) async {
  await _tap(tester, 'Transaction time');
  final calendar = tester.widget<DatePickerDialog>(
    find.byType(DatePickerDialog),
  );
  if (initial != null) {
    expect(calendar.initialDate, DateUtils.dateOnly(initial));
  }
  if (today != null) expect(calendar.currentDate, DateUtils.dateOnly(today));
  Navigator.pop(
    tester.element(find.byType(DatePickerDialog)),
    DateUtils.dateOnly(chosen),
  );
  await tester.pumpAndSettle();
  final clock = tester.widget<TimePickerDialog>(find.byType(TimePickerDialog));
  if (initial != null) {
    expect(clock.initialTime, TimeOfDay.fromDateTime(initial));
  }
  Navigator.pop(
    tester.element(find.byType(TimePickerDialog)),
    TimeOfDay.fromDateTime(chosen),
  );
  await tester.pumpAndSettle();
}

void main() {
  // Run with TZ=Etc/GMT+5 to cover both a matching phone and a phone 13 hours behind.
  for (final (zone, label, short, initial, submitted) in [
    (
      'Etc/GMT+5',
      '2024-12-31 11:30',
      'Dec 31, 2024, 11:30',
      DateTime(2024, 12, 31, 11, 30),
      '2025-01-01T05:15:00.000Z',
    ),
    (
      'Asia/Shanghai',
      '2025-01-01 00:30',
      'Jan 1, 2025, 00:30',
      DateTime(2025, 1, 1, 0, 30),
      '2024-12-31T16:15:00.000Z',
    ),
  ]) {
    final chosen = DateTime(2025, 1, 1, 0, 15);
    testWidgets('$zone manual date and duplicate prompt use ledger time', (
      tester,
    ) async {
      final repo = await _open(tester, zone, const TransactionFormScreen());
      repo.createHandler = (_) async => throw const ApiException(
        statusCode: 409,
        code: 'NEEDS_REVIEW',
        message: 'Confirm duplicate',
        data: {
          'status': 'needs_review',
          'assessmentDigest': 'digest',
          'assessment': {
            'matchedTransactionId': 'tx-1',
            'reasonCode': 'exact_fingerprint',
          },
        },
      );
      await tester.enterText(find.byType(TextFormField).first, '18.80');
      await _pick(tester, chosen);
      expect(find.text('2025-01-01 00:15'), findsOneWidget);
      await tester.tap(find.text('Confirm and post'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      expect(repo.createInputs.single['transactionTime'], submitted);
      expect(find.textContaining(label), findsOneWidget);
    });

    testWidgets('$zone amendment and detail preserve the original instant', (
      tester,
    ) async {
      final repo = await _open(
        tester,
        zone,
        TransactionFormScreen(initial: _payment),
      );
      expect(find.text(label), findsOneWidget);
      await _tap(tester, 'Save amendment');
      expect(repo.amendInputs.single['transactionTime'], _instant);
      expect(find.byType(TransactionDetailScreen), findsOneWidget);
      expect(find.text(label), findsOneWidget);
    });

    for (final capture in [false, true]) {
      testWidgets(
        '$zone ${capture ? "capture" : "receipt"} review and edit share a clock',
        (tester) async {
          final repo = await _open(
            tester,
            zone,
            capture
                ? const NotificationCaptureScreen()
                : const ReceiptReviewScreen(jobId: 'job-1'),
          );
          expect(find.text(short), findsOneWidget);
          if (capture) {
            await _tap(tester, 'Post');
            expect(find.textContaining(label), findsNWidgets(2));
            Navigator.pop(tester.element(find.byType(AlertDialog)));
            await tester.pumpAndSettle();
          }
          await _tap(tester, capture ? 'Edit' : 'Edit fields');
          expect(find.text(label), findsOneWidget);
          await _pick(tester, chosen, initial: initial);
          expect(find.text('2025-01-01 00:15'), findsOneWidget);
          await _tap(tester, capture ? 'Save changes' : 'Save and recheck');
          final inputs = capture
              ? repo.notificationCaptureInputs
              : repo.recognitionInputs;
          expect(inputs.single['transactionTime'], submitted);
        },
      );
    }
  }

  testWidgets('New York picker applies the offset on the selected DST date', (
    tester,
  ) async {
    final repo = await _open(
      tester,
      'America/New_York',
      TransactionFormScreen(initial: _payment),
    );
    await _pick(
      tester,
      DateTime.utc(2025, 3, 9, 3, 15),
      initial: DateTime(2024, 12, 31, 11, 30),
    );
    await _tap(tester, 'Save amendment');
    expect(
      repo.amendInputs.single['transactionTime'],
      '2025-03-09T07:15:00.000Z',
    );
  });

  testWidgets('the second 01:30 on fall back day survives an amendment', (
    tester,
  ) async {
    const instant = '2025-11-02T06:30:17.123Z';
    final repo = await _open(
      tester,
      'America/New_York',
      TransactionFormScreen(
        initial: TransactionItem.fromJson({
          ...testTransactionJson,
          'transactionTime': instant,
        }),
      ),
    );
    expect(find.text('2025-11-02 01:30'), findsOneWidget);
    await _tap(tester, 'Save amendment');
    expect(repo.amendInputs.single['transactionTime'], instant);
  });

  testWidgets('calendar today and initial manual entry follow the ledger', (
    tester,
  ) async {
    final utc = DateTime.now().toUtc();
    final ahead = utc.add(const Duration(hours: 14));
    final useAhead = !DateUtils.isSameDay(utc.toLocal(), ahead);
    final today = useAhead ? ahead : utc.subtract(const Duration(hours: 12));
    final zone = useAhead ? 'Pacific/Kiritimati' : 'Etc/GMT+12';
    await _open(tester, zone, const TransactionFormScreen());
    expect(
      find.textContaining(today.toIso8601String().substring(0, 10)),
      findsOneWidget,
    );
    await _pick(tester, today, today: today);
  });

  for (final (zone, offset) in [
    ('Etc/GMT+5', -5),
    ('Asia/Shanghai', 8),
    ('Pacific/Kiritimati', 14),
  ]) {
    testWidgets(
      '$zone custom range highlights the ledger day and keeps inclusive dates',
      (tester) async {
        pinLedgerClock();
        final utc = storyNow().toUtc();
        final today = utc.add(Duration(hours: offset));
        final repo = await _open(tester, zone, const TransactionListScreen());
        await tester.tap(find.byTooltip('More filters'));
        await tester.pumpAndSettle();
        await _tap(tester, 'Choose date range');
        final range = find.byType(DateRangePickerDialog);
        final calendar = tester.widget<DateRangePickerDialog>(range);
        expect(DateUtils.isSameDay(calendar.currentDate, today), isTrue);
        expect(
          calendar.lastDate,
          DateTime(today.year, today.month, today.day + 365),
        );
        Navigator.pop(
          tester.element(range),
          DateTimeRange(
            start: DateTime(2024, 12, 31),
            end: DateTime(2025, 1, 1),
          ),
        );
        await tester.pumpAndSettle();
        await _tap(tester, 'Apply');
        expect(repo.transactionRequests.last.dateFrom, '2024-12-31');
        expect(repo.transactionRequests.last.dateTo, '2025-01-01');
      },
    );
  }

  test('yesterday remains yesterday across a 23-hour day', () {
    expect(
      formatDayLabel(DateTime(2025, 3, 9), now: DateTime(2025, 3, 10)),
      'Yesterday · Sun 9',
    );
  });

  testWidgets(
    'capture settings and screenshot task timestamps use the ledger time zone',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(640, 1100));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final harness = await MobileTestHarness.create();
      harness.repository.user = SessionUser.fromJson({
        ...testUserJson,
        'timezone': 'Pacific/Honolulu',
      });
      // 2024-12-31T16:30:45Z is 2024-12-31 06:30 in Pacific/Honolulu (UTC-10).
      final instant = DateTime.parse(_instant);
      harness.capture.status = PaymentCaptureStatus(
        supported: true,
        enabled: true,
        lastCaptureAt: instant.millisecondsSinceEpoch,
      );
      harness.repository.jobs = [
        RecognitionJob.fromJson({
          ...testRecognitionJobJson,
          'createdAt': _instant,
        }),
      ];

      await tester.pumpWidget(
        harness.screen(const PaymentCaptureSettingsScreen()),
      );
      await tester.pumpAndSettle();
      expect(find.text('2024-12-31 06:30'), findsOneWidget);

      await tester.pumpWidget(harness.screen(const ImportScreen()));
      await tester.pumpAndSettle();
      expect(find.text('2024-12-31 06:30'), findsOneWidget);

      await tester.pumpWidget(
        harness.screen(const NotificationCaptureScreen()),
      );
      await tester.pumpAndSettle();
      expect(find.text('2024-12-31 06:30'), findsOneWidget);
    },
  );
}
