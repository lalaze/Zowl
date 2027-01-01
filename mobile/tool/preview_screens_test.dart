// Renders every main screen with sample data at 360 × 800, light and dark.
// Not part of the automated suite. From mobile/:
//   ZOWL_PREVIEW_OUT=/tmp/zowl flutter test tool/preview_screens_test.dart
// ZOWL_PREVIEW_FONTS may name a directory of Nunito-*.ttf files that also
// carry CJK glyphs; without it Chinese renders as blocks. ZOWL_PREVIEW_HOUR
// sets the sky's hour (default 10), ZOWL_PREVIEW_LANG=en renders English, and
// ZOWL_PREVIEW_SIZE=412x915 another phone. ZOWL_PREVIEW_SCALE=1.3 enlarges
// the system font.
// ZOWL_PREVIEW_STRESS=1 renders long names, large amounts, the keyboard, lost
// connections, the dialogs and the capture service's states instead, and
// prints touch targets under 44 (rows cut by the screen's edge included).
// ZOWL_PREVIEW_FILM=1 renders frames of the motion instead of the screens.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:zowl_mobile/core/api.dart';
import 'package:zowl_mobile/core/l10n.dart';
import 'package:zowl_mobile/core/models.dart';
import 'package:zowl_mobile/core/payment_capture.dart';
import 'package:zowl_mobile/core/providers.dart';
import 'package:zowl_mobile/core/recurring_expenses.dart';
import 'package:zowl_mobile/core/day_time.dart';
import 'package:zowl_mobile/features/transactions/transaction_form_screen.dart';
import 'package:zowl_mobile/main.dart';

import '../test/support/test_harness.dart';

const _weights = [
  'Regular',
  'Medium',
  'SemiBold',
  'Bold',
  'ExtraBold',
  'Black',
];

