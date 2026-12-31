import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:zowl_mobile/core/models.dart';
import 'package:zowl_mobile/main.dart';

import 'support/fixtures.dart';
import 'support/test_harness.dart';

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
}
