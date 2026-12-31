import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:zowl_mobile/core/models.dart';
import 'package:zowl_mobile/main.dart';

import 'support/fixtures.dart';
import 'support/test_harness.dart';

Future<void> _tap(WidgetTester tester, String label) async {
  await tester.ensureVisible(find.text(label));
  await tester.pumpAndSettle();
  await tester.tap(find.text(label));
  await tester.pumpAndSettle();
}

Future<MobileTestHarness> _activity(WidgetTester tester) async {
  await tester.binding.setSurfaceSize(const Size(390, 844));
  addTearDown(() => tester.binding.setSurfaceSize(null));
  final harness = await MobileTestHarness.create();
  final rows = List.generate(
    20,
    (i) => TransactionItem.fromJson({
      ...testTransactionJson,
      'id': 'row-$i',
      'merchantName': 'Shop $i',
      'transactionTime': DateTime.utc(2026, 7, 18, 4, 50 - i).toIso8601String(),
    }),
  );
  harness.repository.transactionPage = TransactionPage(
    items: rows,
    pagination: const Pagination(page: 1, limit: 20, total: 20, totalPages: 1),
  );
  harness.repository.transactionValue = rows[14];
  await tester.pumpWidget(
    ProviderScope(
      overrides: harness.overrides,
      retry: (_, _) => null,
      child: const ZowlApp(),
    ),
  );
  await tester.pumpAndSettle();
  await tester.tap(find.text('Activity').last);
  await tester.pumpAndSettle();
  return harness;
}

Future<void> _scroll(WidgetTester tester) async {
  await tester.scrollUntilVisible(
    find.text('Shop 16'),
    240,
    scrollable: find.byType(Scrollable).first,
  );
  await tester.pumpAndSettle();
}

Future<void> _returnAfterChange(
  WidgetTester tester,
  MobileTestHarness harness,
  Map<String, dynamic> changes,
) async {
  await _scroll(tester);
  await tester.tap(find.text('Shop 14'));
  await tester.pumpAndSettle();
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
  harness.repository.transactionValue = TransactionItem.fromJson({
    ...testTransactionJson,
    'id': 'row-14',
    'merchantName': 'Shop 14',
    'transactionTime': '2026-07-18T04:36:00.000Z',
    ...changes,
  });
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
  tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
  await tester.pumpAndSettle();
  await tester.pageBack();
  await tester.pumpAndSettle();
}

void main() {
  for (final filter in ['type', 'category', 'search']) {
    testWidgets('a changed payment leaves the active $filter filter', (
      tester,
    ) async {
      final harness = await _activity(tester);
      switch (filter) {
        case 'type':
          await _tap(tester, 'Expense');
        case 'category':
          await tester.tap(find.byTooltip('More filters'));
          await tester.pumpAndSettle();
          await _tap(tester, 'Food');
          await _tap(tester, 'Apply');
        case 'search':
          await tester.tap(find.byTooltip('Search'));
          await tester.pumpAndSettle();
          await tester.enterText(find.byType(SearchBar), 'shop');
          await tester.testTextInput.receiveAction(TextInputAction.search);
          await tester.pumpAndSettle();
      }
      await _returnAfterChange(tester, harness, {
        if (filter == 'type') 'type': 'income',
        if (filter == 'category') 'categoryId': null,
        if (filter == 'search') 'merchantName': 'Cafe',
      });
      expect(find.text('Shop 13'), findsOneWidget);
      expect(find.text('Shop 14'), findsNothing);
      expect(find.text('Cafe'), findsNothing);
    });
  }

  testWidgets(
    'a changed time moves the open payment between its new neighbors',
    (tester) async {
      final harness = await _activity(tester);
      await _returnAfterChange(tester, harness, {
        'transactionTime': '2026-07-18T04:37:30.000Z',
      });
      final y = tester.getTopLeft(find.text('Shop 14')).dy;
      expect(y, greaterThan(tester.getTopLeft(find.text('Shop 12')).dy));
      expect(y, lessThan(tester.getTopLeft(find.text('Shop 13')).dy));
    },
  );

  for (final edit in [false, true]) {
    testWidgets(
      'saving ${edit ? "an amendment" : "a new entry"} returns through one detail to the scrolled ledger',
      (tester) async {
        final harness = await _activity(tester);
        await _scroll(tester);
        final y = tester.getTopLeft(find.text('Shop 13')).dy;
        if (edit) {
          await tester.tap(find.text('Shop 14'));
          await tester.pumpAndSettle();
          await _tap(tester, 'Amend transaction');
        } else {
          await tester.tap(find.byTooltip('Add to ledger'));
          await tester.pumpAndSettle();
          await _tap(tester, 'Enter manually');
        }
        await tester.enterText(find.byType(TextFormField).first, '45.67');
        harness.repository.transactionValue = TransactionItem.fromJson({
          ...testTransactionJson,
          'id': edit ? 'row-14' : 'tx-created',
          'merchantName': 'Saved shop',
          'amountMinor': 4567,
          'amount': '45.67',
          'transactionTime': '2026-07-18T04:36:00.000Z',
        });
        await _tap(tester, edit ? 'Save amendment' : 'Confirm and post');
        expect(find.text('Transaction details'), findsOneWidget);
        expect(find.text('Saved shop'), findsOneWidget);
        expect(find.byType(BackButton), findsOneWidget);
        if (edit) {
          await tester.binding.handlePopRoute();
        } else {
          await tester.pageBack();
        }
        await tester.pumpAndSettle();
        expect(tester.getTopLeft(find.text('Shop 13')).dy, y);
        if (edit) expect(find.text('Saved shop'), findsOneWidget);
      },
    );
  }
}
