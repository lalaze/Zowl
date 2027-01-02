import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:zowl_mobile/core/api.dart';
import 'package:zowl_mobile/core/day_time.dart';
import 'package:zowl_mobile/core/formatters.dart';
import 'package:zowl_mobile/core/l10n.dart';
import 'package:zowl_mobile/core/models.dart';
import 'package:zowl_mobile/core/providers.dart';
import 'package:zowl_mobile/features/common/owl_motion.dart';
import 'package:zowl_mobile/features/common/page_states.dart';
import 'package:zowl_mobile/features/common/sky.dart';
import 'package:zowl_mobile/features/home/home_screen.dart';
import 'package:zowl_mobile/main.dart';

import 'support/fixtures.dart';
import 'support/ledger_clock.dart';
import 'support/test_harness.dart';

const _reviewingJob = RecognitionJob(
  id: 'job-1',
  status: 'reviewing',
  createdAt: '2026-09-24T12:00:00Z',
  totalCount: 3,
  importedCount: 1,
);

Future<void> _pumpApp(WidgetTester tester, MobileTestHarness harness) async {
  await tester.pumpWidget(
    ProviderScope(
      overrides: harness.overrides,
      retry: (_, _) => null,
      child: const ZowlApp(),
    ),
  );
  await tester.pumpAndSettle();
}

/// Coming back to the foreground reloads the ledger.
Future<void> _returnToForeground(WidgetTester tester) async {
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
  await tester.pumpAndSettle();
}

Future<void> _openTab(WidgetTester tester, String label) async {
  await tester.tap(find.text(label).last);
  await tester.pumpAndSettle();
}

Future<void> _visitAddSheet(WidgetTester tester, Finder expected) async {
  await tester.tap(find.byTooltip('Add to ledger'));
  await tester.pumpAndSettle();
  expect(expected, findsOneWidget);
  await tester.tapAt(const Offset(20, 20));
  await tester.pumpAndSettle();
}

