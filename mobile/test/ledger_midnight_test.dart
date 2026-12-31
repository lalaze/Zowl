import 'package:flutter_test/flutter_test.dart';
import 'package:timezone/timezone.dart' as tz;
import 'package:zowl_mobile/core/day_time.dart';
import 'package:zowl_mobile/core/models.dart';
import 'package:zowl_mobile/features/home/home_screen.dart';
import 'package:zowl_mobile/features/statistics/statistics_screen.dart';
import 'package:zowl_mobile/features/transactions/transaction_list_screen.dart';

import 'support/fixtures.dart';
import 'support/ledger_clock.dart';
import 'support/test_harness.dart';

void main() {
  setUp(pinLedgerClock);
  for (final (zone, year, month, day, nextMonth) in [
    ('Asia/Shanghai', 2026, 12, 31, 'January'),
    ('America/New_York', 2026, 12, 31, 'January'),
    ('Asia/Shanghai', 2027, 1, 31, 'February'),
    ('America/New_York', 2027, 2, 28, 'March'),
    ('America/New_York', 2027, 1, 31, 'February'),
    ('Asia/Shanghai', 2027, 2, 28, 'March'),
    ('America/New_York', 2027, 3, 14, 'March'),
    ('America/New_York', 2027, 11, 7, 'November'),
  ]) {
    testWidgets('$zone $year-$month-$day home follows ledger midnight', (
      tester,
    ) async {
      final harness = await MobileTestHarness.create();
      harness.repository.user = SessionUser.fromJson({
        ...testUserJson,
        'timezone': zone,
      });
      final location = tz.getLocation(zone);
      var now = tz.TZDateTime(location, year, month, day, 0, 1);
      debugStoryClock = () => now;
      final date = now.toIso8601String().substring(0, 10);
      harness.repository.statisticsHandler = (key, currency) async =>
          StatisticsOverview(
            month: key,
            currency: currency,
            summary: testSummary,
            dailyTrend: [
              TrendPoint(
                label: 'Today',
                date: date,
                netExpenseMinor: 1234,
                incomeMinor: 0,
              ),
            ],
            recentTransactions: const [],
          );
      await tester.pumpWidget(harness.screen(const HomeScreen()));
      await tester.pumpAndSettle();
      expect(find.text('Spent ¥12.34 today'), findsOneWidget);
      final midnight = tz.TZDateTime(location, year, month, day + 1);
      final duration = midnight.difference(now);
      now = midnight.subtract(const Duration(minutes: 1));
      await tester.pump(duration - const Duration(minutes: 1));
      expect(find.text('Spent ¥12.34 today'), findsOneWidget);
      now = midnight.add(const Duration(minutes: 1));
      await tester.pump(const Duration(minutes: 2));
      await tester.pumpAndSettle();
      expect(find.text('Nothing recorded today'), findsOneWidget);
      expect(
        find.bySemanticsLabel('Daily spending in $nextMonth'),
        findsOneWidget,
      );
    });
  }
  testWidgets('Insights follows the current month across New Year', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    var now = DateTime.utc(2026, 12, 31, 15, 59);
    debugStoryClock = () => now;
    await tester.pumpWidget(harness.screen(const StatisticsScreen()));
    await tester.pumpAndSettle();
    expect(find.text('December 2026'), findsOneWidget);
    now = now.add(const Duration(minutes: 2));
    await tester.pump(const Duration(minutes: 2));
    await tester.pumpAndSettle();
    expect(find.text('January 2027'), findsOneWidget);
  });

  testWidgets('Activity relabels today and filters by the new ledger month', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    var now = DateTime.utc(2026, 12, 31, 15, 59);
    debugStoryClock = () => now;
    harness.repository.transactionPage = TransactionPage(
      items: [
        TransactionItem.fromJson({
          ...testTransactionJson,
          'transactionTime': now.toIso8601String(),
        }),
      ],
      pagination: const Pagination(page: 1, limit: 20, total: 1, totalPages: 1),
    );
    await tester.pumpWidget(harness.screen(const TransactionListScreen()));
    await tester.pumpAndSettle();
    expect(find.textContaining('Today · '), findsOneWidget);
    now = now.add(const Duration(minutes: 2));
    await tester.pump(const Duration(minutes: 2));
    await tester.pumpAndSettle();
    expect(find.textContaining('Yesterday · '), findsOneWidget);
    await tester.tap(find.byTooltip('More filters'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('This month'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Apply'));
    await tester.pumpAndSettle();
    final request = harness.repository.transactionRequests.last;
    expect(request.dateFrom, '2027-01-01');
    expect(request.dateTo, '2027-01-31');
  });
}
