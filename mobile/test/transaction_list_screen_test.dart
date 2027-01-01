import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:zowl_mobile/core/api.dart';
import 'package:zowl_mobile/core/day_time.dart';
import 'package:zowl_mobile/core/l10n.dart';
import 'package:zowl_mobile/core/models.dart';
import 'package:zowl_mobile/core/providers.dart';
import 'package:zowl_mobile/features/shell/app_shell.dart';
import 'package:zowl_mobile/features/transactions/transaction_list_screen.dart';
import 'package:zowl_mobile/features/transactions/transaction_row.dart';

import 'support/fixtures.dart';
import 'support/ledger_clock.dart';
import 'support/test_harness.dart';

TransactionItem _transaction(int index, {String? merchant}) => TransactionItem(
  id: 'tx-$index',
  type: 'expense',
  amountMinor: 1000 + index,
  amount: '${10 + index ~/ 100}.${(index % 100).toString().padLeft(2, '0')}',
  currency: 'CNY',
  merchantName: merchant ?? 'Paged merchant $index',
  transactionTime:
      '2026-07-18T04:${(index % 60).toString().padLeft(2, '0')}:00.000Z',
  source: 'manual',
  currentRevisionId: 'revision-$index',
  revisionNumber: 1,
);

void main() {
  setUp(pinLedgerClock);

  testWidgets('daily totals split at ledger midnight even away from home', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    final june = DateTime.utc(2026, 6, 30, 16);
    final shanghai = june.toLocal().hour != 0;
    final midnight = shanghai ? june : DateTime.utc(2026, 7, 1);
    harness.repository.user = SessionUser.fromJson({
      ...testUserJson,
      'timezone': shanghai ? 'Asia/Shanghai' : 'UTC',
    });
    harness.repository.transactionPage = TransactionPage(
      items: [
        for (final minutes in [1, -1])
          TransactionItem.fromJson({
            ...testTransactionJson,
            'id': 'payment-$minutes',
            'transactionTime': midnight
                .add(Duration(minutes: minutes))
                .toIso8601String(),
          }),
      ],
      pagination: const Pagination(page: 1, limit: 20, total: 2, totalPages: 1),
    );
    await tester.pumpWidget(
      harness.screen(
        Consumer(
          builder: (_, ref, _) => ref.watch(authControllerProvider).hasValue
              ? const TransactionListScreen()
              : const SizedBox.shrink(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('-¥71.60'), findsNothing);
    expect(find.text('-¥35.80'), findsNWidgets(4));
    expect(find.textContaining('23:59'), findsOneWidget);
    expect(find.textContaining('00:01'), findsOneWidget);
  });

  testWidgets(
    'transaction list renders ledger facts grouped by transaction day',
    (tester) async {
      final harness = await MobileTestHarness.create();
      final yesterday = storyNow().subtract(const Duration(days: 1));
      harness.repository.transactionPage = TransactionPage(
        items: [
          TransactionItem(
            id: testTransaction.id,
            type: testTransaction.type,
            amountMinor: testTransaction.amountMinor,
            amount: testTransaction.amount,
            currency: testTransaction.currency,
            merchantName: testTransaction.merchantName,
            description: testTransaction.description,
            categoryId: testTransaction.categoryId,
            categoryName: testTransaction.categoryName,
            transactionTime: yesterday.toUtc().toIso8601String(),
            source: testTransaction.source,
            paymentMethod: testTransaction.paymentMethod,
            currentRevisionId: testTransaction.currentRevisionId,
            revisionNumber: testTransaction.revisionNumber,
          ),
        ],
        pagination: const Pagination(
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
        ),
      );

      await tester.pumpWidget(harness.screen(const TransactionListScreen()));
      await tester.pumpAndSettle();

      expect(find.text('Mountain Cafe'), findsOneWidget);
      expect(find.textContaining('Yesterday · '), findsOneWidget);
      // The day header carries the day's net, the row carries the amount.
      expect(find.text('-¥35.80'), findsNWidgets(2));
      expect(harness.repository.transactionRequests.single.page, 1);
    },
  );

  testWidgets('search and quick type filters reload through the public query', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    await tester.pumpWidget(harness.screen(const TransactionListScreen()));
    await tester.pumpAndSettle();

    expect(find.byType(SearchBar), findsNothing);
    await tester.tap(find.byTooltip('Search'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(SearchBar), 'Coffee');
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await tester.pumpAndSettle();
    expect(harness.repository.transactionRequests.last.keyword, 'Coffee');

    await tester.tap(find.text('Expense'));
    await tester.pumpAndSettle();
    expect(harness.repository.transactionRequests.last.type, 'expense');

    await tester.tap(find.byTooltip('Clear search'));
    await tester.pumpAndSettle();
    expect(harness.repository.transactionRequests.last.keyword, '');
  });

  testWidgets(
    'advanced filters forward type, source, category, and inclusive dates',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final harness = await MobileTestHarness.create();
      await tester.pumpWidget(harness.screen(const TransactionListScreen()));
      await tester.pumpAndSettle();

      await tester.tap(find.byTooltip('More filters'));
      await tester.pumpAndSettle();
      expect(find.text('Filter transactions'), findsOneWidget);

      await tester.tap(find.widgetWithText(ChoiceChip, 'Refund'));
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.widgetWithText(ChoiceChip, 'Food'));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(ChoiceChip, 'Food'));
      await tester.pumpAndSettle();

      await tester.ensureVisible(
        find.widgetWithText(ChoiceChip, 'Screenshots'),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(ChoiceChip, 'Screenshots'));
      await tester.pumpAndSettle();

      await tester.ensureVisible(find.text('Choose date range'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Choose date range'));
      await tester.pumpAndSettle();
      final now = storyNow();
      await tester.tap(find.byTooltip('Switch to input'));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.widgetWithText(TextField, 'Start Date'),
        '${now.month}/10/${now.year}',
      );
      await tester.enterText(
        find.widgetWithText(TextField, 'End Date'),
        '${now.month}/12/${now.year}',
      );
      tester.testTextInput.hide();
      await tester.pump();
      await tester.tap(find.text('OK'));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Apply'));
      await tester.pumpAndSettle();

      final request = harness.repository.transactionRequests.last;
      expect(request.type, 'refund');
      expect(request.source, 'screenshot');
      expect(request.categoryId, 'food');
      expect(
        request.dateFrom,
        '${now.year}-${now.month.toString().padLeft(2, '0')}-10',
      );
      expect(
        request.dateTo,
        '${now.year}-${now.month.toString().padLeft(2, '0')}-12',
      );
      // Active filters stay visible and individually removable.
      expect(find.widgetWithText(InputChip, 'Refunds'), findsOneWidget);
      expect(find.widgetWithText(InputChip, 'Screenshot'), findsOneWidget);
      expect(find.widgetWithText(InputChip, 'Food'), findsOneWidget);
      await tester.tap(find.text('Clear all'));
      await tester.pumpAndSettle();
      final cleared = harness.repository.transactionRequests.last;
      expect(cleared.type, isNull);
      expect(cleared.source, isNull);
      expect(cleared.categoryId, isNull);
      expect(cleared.dateFrom, isNull);
      expect(find.byType(InputChip), findsNothing);
    },
  );

  testWidgets(
    'pagination appends results and pull-to-refresh resets page one',
    (tester) async {
      final harness = await MobileTestHarness.create();
      harness.repository.transactionsHandler = (request) async =>
          request.page == 1
          ? TransactionPage(
              items: List.generate(12, _transaction),
              pagination: const Pagination(
                page: 1,
                limit: 20,
                total: 13,
                totalPages: 2,
              ),
            )
          : TransactionPage(
              items: [_transaction(99, merchant: 'Second-page merchant')],
              pagination: const Pagination(
                page: 2,
                limit: 20,
                total: 13,
                totalPages: 2,
              ),
            );

      await tester.pumpWidget(harness.screen(const TransactionListScreen()));
      await tester.pumpAndSettle();
      final ledger = find.byType(CustomScrollView);

      await tester.fling(ledger, const Offset(0, -2000), 3000);
      await tester.pumpAndSettle();
      expect(
        harness.repository.transactionRequests.any(
          (request) => request.page == 2,
        ),
        isTrue,
      );
      expect(find.text('Second-page merchant'), findsOneWidget);

      final pageOneReads = harness.repository.transactionRequests
          .where((request) => request.page == 1)
          .length;
      await tester.fling(ledger, const Offset(0, 2500), 3000);
      await tester.pumpAndSettle();
      await tester.drag(ledger, const Offset(0, 450));
      await tester.pump();
      await tester.pumpAndSettle();

      expect(
        harness.repository.transactionRequests
            .where((request) => request.page == 1)
            .length,
        pageOneReads + 1,
      );
      expect(find.text('Second-page merchant'), findsNothing);
    },
  );

  for (final change in [
    'insert',
    'void',
    'replace',
    'change again',
    'change between batches',
    'resume',
    'filter',
  ]) {
    testWidgets(
      'scrolling into page three during $change keeps the visible payment',
      (tester) async {
        final harness = await MobileTestHarness.create();
        final rows = List.generate(67, _transaction);
        final next = Completer<void>();
        final repair = Completer<void>();
        var requests = 0;
        harness.repository.transactionsHandler = (request) async {
          if (request.type == 'income') {
            return harness.repository.transactionPage;
          }
          if (request.type == null) return harness.repository.transactionPage;
          requests++;
          if (requests == 3) await next.future;
          if (requests == 4) await repair.future;
          final limit = request.limit;
          if (change == 'change between batches' && requests == 5) {
            rows.removeAt(4);
          }
          return TransactionPage(
            items: rows.skip((request.page - 1) * limit).take(limit).toList(),
            pagination: Pagination(
              page: request.page,
              limit: limit,
              total: rows.length,
              totalPages: (rows.length / limit).ceil(),
            ),
            totals: [
              TransactionCurrencyTotal(
                currency: 'CNY',
                expenseMinor: rows.fold<int>(
                  0,
                  (sum, row) => sum + row.amountMinor,
                ),
              ),
            ],
          );
        };
        await tester.pumpWidget(harness.screen(const TransactionListScreen()));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Expense'));
        await tester.pumpAndSettle();
        final ledger = find.byType(CustomScrollView);
        Future<void> bottom() async {
          final scroll = tester
              .widget<CustomScrollView>(ledger)
              .controller!
              .position;
          await tester.drag(ledger, Offset(0, -scroll.extentAfter - 30));
          await tester.pump();
          await tester.pump(const Duration(milliseconds: 300));
        }

        await bottom();
        await tester.pumpAndSettle();
        await bottom();
        expect(requests, 3);
        final anchor = find.text('Paged merchant 38');
        final y = tester.getTopLeft(anchor).dy;
        expect(y, inInclusiveRange(150, 600));

        final originalIds = rows.map((item) => item.id).toList();
        if (change != 'void') rows.insert(0, _transaction(90));
        if (change == 'void' || change == 'replace') rows.removeAt(2);
        if (change == 'resume') {
          final container = ProviderScope.containerOf(tester.element(ledger));
          for (var i = 0; i < 10; i++) {
            container.read(foregroundRefreshProvider.notifier).bump();
          }
        }
        next.complete();
        await tester.pump();
        await tester.pump();
        expect(tester.getTopLeft(anchor).dy, y);
        if (change == 'change again') rows.removeAt(3);
        if (change == 'filter') {
          await tester.tap(find.text('Income'));
          await tester.pump();
        }
        repair.complete();
        for (var frame = 0; frame < 3; frame++) {
          await tester.pump();
          if (change != 'filter') expect(tester.getTopLeft(anchor).dy, y);
        }
        await tester.pumpAndSettle();
        if (change == 'filter') {
          expect(find.text('Mountain Cafe'), findsOneWidget);
          expect(anchor, findsNothing);
          return;
        }
        expect(tester.getTopLeft(anchor).dy, y);
        expect(find.text('Paged merchant 55'), findsOneWidget);
        await bottom();
        await tester.pumpAndSettle();
        expect(requests, switch (change) {
          'change again' || 'change between batches' => 6,
          _ => 5,
        });
        Iterable<String> displayedIds() => tester
            .widgetList<TransactionRow>(find.byType(TransactionRow))
            .map((row) => row.item.id);
        expect(displayedIds(), originalIds);
        final controller = tester.widget<CustomScrollView>(ledger).controller!;
        controller.jumpTo(1);
        await tester.pumpAndSettle();
        expect(find.text('${rows.length} items'), findsOneWidget);
        final sum = rows.fold<int>(0, (sum, row) => sum + row.amountMinor);
        expect(find.text('¥${(sum / 100).toStringAsFixed(2)}'), findsOneWidget);
        expect(displayedIds(), originalIds);

        controller.jumpTo(0);
        await tester.pumpAndSettle();
        expect(displayedIds(), rows.take(20).map((item) => item.id));
        for (var page = 2; page <= 4; page++) {
          await bottom();
          await tester.pumpAndSettle();
        }
        expect(displayedIds(), rows.map((item) => item.id));
        controller.jumpTo(0);
        await tester.pumpAndSettle();
        expect(
          find.text('-¥${(sum / 100).toStringAsFixed(2)}'),
          findsOneWidget,
        );
      },
    );
  }

  testWidgets('returning from details updates only the amended or voided row', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    final rows = List.generate(20, _transaction);
    harness.repository.transactionsHandler = (_) async => TransactionPage(
      items: [...rows],
      pagination: Pagination(
        page: 1,
        limit: 20,
        total: rows.length,
        totalPages: 1,
      ),
    );
    harness.repository.transactionHandler = (id) async => rows.firstWhere(
      (row) => row.id == id,
      orElse: () => throw const ApiException(
        statusCode: 404,
        code: 'TRANSACTION_NOT_FOUND',
        message: 'Voided',
      ),
    );
    final router = GoRouter(
      routes: [
        GoRoute(path: '/', builder: (_, _) => const TransactionListScreen()),
        GoRoute(
          path: '/transactions/:id',
          builder: (_, _) => const Scaffold(body: Text('Details')),
        ),
      ],
    );
    addTearDown(router.dispose);
    await tester.pumpWidget(
      ProviderScope(
        overrides: harness.overrides,
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pumpAndSettle();
    final ledger = find.byType(CustomScrollView);
    final container = ProviderScope.containerOf(tester.element(ledger));
    final controller = tester.widget<CustomScrollView>(ledger).controller!;
    controller.jumpTo(controller.position.maxScrollExtent - 150);
    await tester.pumpAndSettle();
    final y = tester.getTopLeft(find.text('Paged merchant 14')).dy;
    for (final amend in [true, false]) {
      await tester.tap(find.text(amend ? 'Paged merchant 15' : 'Amended'));
      await tester.pumpAndSettle();
      expect(find.text('Details'), findsOneWidget);
      if (amend) {
        rows[15] = _transaction(15, merchant: 'Amended');
      } else {
        rows.removeAt(15);
      }
      container.read(ledgerRefreshProvider.notifier).refresh();
      router.go('/');
      await tester.pumpAndSettle();
      expect(tester.getTopLeft(find.text('Paged merchant 14')).dy, y);
      expect(find.text('Paged merchant 15'), findsNothing);
      expect(find.text('Amended'), amend ? findsOneWidget : findsNothing);
    }
  });

  testWidgets('a void on another device does not skip the next payment', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    var voided = false;
    harness.repository.transactionsHandler = (request) async {
      final rows = List.generate(14, _transaction);
      if (voided) rows.removeAt(0);
      return TransactionPage(
        items: rows.skip((request.page - 1) * 12).take(12).toList(),
        pagination: Pagination(
          page: request.page,
          limit: 12,
          total: rows.length,
          totalPages: 2,
        ),
      );
    };
    await tester.pumpWidget(harness.screen(const TransactionListScreen()));
    await tester.pumpAndSettle();
    voided = true;
    await tester.fling(
      find.byType(CustomScrollView),
      const Offset(0, -2000),
      3000,
    );
    await tester.pumpAndSettle();

    expect(find.text('Paged merchant 12'), findsOneWidget);
    expect(find.text('Paged merchant 13'), findsOneWidget);
    tester
        .widget<CustomScrollView>(find.byType(CustomScrollView))
        .controller!
        .jumpTo(0);
    await tester.pumpAndSettle();
    expect(find.text('Paged merchant 0', skipOffstage: false), findsNothing);
  });

  testWidgets('a payment pushed onto the next page is counted once', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    // A payment posted elsewhere moved the last row of page one to page two.
    harness.repository.transactionsHandler = (request) async => TransactionPage(
      items: request.page == 1
          ? List.generate(12, _transaction)
          : [_transaction(11), _transaction(12)],
      pagination: Pagination(
        page: request.page,
        limit: 12,
        total: 14,
        totalPages: 2,
      ),
    );
    await tester.pumpWidget(harness.screen(const TransactionListScreen()));
    await tester.pumpAndSettle();
    final ledger = find.byType(CustomScrollView);

    await tester.fling(ledger, const Offset(0, -2000), 3000);
    await tester.pumpAndSettle();
    expect(find.text('Paged merchant 11'), findsOneWidget);
    expect(find.text('Paged merchant 12'), findsOneWidget);

    // Thirteen payments of 10.00 to 10.12.
    await tester.drag(ledger, const Offset(0, 700));
    await tester.pumpAndSettle();
    expect(find.text('-¥130.78', skipOffstage: false), findsOneWidget);
  });

  testWidgets('refreshing keeps the ledger visible and ignores stale pages', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create();
    final pending = <String?, Completer<TransactionPage>>{};
    harness.repository.transactionsHandler = (request) {
      if (request.type == null && pending.isEmpty) {
        return Future.value(harness.repository.transactionPage);
      }
      return (pending[request.type] = Completer<TransactionPage>()).future;
    };
    await tester.pumpWidget(harness.screen(const TransactionListScreen()));
    await tester.pumpAndSettle();
    expect(find.text('Mountain Cafe'), findsOneWidget);

    await tester.tap(find.text('Expense'));
    await tester.pump();
    expect(find.text('Mountain Cafe'), findsOneWidget);
    expect(find.byType(LinearProgressIndicator), findsWidgets);

    await tester.tap(find.text('Income'));
    await tester.pump();
    pending['income']!.complete(
      TransactionPage(
        items: [_transaction(1, merchant: 'Latest income')],
        pagination: const Pagination(
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
        ),
      ),
    );
    await tester.pumpAndSettle();
    pending['expense']!.complete(
      TransactionPage(
        items: [_transaction(2, merchant: 'Stale expense')],
        pagination: const Pagination(
          page: 1,
          limit: 20,
          total: 1,
          totalPages: 1,
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.text('Latest income'), findsOneWidget);
    expect(find.text('Stale expense'), findsNothing);
    expect(find.byType(LinearProgressIndicator), findsNothing);
  });

  testWidgets('transaction list exposes empty and retryable error states', (
    tester,
  ) async {
    final emptyHarness = await MobileTestHarness.create();
    emptyHarness.repository.transactionPage = const TransactionPage(
      items: [],
      pagination: Pagination(page: 1, limit: 20, total: 0, totalPages: 0),
    );
    await tester.pumpWidget(emptyHarness.screen(const TransactionListScreen()));
    await tester.pumpAndSettle();
    expect(find.text('No matching transactions'), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();

    final errorHarness = await MobileTestHarness.create();
    var calls = 0;
    errorHarness.repository.transactionsHandler = (_) async {
      calls++;
      if (calls == 1) {
        throw const ApiException(
          statusCode: 503,
          code: 'UNAVAILABLE',
          message: 'Transactions temporarily unavailable',
        );
      }
      return errorHarness.repository.transactionPage;
    };
    await tester.pumpWidget(errorHarness.screen(const TransactionListScreen()));
    await tester.pumpAndSettle();
    expect(find.text('Transactions temporarily unavailable'), findsOneWidget);

    await tester.tap(find.text('Retry'));
    await tester.pumpAndSettle();
    expect(find.text(testTransaction.merchantName!), findsOneWidget);
    expect(calls, 2);
  });

  testWidgets('the ledger, its filters and empty state read in Chinese', (
    tester,
  ) async {
    await initializeDateFormatting();
    applyLanguage(AppLanguage.zh);
    addTearDown(() => applyLanguage(AppLanguage.en));
    await tester.binding.setSurfaceSize(const Size(390, 844));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final harness = await MobileTestHarness.create();
    await tester.pumpWidget(harness.screen(const TransactionListScreen()));
    await tester.pumpAndSettle();

    expect(find.text('明细'), findsOneWidget);
    expect(find.text('本月支出'), findsOneWidget);
    expect(find.text('本月收入'), findsOneWidget);
    expect(find.text('全部'), findsOneWidget);
    expect(find.text('支出'), findsOneWidget);
    expect(find.text('收入'), findsOneWidget);
    expect(find.byTooltip('搜索'), findsOneWidget);

    await tester.tap(find.byTooltip('更多筛选'));
    await tester.pumpAndSettle();
    expect(find.text('筛选交易'), findsOneWidget);
    expect(find.text('交易类型'), findsOneWidget);
    expect(find.text('分类'), findsOneWidget);
    expect(find.text('来源'), findsOneWidget);

    await tester.tap(find.widgetWithText(ChoiceChip, '退款'));
    await tester.pumpAndSettle();

    await tester.ensureVisible(find.text('选择日期范围'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('选择日期范围'));
    await tester.pumpAndSettle();
    // The date picker itself is Material's, in whatever locale it was given.
    final material = MaterialLocalizations.of(
      tester.element(find.byType(DateRangePickerDialog)),
    );
    final now = storyNow();
    await tester.tap(find.byTooltip(material.inputDateModeButtonLabel));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.widgetWithText(TextField, material.dateRangeStartLabel),
      material.formatCompactDate(DateTime(now.year, now.month, 10)),
    );
    await tester.enterText(
      find.widgetWithText(TextField, material.dateRangeEndLabel),
      material.formatCompactDate(DateTime(now.year, now.month, 12)),
    );
    tester.testTextInput.hide();
    await tester.pump();
    await tester.tap(find.text(material.okButtonLabel));
    await tester.pumpAndSettle();
    final month = now.month.toString().padLeft(2, '0');
    expect(
      find.text('${now.year}-$month-10 至 ${now.year}-$month-12'),
      findsOneWidget,
    );

    await tester.tap(find.text('应用'));
    await tester.pumpAndSettle();
    expect(harness.repository.transactionRequests.last.type, 'refund');
    expect(find.widgetWithText(InputChip, '退款'), findsOneWidget);
    expect(
      find.widgetWithText(InputChip, '${now.month}月10日 – ${now.month}月12日'),
      findsOneWidget,
    );

    harness.repository.transactionPage = const TransactionPage(
      items: [],
      pagination: Pagination(page: 1, limit: 20, total: 0, totalPages: 0),
    );
    await tester.tap(find.text('全部清除'));
    await tester.pumpAndSettle();
    expect(find.byType(InputChip), findsNothing);
    expect(find.text('没有符合条件的交易'), findsOneWidget);
    expect(find.text('换个关键词或筛选条件试试'), findsOneWidget);
  });

  testWidgets('the tab bar and add sheet around the ledger read in Chinese', (
    tester,
  ) async {
    await initializeDateFormatting();
    applyLanguage(AppLanguage.zh);
    addTearDown(() => applyLanguage(AppLanguage.en));
    final harness = await MobileTestHarness.create();
    final router = GoRouter(
      initialLocation: '/transactions',
      routes: [
        StatefulShellRoute.indexedStack(
          builder: (_, _, shell) => AppShell(navigationShell: shell),
          branches: [
            for (final path in ['/', '/transactions', '/statistics', '/me'])
              StatefulShellBranch(
                routes: [
                  GoRoute(
                    path: path,
                    builder: (_, _) => path == '/transactions'
                        ? const TransactionListScreen()
                        : Text('PAGE $path'),
                  ),
                ],
              ),
          ],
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

    for (final tab in ['首页', '统计', '我的']) {
      expect(find.text(tab), findsOneWidget, reason: tab);
    }
    // The Activity tab and the ledger's own title.
    expect(find.text('明细'), findsNWidgets(2));

    await tester.tap(find.byTooltip('记一笔'));
    await tester.pumpAndSettle();
    expect(find.text('记一笔——今天要记点什么？'), findsOneWidget);
    expect(find.text('手动记账'), findsOneWidget);
    expect(find.text('一次最多识别 10 张支付截图'), findsOneWidget);
    expect(find.text('待核对'), findsOneWidget);
  });

  testWidgets(
    'filtered summary uses server totals across pages and never shows a partial page sum',
    (tester) async {
      final harness = await MobileTestHarness.create();
      harness.repository.transactionsHandler = (request) async =>
          TransactionPage(
            items: List.generate(20, _transaction),
            pagination: const Pagination(
              page: 1,
              limit: 20,
              total: 47,
              totalPages: 3,
            ),
            totals: request.type == 'expense'
                ? const [
                    TransactionCurrencyTotal(
                      currency: 'CNY',
                      expenseMinor: 123450,
                    ),
                  ]
                : null,
          );
      await tester.pumpWidget(harness.screen(const TransactionListScreen()));
      await tester.pumpAndSettle();

      await tester.tap(find.text('Expense'));
      await tester.pumpAndSettle();
      expect(find.text('47 items'), findsOneWidget);
      expect(find.text('¥1,234.50'), findsOneWidget);

      // Without server totals on a partial page, show count only (no smaller sum).
      await tester.tap(find.text('Income'));
      await tester.pumpAndSettle();
      expect(find.text('47 items'), findsOneWidget);
      expect(find.text('¥1,234.50'), findsNothing);
      expect(find.text('Shown in'), findsNothing);
    },
  );

  testWidgets(
    'a timestamp move across pages does not skip the shifted boundary payment',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => tester.binding.setSurfaceSize(null));
      final harness = await MobileTestHarness.create();
      final base = DateTime.utc(2026, 7, 18, 12);
      final rows = [
        for (var i = 0; i < 40; i++)
          TransactionItem(
            id: 'tx-${i + 1}',
            type: 'expense',
            amountMinor: 1000 + i * 100,
            amount: '${10 + i}.00',
            currency: 'CNY',
            merchantName: 'Merchant ${i + 1}',
            transactionTime: base.subtract(Duration(hours: i)).toIso8601String(),
            source: 'manual',
            currentRevisionId: 'rev-${i + 1}',
            revisionNumber: 1,
          ),
      ];
      final sum = rows.fold<int>(0, (s, r) => s + r.amountMinor);
      harness.repository.transactionsHandler = (req) async {
        final start = (req.page - 1) * req.limit;
        return TransactionPage(
          items: rows.skip(start).take(req.limit).toList(),
          pagination: Pagination(
            page: req.page,
            limit: req.limit,
            total: rows.length,
            totalPages: 2,
          ),
          totals: [TransactionCurrencyTotal(currency: 'CNY', expenseMinor: sum)],
        );
      };

      await tester.pumpWidget(harness.screen(const TransactionListScreen()));
      await tester.pumpAndSettle();

      // Move tx-1 to the end without changing total count or currency totals.
      final moved = rows.removeAt(0);
      rows.add(
        TransactionItem(
          id: moved.id,
          type: moved.type,
          amountMinor: moved.amountMinor,
          amount: moved.amount,
          currency: moved.currency,
          merchantName: moved.merchantName,
          transactionTime: DateTime.utc(2026, 6, 1).toIso8601String(),
          source: moved.source,
          currentRevisionId: 'rev-1-2',
          revisionNumber: 2,
        ),
      );

      final scrollable = find.byType(Scrollable).first;
      for (var i = 0; i < 6; i++) {
        await tester.drag(scrollable, const Offset(0, -600));
        await tester.pumpAndSettle();
      }
      expect(
        harness.repository.transactionRequests.any((r) => r.page == 2),
        isTrue,
      );

      // Scan loaded rows without triggering pull-to-refresh: tx-21 must not be skipped.
      final fetches = harness.repository.transactionRequests.length;
      final seen = <String>{};
      final controller = tester
          .widget<CustomScrollView>(find.byType(CustomScrollView))
          .controller!;
      for (
        var offset = controller.position.maxScrollExtent;
        offset >= 0;
        offset -= 350
      ) {
        controller.jumpTo(offset.clamp(0, controller.position.maxScrollExtent));
        await tester.pump();
        for (final row in tester.widgetList<TransactionRow>(
          find.byType(TransactionRow),
        )) {
          seen.add(row.item.id);
        }
      }
      expect(harness.repository.transactionRequests.length, fetches);
      expect(seen, contains('tx-21'));
    },
  );
}