void main() {
  setUp(pinLedgerClock);

  testWidgets("today's spending follows the account date across midnight", (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    final now = storyNow();
    final east = now.toUtc().add(const Duration(hours: 14));
    final useEast = east.day != now.day;
    final today = useEast
        ? east
        : now.toUtc().subtract(const Duration(hours: 11));
    harness.repository.user = SessionUser.fromJson({
      ...testUserJson,
      'timezone': useEast ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago',
    });
    harness.repository.statisticsHandler = (month, currency) async =>
        StatisticsOverview(
          month: month,
          currency: currency,
          summary: testStatistics.summary,
          recentTransactions: const [],
          dailyTrend: [
            if (month == monthKey(today))
              TrendPoint(
                label: 'Today',
                date: today.toIso8601String().substring(0, 10),
                netExpenseMinor: 1234,
                incomeMinor: 0,
              ),
          ],
        );
    await _pumpApp(tester, harness);
    expect(
      find.text('Spent ¥12.34 today', skipOffstage: false),
      findsOneWidget,
    );
  });

  testWidgets('home exposes loading, monthly facts, and recent transactions', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    final completer = Completer<StatisticsOverview>();
    harness.repository.statisticsHandler = (_, _) => completer.future;

    await tester.pumpWidget(harness.screen(const HomeScreen()));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.byType(HomeScreen), findsOneWidget);
    expect(find.bySemanticsLabel('Loading'), findsOneWidget);
    expect(tester.widget<SkyOwl>(find.byType(SkyOwl)).busy, isTrue);

    completer.complete(testStatistics);
    await tester.pumpAndSettle();
    expect(tester.widget<SkyOwl>(find.byType(SkyOwl)).busy, isFalse);
    expect(find.text('Balance this month'), findsOneWidget);
    expect(find.text('Mountain Cafe'), findsOneWidget);
    expect(find.text('Recent transactions'), findsOneWidget);
    expect(find.text('See all'), findsOneWidget);
  });

  testWidgets('home explains an empty ledger without hiding quick actions', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    harness.repository.statisticsValue = StatisticsOverview(
      month: '2026-07',
      currency: 'CNY',
      summary: testSummary,
      recentTransactions: [],
    );

    await tester.pumpWidget(harness.screen(const HomeScreen()));
    await tester.pumpAndSettle();

    expect(
      find.text('No transactions yet. Add your first one.'),
      findsOneWidget,
    );
    expect(find.text('Add transaction'), findsOneWidget);
  });

  testWidgets('recent rows show the icon the server sends with the category', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    // The overview names a row's category without its id, so the icon cannot
    // come from the category list.
    final overview = {...testStatisticsJson};
    overview['recentTransactions'] = [
      {
        'id': 'transaction-groceries',
        'type': 'expense',
        'amountMinor': 1200,
        'currency': 'CNY',
        'merchantName': 'Corner market',
        'categoryName': '买菜',
        'categoryIcon': 'shopping-basket',
        'categoryColor': '#84cc16',
        'transactionTime': '2026-07-18T04:30:00.000Z',
        'source': 'manual',
      },
    ];
    harness.repository.statisticsHandler = (_, _) async =>
        StatisticsOverview.fromJson(overview);

    await tester.pumpWidget(harness.screen(const HomeScreen()));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.text('Corner market'), 200);

    expect(find.byIcon(Icons.shopping_basket_rounded), findsOneWidget);
    expect(find.byIcon(Icons.sell_rounded), findsNothing);
  });

  testWidgets('home retries a visible statistics failure', (tester) async {
    final harness = await MobileTestHarness.create();
    var calls = 0;
    harness.repository.statisticsHandler = (_, _) async {
      calls++;
      if (calls == 1) {
        throw const ApiException(
          statusCode: 503,
          code: 'UNAVAILABLE',
          message: 'Statistics temporarily unavailable',
        );
      }
      return testStatistics;
    };

    await tester.pumpWidget(harness.screen(const HomeScreen()));
    await tester.pumpAndSettle();
    expect(find.text('Statistics temporarily unavailable'), findsOneWidget);

    await tester.tap(find.text('Retry'));
    await tester.pumpAndSettle();
    expect(find.text('Mountain Cafe'), findsOneWidget);
    expect(calls, 2);
  });

  testWidgets('a failed refresh keeps the month home already shows', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    await tester.pumpWidget(harness.screen(const HomeScreen()));
    await tester.pumpAndSettle();
    expect(find.text('Mountain Cafe'), findsOneWidget);

    harness.repository.statisticsHandler = (_, _) async =>
        throw const ApiException(
          statusCode: 0,
          code: 'NETWORK_ERROR',
          message: 'Offline',
        );
    ProviderScope.containerOf(
      tester.element(find.byType(HomeScreen)),
    ).invalidate(statisticsProvider);
    await tester.pumpAndSettle();
    expect(find.text('Could not refresh: Offline'), findsOneWidget);
    expect(find.text('Mountain Cafe'), findsOneWidget);

    harness.repository.statisticsHandler = null;
    await tester.tap(find.text('Retry'));
    await tester.pumpAndSettle();
    expect(find.text('Could not refresh: Offline'), findsNothing);
  });

  testWidgets('home counts screenshots and notification candidates together', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    harness.repository.jobs = const [
      RecognitionJob(
        id: 'pending',
        status: 'reviewing',
        createdAt: '2026-09-24T12:00:00Z',
        totalCount: 3,
        importedCount: 1,
      ),
    ];
    harness.repository.notificationCapturePage = const NotificationCapturePage(
      items: [],
      pagination: Pagination(page: 1, limit: 20, total: 4, totalPages: 1),
      pendingCount: 4,
    );
    final semantics = tester.ensureSemantics();
    await tester.pumpWidget(harness.screen(const HomeScreen()));
    await tester.pumpAndSettle();
    expect(find.text('6 to review'), findsOneWidget);
    // What the owl says in short, its label says in full, and screen readers can tap it.
    final bubble = find.bySemanticsLabel(
      '6 payments to review, 4 captured, 2 from screenshots',
    );
    expect(bubble, findsOneWidget);
    expect(
      tester
          .getSemantics(bubble)
          .getSemanticsData()
          .hasAction(SemanticsAction.tap),
      isTrue,
    );
    final bars = find.bySemanticsLabel('Daily spending in July');
    expect(bars, findsOneWidget);
    expect(
      tester
          .getSemantics(bars)
          .getSemanticsData()
          .hasAction(SemanticsAction.tap),
      isTrue,
    );
    semantics.dispose();
  });

  testWidgets('home speaks Chinese when the app language is Chinese', (
    tester,
  ) async {
    await initializeDateFormatting();
    applyLanguage(AppLanguage.zh);
    addTearDown(() => applyLanguage(AppLanguage.en));
    final harness = await MobileTestHarness.create();
    harness.repository.notificationCapturePage = const NotificationCapturePage(
      items: [],
      pagination: Pagination(page: 1, limit: 20, total: 2, totalPages: 1),
      pendingCount: 2,
    );

    await tester.pumpWidget(harness.screen(const HomeScreen()));
    await tester.pumpAndSettle();

    expect(find.text('晚上好，Ze'), findsOneWidget);
    expect(find.text('2 笔等你核对'), findsOneWidget);
    expect(find.text('今天还没记账'), findsOneWidget);
    expect(find.text('本月结余'), findsOneWidget);
    expect(find.text('另有 USD'), findsOneWidget);
    expect(find.text('收入'), findsOneWidget);
    expect(find.text('支出'), findsOneWidget);
    expect(find.text('7月1日'), findsNWidgets(2));
    expect(find.text('每日支出'), findsOneWidget);
    expect(find.text('最近交易'), findsOneWidget);
    expect(find.text('查看全部'), findsOneWidget);
    expect(find.text('存下收入的 81%'), findsOneWidget);
    expect(find.byTooltip('待核对的付款'), findsOneWidget);
    expect(find.byTooltip('我的'), findsOneWidget);
    // Category names are user data and stay as entered.
    expect(find.textContaining('Food · '), findsOneWidget);
  });

  testWidgets('an empty ledger invites a first entry in Chinese', (
    tester,
  ) async {
    applyLanguage(AppLanguage.zh);
    addTearDown(() => applyLanguage(AppLanguage.en));
    final harness = await MobileTestHarness.create();
    harness.repository.notificationCapturePage = const NotificationCapturePage(
      items: [],
      pagination: Pagination(page: 1, limit: 20, total: 0, totalPages: 0),
      pendingCount: 0,
    );
    harness.repository.statisticsValue = StatisticsOverview(
      month: '2026-07',
      currency: 'CNY',
      summary: testSummary,
      recentTransactions: [],
    );

    await tester.pumpWidget(harness.screen(const HomeScreen()));
    await tester.pumpAndSettle();

    expect(find.text('还没有交易，先记一笔吧。'), findsOneWidget);
    expect(find.text('可以手动记账，也可以识别支付截图。'), findsOneWidget);
    expect(find.byTooltip('已采集的付款'), findsOneWidget);
    expect(find.text('记一笔'), findsOneWidget);
    expect(find.text('今天还没记账'), findsOneWidget);
    // Nothing to review, so the owl has nothing to say.
    expect(find.byType(OwlBubble), findsNothing);
  });

  testWidgets('home highlights overspending when expenses exceed income', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    harness.repository.statisticsValue = StatisticsOverview(
      month: '2026-07',
      currency: 'CNY',
      summary: FlowSummary(
        grossExpenseMinor: 125000,
        refundMinor: 0,
        netExpenseMinor: 125000,
        incomeMinor: 100000,
        transferMinor: 0,
        balanceMinor: -25000,
        expenseCount: 5,
        refundCount: 0,
        incomeCount: 1,
        transferCount: 0,
        transactionCount: 6,
      ),
      recentTransactions: [],
    );

    await tester.pumpWidget(harness.screen(const HomeScreen()));
    await tester.pumpAndSettle();

    expect(find.text('Spent 25% over income'), findsOneWidget);
  });

  testWidgets('home recounts its inbox when shown again after a refresh', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    harness.repository.jobs = const [_reviewingJob];
    await _pumpApp(tester, harness);
    expect(find.text('3 to review'), findsOneWidget);

    await _openTab(tester, 'Activity');
    harness.repository.jobs = const [];
    await _returnToForeground(tester);
    await _openTab(tester, 'Home');

    expect(find.text('1 to review'), findsOneWidget);
  });

  testWidgets('home rebuilt behind another tab after a refresh recounts', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    harness.repository.jobs = const [_reviewingJob];
    await _pumpApp(tester, harness);
    expect(find.text('3 to review'), findsOneWidget);

    await _openTab(tester, 'Activity');
    harness.repository.jobs = const [];
    await _returnToForeground(tester);
    // A new window size rebuilds Home while Activity covers it.
    tester.view.physicalSize = tester.view.physicalSize * 1.1;
    addTearDown(tester.view.resetPhysicalSize);
    await tester.pumpAndSettle();
    await _openTab(tester, 'Home');

    expect(find.text('1 to review'), findsOneWidget);
  });

  testWidgets('home recounts its inbox after the job list is retried there', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    var jobLoads = 0;
    harness.repository.jobsHandler = () async {
      if (jobLoads++ == 0) {
        throw const ApiException(
          statusCode: 503,
          code: 'UNAVAILABLE',
          message: 'Screenshot jobs temporarily unavailable',
        );
      }
      return const [_reviewingJob];
    };
    await _pumpApp(tester, harness);
    expect(find.text('1 to review'), findsOneWidget);
    await _visitAddSheet(tester, find.text('Review inbox'));

    await tester.tap(find.byTooltip('Payments to review'));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.text('Retry'),
      200,
      scrollable: find.byType(Scrollable).last,
    );
    await tester.tap(find.text('Retry'));
    await tester.pumpAndSettle();
    await tester.pageBack();
    await tester.pumpAndSettle();

    expect(find.text('3 to review'), findsOneWidget);
    await _visitAddSheet(tester, find.text('3 waiting for your review'));
  });

  testWidgets('the owl\'s bubble never covers the amounts', (tester) async {
    for (final width in [320.0, 360.0, 390.0, 430.0]) {
      tester.view
        ..devicePixelRatio = 1
        ..physicalSize = Size(width, 800);
      addTearDown(tester.view.reset);
      final harness = await MobileTestHarness.create();
      harness.repository.notificationCapturePage =
          const NotificationCapturePage(
            items: [],
            pagination: Pagination(page: 1, limit: 20, total: 3, totalPages: 1),
            pendingCount: 3,
          );
      await tester.pumpWidget(harness.screen(const HomeScreen()));
      await tester.pumpAndSettle();
      expect(
        tester.getRect(find.byType(OwlBubble)).top,
        greaterThan(tester.getRect(find.text('Spending')).bottom),
        reason: '$width wide',
      );
      await tester.pumpWidget(const SizedBox.shrink());
    }
  });

  testWidgets('an empty ledger\'s button scrolls clear of the tab bar', (
    tester,
  ) async {
    const tabBar = 90.0;
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = const Size(320, 568)
      ..padding = const FakeViewPadding(top: 36, bottom: tabBar);
    addTearDown(tester.view.reset);
    final harness = await MobileTestHarness.create();
    harness.repository.statisticsValue = StatisticsOverview(
      month: monthKey(),
      currency: 'CNY',
      summary: const FlowSummary(
        grossExpenseMinor: 0,
        refundMinor: 0,
        netExpenseMinor: 0,
        incomeMinor: 0,
        transferMinor: 0,
        balanceMinor: 0,
        expenseCount: 0,
        refundCount: 0,
        incomeCount: 0,
        transferCount: 0,
        transactionCount: 0,
      ),
      recentTransactions: const [],
      dailyTrend: const [],
    );
    await tester.pumpWidget(harness.screen(const HomeScreen()));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(CustomScrollView), const Offset(0, -2000));
    await tester.pumpAndSettle();
    expect(
      tester.getRect(find.text('Add transaction')).bottom,
      lessThan(568 - tabBar),
    );
  });

  testWidgets('the bar follows a page that shrinks back to its top', (
    tester,
  ) async {
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = const Size(400, 600);
    addTearDown(tester.view.reset);
    final harness = await MobileTestHarness.create();
    Widget page(double height) => harness.screen(
      Scaffold(
        body: SkyScrollScope(
          child: CustomScrollView(
            slivers: [
              const PinnedHeaderSliver(
                child: SkyBar(
                  layout: SkyLayout.page,
                  title: SkyTitleSwap(
                    after: 78,
                    title: Text('Greeting'),
                    docked: Text('Docked'),
                  ),
                ),
              ),
              SliverToBoxAdapter(child: SizedBox(height: height)),
            ],
          ),
        ),
      ),
    );
    await tester.pumpWidget(page(2000));
    await tester.pumpAndSettle();
    await tester.drag(find.byType(CustomScrollView), const Offset(0, -400));
    await tester.pumpAndSettle();
    expect(find.text('Docked'), findsOneWidget);
    await tester.pumpWidget(page(100));
    await tester.pumpAndSettle();
    expect(find.text('Greeting'), findsOneWidget);
    expect(find.text('Docked'), findsNothing);
  });

  testWidgets(
    'home does not show the previous account after signing in offline',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final harness = await MobileTestHarness.create();
      const alice = SessionUser(
        id: 'user-alice',
        email: 'alice@zowl.local',
        displayName: 'Alice',
        avatarPreset: 'sprout',
        timezone: 'Asia/Shanghai',
      );
      const bob = SessionUser(
        id: 'user-bob',
        email: 'bob@zowl.local',
        displayName: 'Bob',
        avatarPreset: 'sprout',
        timezone: 'Asia/Shanghai',
      );
      harness.repository.user = alice;
      harness.repository.statisticsValue = StatisticsOverview(
        month: '2026-07',
        currency: 'CNY',
        summary: const FlowSummary(
          grossExpenseMinor: 123456,
          refundMinor: 0,
          netExpenseMinor: 123456,
          incomeMinor: 999900,
          transferMinor: 0,
          balanceMinor: 876444,
          expenseCount: 1,
          refundCount: 0,
          incomeCount: 1,
          transferCount: 0,
          transactionCount: 2,
        ),
        recentTransactions: [
          TransactionItem.fromJson({
            ...testTransactionJson,
            'id': 'tx-alice',
            'merchantName': 'Alice Private Clinic',
            'amountMinor': 123456,
          }),
        ],
      );

      await _pumpApp(tester, harness);
      expect(find.text('Alice Private Clinic'), findsOneWidget);

      final container = ProviderScope.containerOf(
        tester.element(find.byType(ZowlApp)),
      );
      await container.read(authControllerProvider.notifier).logout();
      await tester.pumpAndSettle();

      harness.repository.user = bob;
      harness.repository.statisticsHandler = (_, _) async =>
          throw const ApiException(
            statusCode: 0,
            code: 'NETWORK_ERROR',
            message: 'Offline',
          );
      await container
          .read(authControllerProvider.notifier)
          .login('bob@zowl.local', 'password123456');
      await tester.pumpAndSettle();

      expect(find.text('Alice Private Clinic'), findsNothing);
      expect(find.textContaining('8,764.44'), findsNothing);
    },
  );

  testWidgets(
    'retrying a failed home refresh while still offline does not throw',
    (tester) async {
      final harness = await MobileTestHarness.create();
      await tester.pumpWidget(harness.screen(const HomeScreen()));
      await tester.pumpAndSettle();
      expect(find.text('Mountain Cafe'), findsOneWidget);

      harness.repository.statisticsHandler = (_, _) async =>
          throw const ApiException(
            statusCode: 0,
            code: 'NETWORK_ERROR',
            message: 'Offline',
          );
      ProviderScope.containerOf(
        tester.element(find.byType(HomeScreen)),
      ).invalidate(statisticsProvider);
      await tester.pumpAndSettle();
      expect(find.text('Could not refresh: Offline'), findsOneWidget);

      await tester.tap(find.text('Retry'));
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.text('Could not refresh: Offline'), findsOneWidget);
    },
  );

  testWidgets(
    'retrying a failed home refresh ignores repeated taps while loading',
    (tester) async {
      final harness = await MobileTestHarness.create();
      await tester.pumpWidget(harness.screen(const HomeScreen()));
      await tester.pumpAndSettle();

      harness.repository.statisticsHandler = (_, _) async =>
          throw const ApiException(
            statusCode: 0,
            code: 'NETWORK_ERROR',
            message: 'Offline',
          );
      ProviderScope.containerOf(
        tester.element(find.byType(HomeScreen)),
      ).invalidate(statisticsProvider);
      await tester.pumpAndSettle();
      expect(find.text('Could not refresh: Offline'), findsOneWidget);

      final pending = Completer<StatisticsOverview>();
      var calls = 0;
      harness.repository.statisticsHandler = (_, _) {
        calls++;
        return pending.future;
      };
      await tester.tap(find.text('Retry'));
      await tester.pump();
      if (find.text('Retry').evaluate().isNotEmpty) {
        await tester.tap(find.text('Retry'));
        await tester.pump();
      }
      expect(calls, 1);

      pending.complete(testStatistics);
      await tester.pumpAndSettle();
    },
  );

  testWidgets('pulling to refresh while offline keeps the month and says so', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    await tester.pumpWidget(harness.screen(const HomeScreen()));
    await tester.pumpAndSettle();
    harness.repository.statisticsHandler = (_, _) async =>
        throw const ApiException(
          statusCode: 0,
          code: 'NETWORK_ERROR',
          message: 'Offline',
        );

    for (var pull = 0; pull < 2; pull++) {
      await tester.fling(
        find.byType(CustomScrollView),
        const Offset(0, 400),
        1000,
      );
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull);
      expect(find.byType(RefreshProgressIndicator), findsNothing);
      expect(find.text('Could not refresh: Offline'), findsOneWidget);
      expect(find.text('Mountain Cafe'), findsOneWidget);
    }
  });

  testWidgets(
    'a failed refresh keeps the month and offers Retry at once',
    (tester) async {
      final harness = await MobileTestHarness.create();
      await tester.pumpWidget(
        ZowlScope(
          overrides: harness.overrides,
          child: const ZowlApp(),
        ),
      );
      await tester.pumpAndSettle();
      harness.repository.statisticsHandler = (_, _) async =>
          throw const ApiException(
            statusCode: 0,
            code: 'NETWORK_ERROR',
            message: 'Offline',
          );
      ProviderScope.containerOf(
        tester.element(find.byType(HomeScreen)),
      ).invalidate(statisticsProvider);
      await tester.pump(const Duration(milliseconds: 100));
      await tester.pump(const Duration(milliseconds: 100));

      expect(find.text('Mountain Cafe'), findsOneWidget);
      final button = find.widgetWithText(TextButton, 'Retry');
      await tester.tap(button);
      await tester.pump(const Duration(milliseconds: 100));
      await tester.pump(const Duration(milliseconds: 100));
      expect(tester.widget<TextButton>(button).enabled, isTrue);
      expect(find.text('Mountain Cafe'), findsOneWidget);
      expect(tester.takeException(), isNull);

      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'home shows a first load that fails at once, and Retry loads the rest too',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final harness = await MobileTestHarness.create();
      harness.repository.statisticsHandler = (_, _) async =>
          throw const ApiException(
            statusCode: 0,
            code: 'NETWORK_ERROR',
            message: 'Offline',
          );
      harness.repository.notificationCapturesHandler = () async =>
          throw const ApiException(
            statusCode: 0,
            code: 'NETWORK_ERROR',
            message: 'Offline',
          );
      await tester.pumpWidget(
        ZowlScope(
          overrides: harness.overrides,
          child: const ZowlApp(),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 200));

      expect(find.byType(ErrorView), findsOneWidget);
      expect(find.text('Offline'), findsOneWidget);
      expect(find.byType(PageLoading), findsNothing);

      harness.repository.statisticsHandler = null;
      harness.repository.notificationCapturesHandler = null;
      await tester.tap(find.text('Retry'));
      await tester.pumpAndSettle();
      expect(find.text('Mountain Cafe'), findsOneWidget);
      expect(find.byTooltip('Payments to review'), findsOneWidget);
    },
  );
}