Future<void> _loadFonts() async {
  final dir = Platform.environment['ZOWL_PREVIEW_FONTS'];
  for (final family in ['Nunito', 'Roboto', 'Ahem']) {
    final loader = FontLoader(family);
    for (final weight in _weights) {
      loader.addFont(
        dir == null
            ? rootBundle.load('assets/fonts/Nunito-$weight.ttf')
            : Future.value(
                ByteData.sublistView(
                  File('$dir/Nunito-$weight.ttf').readAsBytesSync(),
                ),
              ),
      );
    }
    await loader.load();
  }
  await (FontLoader(
    'MaterialIcons',
  )..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'))).load();
}

const _categories = [
  Category(
    id: 'food',
    name: '餐饮',
    kind: 'expense',
    color: '#f97316',
    icon: 'utensils',
  ),
  Category(
    id: 'grocery',
    name: '买菜',
    kind: 'expense',
    color: '#22c55e',
    icon: 'shopping-basket',
  ),
  Category(
    id: 'transport',
    name: '交通',
    kind: 'expense',
    color: '#3b82f6',
    icon: 'bus',
  ),
  Category(
    id: 'shopping',
    name: '购物',
    kind: 'expense',
    color: '#ec4899',
    icon: 'shopping-bag',
  ),
  Category(
    id: 'home',
    name: '居家',
    kind: 'expense',
    color: '#14b8a6',
    icon: 'house',
  ),
  Category(
    id: 'fun',
    name: '娱乐',
    kind: 'expense',
    color: '#a855f7',
    icon: 'clapperboard',
  ),
  Category(
    id: 'health',
    name: '医疗',
    kind: 'expense',
    color: '#ef4444',
    icon: 'heart-pulse',
  ),
  Category(
    id: 'edu',
    name: '学习',
    kind: 'expense',
    color: '#6366f1',
    icon: 'book-open',
  ),
  Category(
    id: 'digital',
    name: '数码',
    kind: 'expense',
    color: '#64748b',
    icon: 'laptop',
  ),
  Category(
    id: 'salary',
    name: '工资',
    kind: 'income',
    color: '#16a34a',
    icon: 'briefcase',
  ),
];

void main() {
  testWidgets('render the main screens', (tester) async {
    await _loadFonts();
    await initializeDateFormatting();
    final english = Platform.environment['ZOWL_PREVIEW_LANG'] == 'en';
    applyLanguage(english ? AppLanguage.en : AppLanguage.zh);
    final [width, height] = [
      for (final side
          in (Platform.environment['ZOWL_PREVIEW_SIZE'] ?? '360x800').split(
            'x',
          ))
        double.parse(side),
    ];
    final size = Size(width, height);
    final hour = int.parse(Platform.environment['ZOWL_PREVIEW_HOUR'] ?? '10');
    final now = DateTime.now();
    debugStoryClock = () => DateTime(now.year, now.month, now.day, hour);
    addTearDown(() => debugStoryClock = null);
    // The view itself, not just the surface: pages also size themselves from
    // MediaQuery, which would go on reporting the test's 800 wide default.
    tester.view.physicalSize = size * tester.view.devicePixelRatio;
    tester.view.padding = FakeViewPadding(
      top: 36 * tester.view.devicePixelRatio,
      bottom: 16 * tester.view.devicePixelRatio,
    );
    tester.view.viewPadding = tester.view.padding;
    tester.platformDispatcher.textScaleFactorTestValue = double.parse(
      Platform.environment['ZOWL_PREVIEW_SCALE'] ?? '1',
    );
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    addTearDown(tester.view.reset);

    final harness = await MobileTestHarness.create();
    await harness.preferences.setString('zowl-language', english ? 'en' : 'zh');
    final today = DateTime(now.year, now.month, now.day);
    TransactionItem tx(
      String id,
      String name,
      String categoryId,
      int minor,
      int daysAgo,
      int hour,
      int minute, {
      String type = 'expense',
      String pay = '支付宝',
    }) {
      final category = _categories.firstWhere((c) => c.id == categoryId);
      return TransactionItem(
        id: id,
        type: type,
        amountMinor: minor,
        currency: 'CNY',
        merchantName: name,
        categoryId: category.id,
        categoryName: category.name,
        categoryColor: category.color,
        paymentMethod: pay,
        transactionTime: today
            .subtract(Duration(days: daysAgo))
            .add(Duration(hours: hour, minutes: minute))
            .toIso8601String(),
        source: 'manual',
        description: '午餐套餐',
        currentRevisionId: 'r1',
        revisionNumber: 1,
      );
    }

    final items = [
      tx('1', '山岚咖啡', 'food', 3200, 0, 9, 12),
      tx('2', '地铁', 'transport', 600, 0, 8, 31, pay: '微信'),
      tx('3', '朴朴超市', 'grocery', 8640, 1, 20, 5),
      tx('4', '万达影城', 'fun', 9600, 1, 19, 40, pay: '微信'),
      tx(
        '5',
        '十一月工资',
        'salary',
        1280000,
        2,
        10,
        0,
        type: 'income',
        pay: '招商银行',
      ),
      tx('6', '淘宝 · 棉麻四件套与收纳箱', 'home', 25900, 2, 22, 18),
      tx('7', '兰州拉面', 'food', 2600, 3, 12, 22, pay: '微信'),
      tx('8', '中信书店', 'edu', 12800, 3, 16, 3),
    ];
    harness.repository.transactionValue = items.first;
    harness.repository.categoryItems = _categories;
    harness.repository.transactionPage = TransactionPage(
      items: items,
      pagination: const Pagination(page: 1, limit: 20, total: 8, totalPages: 1),
    );
    harness.repository.user = const SessionUser(
      id: 'user-1',
      email: 'demo@example.com',
      displayName: 'Ze',
      avatarPreset: 'sprout',
      timezone: 'Asia/Shanghai',
    );
    const daily = [
      4200, 1800, 9600, 2400, 0, 15800, 3200, 2600, 7400, 1200, 5600, 3800, //
      4280, 0, 6100, 2300, 8800, 3100, 1900, 15200, 4100, 18240, 3800, //
    ];
    final month = monthKey0(now);
    final peakDay = [for (var day = 1; day <= now.day; day++) day].reduce(
      (a, b) =>
          daily[(b - 1) % daily.length] > daily[(a - 1) % daily.length] ? b : a,
    );
    harness.repository.statisticsValue = StatisticsOverview(
      month: month,
      currency: 'CNY',
      summary: const FlowSummary(
        grossExpenseMinor: 618800,
        refundMinor: 0,
        netExpenseMinor: 618800,
        incomeMinor: 1280000,
        transferMinor: 0,
        balanceMinor: 661200,
        expenseCount: 38,
        refundCount: 0,
        incomeCount: 1,
        transferCount: 0,
        transactionCount: 39,
      ),
      categoryDistribution: const [
        DistributionItem(
          name: '餐饮',
          color: '#f97316',
          icon: 'utensils',
          amountMinor: 216000,
          transactionCount: 18,
          sharePercent: 34.9,
        ),
        DistributionItem(
          name: '购物',
          color: '#ec4899',
          icon: 'shopping-bag',
          amountMinor: 148000,
          transactionCount: 6,
          sharePercent: 23.9,
        ),
        DistributionItem(
          name: '买菜',
          color: '#22c55e',
          icon: 'shopping-basket',
          amountMinor: 102000,
          transactionCount: 7,
          sharePercent: 16.5,
        ),
        DistributionItem(
          name: '交通',
          color: '#3b82f6',
          icon: 'bus',
          amountMinor: 62800,
          transactionCount: 12,
          sharePercent: 10.1,
        ),
        DistributionItem(
          name: '娱乐',
          color: '#a855f7',
          icon: 'clapperboard',
          amountMinor: 52000,
          transactionCount: 3,
          sharePercent: 8.4,
        ),
        DistributionItem(
          name: '学习',
          color: '#6366f1',
          icon: 'book-open',
          amountMinor: 38000,
          transactionCount: 2,
          sharePercent: 6.2,
        ),
      ],
      sourceDistribution: const [
        DistributionItem(
          source: 'alipay',
          amountMinor: 380000,
          transactionCount: 22,
          sharePercent: 61.4,
        ),
        DistributionItem(
          source: 'wechat',
          amountMinor: 160000,
          transactionCount: 11,
          sharePercent: 25.9,
        ),
        DistributionItem(
          source: 'manual',
          amountMinor: 78800,
          transactionCount: 5,
          sharePercent: 12.7,
        ),
      ],
      recentTransactions: items,
      dailyTrend: [
        for (
          var day = 1;
          day <= DateTime(now.year, now.month + 1, 0).day;
          day++
        )
          TrendPoint(
            label: '$day',
            date: '$month-${day.toString().padLeft(2, '0')}',
            netExpenseMinor: day <= now.day
                ? daily[(day - 1) % daily.length] * 10
                : 0,
            incomeMinor: day == 10 ? 1280000 : 0,
          ),
      ],
      monthlyTrend: [
        for (final (index, value) in [
          520000,
          610000,
          480000,
          702000,
          655000,
          618800,
        ].indexed)
          TrendPoint(
            label: '$index',
            month: monthKey0(DateTime(now.year, now.month - 5 + index)),
            netExpenseMinor: value,
            incomeMinor: 1280000,
          ),
      ],
      peakSpendingDay: PeakSpendingDay(
        date: '$month-${peakDay.toString().padLeft(2, '0')}',
        netExpenseMinor: daily[(peakDay - 1) % daily.length] * 10,
        expenseCount: 3,
      ),
    );
    // Last month spent steadily to its end, so its ridge rises behind
    // this month's hill instead of copying it.
    final lastMonth = DateTime(now.year, now.month - 1);
    final thisMonth = harness.repository.statisticsValue;
    harness.repository.statisticsHandler = (key, _) async => key == month
        ? thisMonth
        : StatisticsOverview(
            month: key,
            currency: 'CNY',
            summary: thisMonth.summary,
            recentTransactions: const [],
            dailyTrend: [
              for (
                var day = 1;
                day <= DateTime(lastMonth.year, lastMonth.month + 1, 0).day;
                day++
              )
                TrendPoint(
                  label: '$day',
                  date: '$key-${day.toString().padLeft(2, '0')}',
                  netExpenseMinor: daily[(day - 1) % daily.length] * 4,
                  incomeMinor: 0,
                ),
            ],
          );
    NotificationCaptureItem capture(
      String id,
      String platform,
      int minor,
      String? merchant, {
      String status = 'unique',
    }) => NotificationCaptureItem(
      id: id,
      platform: platform,
      captureMethod: 'payment_page',
      notificationPostedAt: today
          .add(const Duration(hours: 9))
          .toIso8601String(),
      amountMinor: minor,
      currency: 'CNY',
      transactionTime: today.add(const Duration(hours: 9)).toIso8601String(),
      confidenceBasisPoints: 9500,
      merchantName: merchant,
      categoryId: 'food',
      paymentMethod: platform == 'wechat' ? '微信' : '支付宝',
      duplicateStatus: status,
      duplicateAssessmentDigest: 'a',
      duplicateTransactionId: status == 'unique' ? null : 'b1',
      status: 'reviewing',
    );
    harness.repository.notificationCapturePage = NotificationCapturePage(
      items: [
        capture('c1', 'alipay', 3200, '山岚咖啡'),
        capture('c2', 'wechat', 1880, null),
        capture('c3', 'taobao', 12900, '棉麻生活馆', status: 'possible_duplicate'),
      ],
      pagination: const Pagination(page: 1, limit: 20, total: 3, totalPages: 1),
      pendingCount: 3,
    );

    final boundaryKey = GlobalKey();
    final container = ProviderContainer(
      overrides: harness.overrides,
      retry: (_, _) => null,
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      RepaintBoundary(
        key: boundaryKey,
        child: UncontrolledProviderScope(
          container: container,
          child: const ZowlApp(),
        ),
      ),
    );
    final out = Directory(
      Platform.environment['ZOWL_PREVIEW_OUT'] ?? '/tmp/zowl-preview',
    )..createSync(recursive: true);
    Future<void> settle() async {
      // Decode the backdrops for real, then draw them.
      await tester.runAsync(() async {
        for (final element in find.byType(Image).evaluate()) {
          await precacheImage((element.widget as Image).image, element);
        }
      });
      await tester.pumpAndSettle();
    }

    Future<void> shoot(String name) async {
      final error = tester.takeException();
      if (error != null) debugPrint('$name: $error');
      await tester.runAsync(() async {
        final boundary =
            boundaryKey.currentContext!.findRenderObject()!
                as RenderRepaintBoundary;
        final image = await boundary.toImage(pixelRatio: 2);
        final data = await image.toByteData(format: ui.ImageByteFormat.png);
        File(
          '${out.path}/$name.png',
        ).writeAsBytesSync(data!.buffer.asUint8List());
        image.dispose();
      });
    }

    Future<void> capture2(String name) async {
      await settle();
      await shoot(name);
    }

    final router = container.read(routerProvider);
    if (Platform.environment['ZOWL_PREVIEW_FILM'] != null) {
      // Motion instead of screens: a frame every 60 ms as Home and Insights
      // appear, then Home at a few scroll offsets.
      Future<void> film(String name, int frames) async {
        for (var i = 0; i < frames; i++) {
          await tester.pump(const Duration(milliseconds: 60));
          await shoot('film_${name}_${i.toString().padLeft(2, '0')}');
        }
      }

      await film('home', 24);
      await tester.pumpAndSettle();
      for (final offset in [0, 50, 100, 150, 200, 250, 300]) {
        tester
            .state<ScrollableState>(find.byType(Scrollable).first)
            .position
            .jumpTo(offset.toDouble());
        await tester.pump();
        await shoot('scroll_home_$offset');
      }
      router.go('/statistics');
      await film('insights', 24);
      return;
    }
    await tester.pumpAndSettle();
    if (Platform.environment['ZOWL_PREVIEW_RECURRING'] != null) {
      final rent = tr('Rent', '房租');
      final power = tr('Electricity', '电费');
      final rules = [
        for (final (index, name) in [
          rent,
          power,
          tr('Membership', '会员费'),
        ].indexed)
          ExpenseRule(
            id: 'r$index',
            name: name,
            version: 1,
            merchantName: null,
            amountMinor: [260000, null, 19800][index],
            categoryId: 'home',
            dayOfMonth: 8,
            monthOfYear: index == 2 ? 1 : null,
            pausedAt: index == 2 ? '2026-12-01' : null,
            nextDueDate: '2027-01-08',
            settled: [
              for (final (i, status) in [
                Settlement.autoLinked,
                Settlement.posted,
              ].indexed)
                SettledExpense(
                  id: 's$index$i',
                  version: 2,
                  dueDate: '2026-${11 - i}-08',
                  status: index == 1 ? Settlement.skipped : status,
                  transactionVoided: index == 2 && i == 0,
                ),
            ],
          ),
      ];
      final match = PendingExpense(
        id: 'rent',
        version: 1,
        name: rent,
        merchantName: null,
        amountMinor: 260000,
        categoryId: 'home',
        dueDate: '2026-12-08',
        matches: [
          ExpenseMatch(
            id: 't',
            merchantName: tr('Valley Apartments', '山谷公寓'),
            description: null,
            amountMinor: 260000,
            transactionTime: '2026-12-07T04:15:00Z',
          ),
        ],
      );
      final varying = PendingExpense(
        id: 'power',
        version: 1,
        name: power,
        merchantName: tr('Clear Power', '清风电力'),
        amountMinor: null,
        categoryId: null,
        dueDate: '2026-12-08',
        matches: const [],
      );
      router.push('/recurring');
      for (final brightness in Brightness.values.reversed) {
        tester.platformDispatcher.platformBrightnessTestValue = brightness;
        for (final (name, pending) in <(String, List<PendingExpense>)>[
          ('match', [match]),
          ('varying', [varying]),
          ('list', []),
          ('empty', []),
        ]) {
          harness.repository.loadExpenses = () async => RecurringExpenses(
            rules: name == 'empty' ? [] : rules,
            pending: pending,
          );
          container.invalidate(accountExpensesProvider);
          await capture2('${name}_${brightness.name}');
        }
        await tester.tap(find.byIcon(Icons.add_rounded).last);
        await capture2('add_${brightness.name}');
        router.pop();
        await tester.pumpAndSettle();
      }
      return;
    }
    if (Platform.environment['ZOWL_PREVIEW_STRESS'] != null) {
      // Long names, large amounts, the keyboard, lost connections, every
      // confirmation dialog and the capture service's states, in Chinese.
      final semantics = tester.ensureSemantics();
      final repository = harness.repository;
      final bridge = harness.capture;
      const long = '浙江省某某连锁餐饮管理有限公司西湖文化广场店';
      const offline = ApiException(
        statusCode: 0,
        code: 'NETWORK_ERROR',
        message: '无法连接服务器，请检查网络后重试',
      );
      TransactionItem big(String id, String name, int minor, String type) => tx(
        id,
        name,
        type == 'income' ? 'salary' : 'food',
        minor,
        0,
        1,
        5,
        type: type,
        pay: '招商银行储蓄卡（尾号 0000）',
      );
      final stress = [
        big('b1', long, 123456789, 'expense'),
        big('b2', '退款：$long', 9999900, 'refund'),
        big('b3', '年终奖', 1234567890, 'income'),
        ...items,
      ];
      final captures = NotificationCapturePage(
        items: [
          capture('c1', 'alipay', 123456789, long),
          capture('c2', 'wechat', 1880, null),
          capture('c3', 'taobao', 12900, '棉麻生活馆', status: 'possible_duplicate'),
        ],
        pagination: const Pagination(
          page: 1,
          limit: 20,
          total: 3,
          totalPages: 1,
        ),
        pendingCount: 3,
      );
      final normal = repository.statisticsValue;
      final keyboard = FakeViewPadding(
        bottom: 320 * tester.view.devicePixelRatio,
      );
      void reload() {
        container.read(ledgerRefreshProvider.notifier).refresh();
        container
          ..invalidate(statisticsProvider)
          ..invalidate(notificationCapturePageProvider)
          ..invalidate(notificationCapturePagesProvider)
          ..invalidate(notificationHistoryProvider)
          ..invalidate(transactionProvider)
          ..invalidate(categoriesProvider)
          ..invalidate(pendingReviewCountProvider);
      }

      PaymentCaptureStatus status({
        bool enabled = true,
        bool granted = true,
        bool connected = true,
        bool paused = false,
        String? error,
        int queued = 0,
      }) => PaymentCaptureStatus(
        supported: true,
        enabled: enabled,
        enabledSources: const {'alipay', 'wechat'},
        accessibilityAccessGranted: granted,
        accessibilityConnected: connected,
        authPaused: paused,
        syncError: error,
        queuedCount: queued,
        lastCaptureAt: today.millisecondsSinceEpoch,
      );

      // Prints every control whose touch target is under 44 on a side.
      void targets(String name) {
        final seen = <String>{};
        void visit(SemanticsNode node) {
          final data = node.getSemanticsData();
          final size = node.rect.size;
          if (data.hasAction(SemanticsAction.tap) &&
              !data.flagsCollection.isHidden &&
              (size.width < 43.5 || size.height < 43.5) &&
              seen.add(data.label)) {
            debugPrint(
              'TARGET $name "${data.label.replaceAll('\n', ' ')}'
              '${data.tooltip}" ${size.width.round()}x${size.height.round()}',
            );
          }
          node.visitChildren((child) {
            visit(child);
            return true;
          });
        }

        visit(
          tester.binding.renderViews.first.owner!.semanticsOwner!
              .rootSemanticsNode!,
        );
      }

      for (final brightness in Brightness.values.reversed) {
        tester.platformDispatcher.platformBrightnessTestValue = brightness;
        final mode = brightness.name;
        Future<void> shot(String name) async {
          await capture2('${name}_$mode');
          if (brightness == Brightness.light) targets(name);
        }

        Future<void> back() async {
          router.pop();
          await tester.pumpAndSettle();
        }

        Future<void> scrollBy(double dy) async {
          await tester.drag(
            find.byType(CustomScrollView).last,
            Offset(0, -dy),
            warnIfMissed: false,
          );
          await tester.pumpAndSettle();
        }

        Future<void> type(Finder field) async {
          await tester.ensureVisible(field);
          await tester.pumpAndSettle();
          await tester.tap(field);
          tester.view.viewInsets = keyboard;
          await tester.pumpAndSettle();
        }

        Future<void> hideKeyboard() async {
          FocusManager.instance.primaryFocus?.unfocus();
          tester.view.viewInsets = FakeViewPadding.zero;
          await tester.pumpAndSettle();
        }

        // Long names and large amounts.
        repository
          ..transactionPage = TransactionPage(
            items: stress,
            pagination: Pagination(
              page: 1,
              limit: 20,
              total: stress.length,
              totalPages: 1,
            ),
          )
          ..notificationCapturePage = captures
          ..transactionValue = stress.first
          ..statisticsValue = StatisticsOverview(
            month: month,
            currency: 'CNY',
            summary: const FlowSummary(
              grossExpenseMinor: 123456789,
              refundMinor: 0,
              netExpenseMinor: 123456789,
              incomeMinor: 1234567890,
              transferMinor: 0,
              balanceMinor: -123456789,
              expenseCount: 2,
              refundCount: 1,
              incomeCount: 1,
              transferCount: 0,
              transactionCount: 4,
            ),
            categoryDistribution: normal.categoryDistribution,
            sourceDistribution: normal.sourceDistribution,
            recentTransactions: stress,
            dailyTrend: [
              for (final point in normal.dailyTrend)
                TrendPoint(
                  label: point.label,
                  date: point.date,
                  netExpenseMinor: point.netExpenseMinor * 2500,
                  incomeMinor: 0,
                ),
            ],
            monthlyTrend: normal.monthlyTrend,
          )
          ..statisticsHandler = null;
        router.go('/');
        reload();
        await tester.pumpAndSettle();
        await shot('long_home');
        await scrollBy(420);
        await shot('long_home2');
        router.go('/transactions');
        await tester.pumpAndSettle();
        await shot('long_activity');
        await tester.tap(find.byTooltip('搜索').first);
        await tester.pumpAndSettle();
        tester.view.viewInsets = keyboard;
        await shot('search_keyboard');
        await hideKeyboard();
        await tester.tap(find.byTooltip('关闭搜索'));
        await tester.pumpAndSettle();
        router.go('/statistics');
        await tester.pumpAndSettle();
        await shot('long_insights');
        router.go('/');
        await tester.pumpAndSettle();
        router.push('/transactions/b1');
        await tester.pumpAndSettle();
        await shot('long_detail');
        await tester.ensureVisible(find.text('作废'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('作废'));
        await shot('dialog_void');
        await back();
        await back();

        // The entry form with the keyboard up.
        router.push('/transactions/new');
        await tester.pumpAndSettle();
        await type(find.byType(TextFormField).first);
        await shot('form_keyboard_amount');
        await tester.enterText(find.byType(TextFormField).first, '123456.78');
        await shot('form_keyboard_long');
        await hideKeyboard();
        await type(find.byType(TextFormField).at(1));
        await shot('form_keyboard_merchant');
        await hideKeyboard();
        await tester.ensureVisible(find.text('更多信息'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('更多信息'));
        await tester.pumpAndSettle();
        await type(find.byType(TextFormField).last);
        await shot('form_keyboard_description');
        await hideKeyboard();
        repository.createHandler = (_) async => throw offline;
        await tester.drag(
          find.byType(CustomScrollView).last,
          const Offset(0, 2000),
        );
        await tester.pumpAndSettle();
        await tester.tap(find.text('确认入账'));
        await shot('form_offline');
        repository.createHandler = null;
        // Leaving with unsaved input asks first.
        await tester.tap(find.byType(BackButtonIcon).last);
        await shot('dialog_discard');
        if (find.byType(AlertDialog).evaluate().isNotEmpty) await back();
        router.go('/');
        await tester.pumpAndSettle();

        // The review inbox.
        router.push('/imports/notifications');
        await tester.pumpAndSettle();
        await shot('long_inbox');
        await tester.tap(find.text('+ 补充商户'));
        tester.view.viewInsets = keyboard;
        await shot('dialog_merchant_keyboard');
        tester.view.viewInsets = FakeViewPadding.zero;
        await back();
        await tester.tap(find.text('编辑').first);
        await tester.pumpAndSettle();
        await shot('inbox_edit');
        await type(find.byType(TextFormField).at(1));
        await shot('inbox_edit_keyboard');
        await hideKeyboard();
        await back();
        await tester.ensureVisible(find.text('确认入账').last);
        await tester.pumpAndSettle();
        await tester.tap(find.text('确认入账').last);
        await shot('dialog_duplicate');
        await back();
        await tester.tap(find.byTooltip('批量核对'));
        await tester.pumpAndSettle();
        await tester.tap(find.text('全选'));
        await shot('inbox_batch');
        await tester.tap(find.textContaining('核对并入账'));
        await shot('dialog_batch');
        await back();
        router.go('/');
        await tester.pumpAndSettle();

        // The capture service.
        for (final (name, value) in [
          ('on', status()),
          ('denied', status(granted: false, connected: false)),
          ('disconnected', status(connected: false)),
          (
            'sync_failed',
            status(
              paused: true,
              queued: 12,
              error: '无法连接服务器，请检查网络后重试',
            ),
          ),
        ]) {
          bridge.status = value;
          router.push('/settings/payment-capture');
          await tester.pumpAndSettle();
          await shot('capture_$name');
          if (name == 'on') {
            await scrollBy(700);
            await shot('capture_on2');
            await scrollBy(900);
            await shot('capture_on3');
            await tester.tap(find.text('单笔自动入账上限'));
            tester.view.viewInsets = keyboard;
            await shot('dialog_limit_keyboard');
            tester.view.viewInsets = FakeViewPadding.zero;
            await back();
          }
          if (name == 'sync_failed') {
            await Scrollable.ensureVisible(
              tester.element(find.text('总开关')),
              alignment: .5,
            );
            await tester.pumpAndSettle();
            await tester.tap(find.text('总开关'));
            await shot('dialog_queued');
            await back();
          }
          await back();
        }
        bridge.status = status(enabled: false, granted: false);
        router.push('/settings/payment-capture');
        await tester.pumpAndSettle();
        await shot('capture_off');
        await tester.scrollUntilVisible(
          find.text('总开关'),
          300,
          scrollable: find
              .descendant(
                of: find.byType(CustomScrollView).last,
                matching: find.byType(Scrollable),
              )
              .first,
        );
        await tester.pumpAndSettle();
        await tester.tap(find.text('总开关'));
        await shot('dialog_enable');
        await back();
        await back();

        // Nothing reachable.
        repository
          ..statisticsHandler = ((_, _) async => throw offline)
          ..transactionsHandler = ((_) async => throw offline)
          ..transactionHandler = ((_) async => throw offline)
          ..categoriesHandler = (() async => throw offline)
          ..notificationCapturesHandler = (() async => throw offline);
        reload();
        for (final (name, route) in [
          ('home', '/'),
          ('activity', '/transactions'),
          ('insights', '/statistics'),
        ]) {
          router.go(route);
          await tester.pumpAndSettle();
          if (name == 'home') await scrollBy(-2000);
          await shot('offline_$name');
        }
        // The same screens without their cached figures.
        router.go('/');
        await tester.pumpAndSettle();
        for (final (name, route) in [
          ('detail', '/transactions/zz'),
          ('form', '/transactions/new'),
          ('inbox', '/imports/notifications'),
        ]) {
          router.push(route);
          await tester.pumpAndSettle();
          await shot('offline_$name');
          await back();
        }
        repository
          ..transactionsHandler = null
          ..transactionHandler = null
          ..categoriesHandler = null
          ..notificationCapturesHandler = null;
      }
      // Lets the queued messages leave.
      for (var i = 0; i < 8; i++) {
        await tester.pump(const Duration(seconds: 5));
        await tester.pumpAndSettle();
      }
      // The entry form opened before its categories ever loaded.
      repository.categoriesHandler = () async => throw offline;
      tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
      await tester.pumpWidget(
        RepaintBoundary(
          key: boundaryKey,
          child: harness.screen(const TransactionFormScreen()),
        ),
      );
      await capture2('offline_form_first_light');
      await tester.pumpWidget(const SizedBox());
      container.dispose();
      semantics.dispose();
      tester.platformDispatcher.clearPlatformBrightnessTestValue();
      return;
    }
    if (Platform.environment['ZOWL_PREVIEW_MORE'] != null) {
      // Sheets and the empty and failed states, light only.
      Future<void> sheet(String name, String route, Finder opener) async {
        router.go(route);
        await tester.pumpAndSettle();
        await Scrollable.ensureVisible(tester.element(opener), alignment: .5);
        await tester.pumpAndSettle();
        await tester.tap(opener);
        await capture2('more_$name');
        router.pop();
        await tester.pumpAndSettle();
      }

      await sheet('profile', '/settings', find.text('个人资料'));
      await sheet('language', '/settings', find.text('语言'));
      await sheet('account', '/settings', find.text('账号与会话'));
      await sheet('filters', '/transactions', find.byTooltip('更多筛选'));
      router.push('/transactions/new');
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('全部分类'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('全部分类'));
      await capture2('more_categories');
      router.pop();
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.text('CNY'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('CNY'));
      await capture2('more_currency');
      router.pop();
      await tester.pumpAndSettle();
      await tester.tap(find.text('确认入账'));
      await capture2('more_form_invalid');
      router.pop();
      await tester.pumpAndSettle();
      router.push('/settings/admin');
      await capture2('more_admin');
      router.pop();
      await tester.pumpAndSettle();
      void reload() {
        container.read(ledgerRefreshProvider.notifier).refresh();
        container
          ..invalidate(statisticsProvider)
          ..invalidate(notificationCapturePageProvider)
          ..invalidate(notificationCapturePagesProvider)
          ..invalidate(pendingReviewCountProvider);
      }

      final full = harness.repository.statisticsValue;
      harness.repository
        ..notificationCapturePage = const NotificationCapturePage(
          items: [],
          pagination: Pagination(page: 1, limit: 20, total: 0, totalPages: 1),
          pendingCount: 0,
        )
        ..transactionPage = const TransactionPage(
          items: [],
          pagination: Pagination(page: 1, limit: 20, total: 0, totalPages: 1),
        )
        ..statisticsHandler = (key, _) async => StatisticsOverview(
          month: key,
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
          dailyTrend: [
            for (final point in full.dailyTrend)
              TrendPoint(
                label: point.label,
                date: point.date,
                netExpenseMinor: 0,
                incomeMinor: 0,
              ),
          ],
        );
      for (final (name, route) in [
        ('home', '/'),
        ('activity', '/transactions'),
        ('insights', '/statistics'),
        ('inbox', '/imports/notifications'),
      ]) {
        reload();
        router.go(name == 'inbox' ? '/' : route);
        if (name == 'inbox') router.push(route);
        await tester.pumpAndSettle();
        await capture2('empty_$name');
        if (name == 'home') {
          await tester.drag(
            find.byType(CustomScrollView).first,
            const Offset(0, -2000),
          );
          await capture2('empty_home_end');
        }
      }
      harness.repository.statisticsHandler = (_, _) async =>
          throw const ApiException(
            statusCode: 0,
            code: 'NETWORK',
            message: '无法连接服务器，请检查网络',
          );
      router.go('/');
      reload();
      await tester.pumpAndSettle();
      await capture2('error_home');
      return;
    }
    for (final brightness in Brightness.values.reversed) {
      tester.platformDispatcher.platformBrightnessTestValue = brightness;
      await tester.pumpAndSettle();
      final mode = brightness.name;
      for (final (name, route) in [
        ('home', '/'),
        ('activity', '/transactions'),
        ('insights', '/statistics'),
        ('me', '/settings'),
      ]) {
        router.go(route);
        await tester.pumpAndSettle();
        await capture2('${name}_$mode');
        if (name == 'home' || name == 'insights' || name == 'activity') {
          await tester.drag(
            find.byType(Scrollable).last,
            const Offset(0, -420),
            warnIfMissed: false,
          );
          await tester.pumpAndSettle();
          await capture2('${name}2_$mode');
          await tester.drag(
            find.byType(Scrollable).last,
            const Offset(0, 2000),
            warnIfMissed: false,
          );
          await tester.pumpAndSettle();
          if (name == 'insights') {
            // Hold a day on the hill to show its readout.
            final hill = find.bySemanticsLabel(
              RegExp(english ? r'^Spending by day ' : r'^到 \d+ 日累计支出'),
            );
            await tester.tapAt(tester.getCenter(hill).translate(-60, 0));
            await capture2('insights3_$mode');
            await tester.tapAt(tester.getCenter(hill).translate(-60, 0));
            await tester.pumpAndSettle();
            // Last month, where the owl stands at the month's end.
            await tester.tap(
              find.byTooltip(english ? 'Previous month' : '上个月'),
            );
            await capture2('insights4_$mode');
            await tester.tap(find.byTooltip(english ? 'Next month' : '下个月'));
            await tester.pumpAndSettle();
            for (final (tab, label) in [
              ('trend', english ? 'Trends' : '趋势'),
              ('source', english ? 'Source' : '来源'),
              ('category', english ? 'Category' : '分类'),
            ]) {
              await Scrollable.ensureVisible(
                tester.element(find.text(label)),
                alignment: .3,
              );
              await tester.pumpAndSettle();
              await tester.tap(find.text(label));
              await tester.pumpAndSettle();
              if (tab != 'category') await capture2('insights_${tab}_$mode');
            }
            await tester.drag(
              find.byType(Scrollable).last,
              const Offset(0, 3000),
              warnIfMissed: false,
            );
            await tester.pumpAndSettle();
          }
        }
        if (name == 'me') {
          await tester.tap(find.text(english ? 'Appearance' : '外观'));
          await tester.pumpAndSettle();
          await capture2('appearance_$mode');
          router.pop();
          await tester.pumpAndSettle();
        }
      }
      router.go('/');
      await tester.pumpAndSettle();
      await tester.tap(
        find.bySemanticsLabel(english ? 'Add to ledger' : '记一笔').first,
      );
      await tester.pumpAndSettle();
      await capture2('add_$mode');
      router.pop();
      await tester.pumpAndSettle();
      for (final (name, route) in [
        ('detail', '/transactions/1'),
        ('form', '/transactions/new'),
        ('inbox', '/imports/notifications'),
        ('imports', '/imports'),
        ('edit', '/transactions/1/edit'),
        ('review', '/imports/screenshots/job-1'),
        ('capture', '/settings/payment-capture'),
      ]) {
        router.push(route, extra: name == 'edit' ? items.first : null);
        await tester.pumpAndSettle();
        await capture2('${name}_$mode');
        if (name == 'capture' || name == 'form') {
          await tester.drag(
            find.byType(CustomScrollView).last,
            Offset(0, name == 'form' ? -360 : -900),
            warnIfMissed: false,
          );
          await tester.pumpAndSettle();
          await capture2('${name}2_$mode');
        }
        router.pop();
        await tester.pumpAndSettle();
      }
    }
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
    await tester.pumpAndSettle();
    await container.read(authControllerProvider.notifier).logout();
    await tester.pumpAndSettle();
    await capture2('login_light');
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
    await capture2('login_dark');
    tester.platformDispatcher.clearPlatformBrightnessTestValue();
  });
}

String monthKey0(DateTime d) =>
    '${d.year}-${d.month.toString().padLeft(2, '0')}';
