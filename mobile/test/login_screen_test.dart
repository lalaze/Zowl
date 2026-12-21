import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:zowl_mobile/core/api.dart';
import 'package:zowl_mobile/core/models.dart';
import 'package:zowl_mobile/features/auth/login_screen.dart';

import 'support/fixtures.dart';
import 'support/test_harness.dart';

Finder _field(String label) => find.widgetWithText(TextFormField, label);

const _session = TokenSession(
  tokenType: 'Bearer',
  accessToken: 'token',
  expiresAt: '2026-08-01T00:00:00.000Z',
  user: testUser,
);

void main() {
  testWidgets(
    'login validates email and password before contacting the server',
    (tester) async {
      final harness = await MobileTestHarness.create(token: null);
      await tester.pumpWidget(harness.screen(const LoginScreen()));
      await tester.enterText(_field('Email'), 'invalid');
      await tester.enterText(_field('Password'), '');

      await tester.ensureVisible(find.text('Open Zowl'));
      await tester.tap(find.text('Open Zowl'));
      await tester.pump();

      expect(find.text('Enter a valid email address'), findsOneWidget);
      expect(find.text('Enter your password'), findsOneWidget);
      expect(harness.repository.loginCalls, 0);
    },
  );

  testWidgets('login exposes password visibility and the submitting state', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create(token: null);
    final completer = Completer<TokenSession>();
    harness.repository.loginHandler = (_, _) => completer.future;
    await tester.pumpWidget(harness.screen(const LoginScreen()));

    expect(find.byTooltip('Show password'), findsOneWidget);
    await tester.ensureVisible(find.byTooltip('Show password'));
    await tester.tap(find.byTooltip('Show password'));
    await tester.pump();
    expect(find.byTooltip('Hide password'), findsOneWidget);

    await tester.ensureVisible(find.text('Open Zowl'));
    await tester.tap(find.text('Open Zowl'));
    await tester.pump();
    expect(find.text('Signing in…'), findsOneWidget);
    await tester.tap(find.text('Signing in…'));
    await tester.pump();
    expect(harness.repository.loginCalls, 1);

    completer.complete(_session);
    await tester.pumpAndSettle();
    expect(harness.repository.loginCalls, 1);
    expect(find.text('Open Zowl'), findsOneWidget);
  });

  Future<void> submit(WidgetTester tester) async {
    await tester.ensureVisible(find.text('Open Zowl'));
    await tester.tap(find.text('Open Zowl'));
    await tester.pumpAndSettle();
  }

  void expectFieldErrors(WidgetTester tester, bool expected) {
    final fields = tester.widgetList<InputDecorator>(
      find.byType(InputDecorator),
    );
    expect(fields, hasLength(2));
    for (final field in fields) {
      expect(
        field.decoration.error != null || field.decoration.errorText != null,
        expected,
      );
    }
  }

  const credentials = ApiException(
    statusCode: 401,
    code: 'INVALID_CREDENTIALS',
    message: 'Unauthorized',
  );
  const network = ApiException(
    statusCode: 0,
    code: 'NETWORK_ERROR',
    message: 'Offline',
  );

  testWidgets(
    'a retry distinguishes rejected credentials from a network failure',
    (tester) async {
      final harness = await MobileTestHarness.create(token: null);
      harness.repository.loginHandler = (_, _) async => throw network;
      await tester.pumpWidget(harness.screen(const LoginScreen()));
      await submit(tester);
      expect(find.text("Can't reach the server"), findsOneWidget);
      expect(
        find.text(
          "Your password wasn't checked. Check your connection and try again",
        ),
        findsOneWidget,
      );
      expect(find.byIcon(Icons.wifi_off_rounded), findsOneWidget);
      expectFieldErrors(tester, false);

      harness.repository.loginHandler = (_, _) async => throw credentials;
      for (final field in ['Email', 'Password']) {
        await submit(tester);
        expect(find.text("Can't reach the server"), findsNothing);
        expect(find.text('Incorrect email or password'), findsOneWidget);
        expect(
          find.text('Reached the server. Check your email and password'),
          findsOneWidget,
        );
        expectFieldErrors(tester, true);
        await tester.enterText(
          _field(field),
          field == 'Email' ? 'new@example.com' : 'new-password',
        );
        await tester.pumpAndSettle();
        expectFieldErrors(tester, false);
      }
    },
  );

  testWidgets('an identical failure reappears after retrying', (tester) async {
    final harness = await MobileTestHarness.create(token: null);
    harness.repository.loginHandler = (_, _) async => throw network;
    await tester.pumpWidget(harness.screen(const LoginScreen()));
    await submit(tester);
    final title = find.text("Can't reach the server");
    expect(title, findsOneWidget);

    final retry = Completer<TokenSession>();
    harness.repository.loginHandler = (_, _) => retry.future;
    await tester.ensureVisible(find.text('Open Zowl'));
    await tester.tap(find.text('Open Zowl'));
    await tester.pump();
    expect(title, findsNothing);
    retry.completeError(network);
    await tester.pumpAndSettle();
    expect(title, findsOneWidget);
  });

  testWidgets(
    'a field emptied while signing in shows its own validation message',
    (tester) async {
      final harness = await MobileTestHarness.create(token: null);
      final pending = Completer<TokenSession>();
      harness.repository.loginHandler = (_, _) => pending.future;
      await tester.pumpWidget(harness.screen(const LoginScreen()));
      await tester.ensureVisible(find.text('Open Zowl'));
      await tester.tap(find.text('Open Zowl'));
      await tester.pump();

      await tester.enterText(_field('Password'), '');
      pending.completeError(credentials);
      await tester.pumpAndSettle();
      expect(find.text('Incorrect email or password'), findsOneWidget);

      await submit(tester);
      expect(tester.takeException(), isNull);
      expect(find.text('Enter your password'), findsOneWidget);
      expect(harness.repository.loginCalls, 1);
    },
  );

  testWidgets('the keyboard cannot submit again while signing in', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create(token: null);
    final pending = Completer<TokenSession>();
    harness.repository.loginHandler = (_, _) => pending.future;
    await tester.pumpWidget(harness.screen(const LoginScreen()));
    await tester.ensureVisible(find.text('Open Zowl'));
    await tester.tap(find.text('Open Zowl'));
    await tester.pump();

    await tester.enterText(_field('Password'), '');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pump();
    pending.completeError(credentials);
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(harness.repository.loginCalls, 1);
    expect(find.text('Incorrect email or password'), findsOneWidget);
  });

  testWidgets('other API failures preserve the server message', (tester) async {
    final harness = await MobileTestHarness.create(token: null);
    harness.repository.loginHandler = (_, _) async => throw const ApiException(
      statusCode: 429,
      code: 'RATE_LIMITED',
      message: 'Too many attempts',
    );
    await tester.pumpWidget(harness.screen(const LoginScreen()));
    await submit(tester);
    expect(find.text('Sign-in failed'), findsOneWidget);
    expect(find.text('Too many attempts'), findsOneWidget);
    expectFieldErrors(tester, false);
  });

  testWidgets('unexpected failures keep the form and show a generic message', (
    tester,
  ) async {
    final harness = await MobileTestHarness.create(token: null);
    harness.repository.loginHandler = (_, _) async =>
        throw StateError('unexpected');
    await tester.pumpWidget(harness.screen(const LoginScreen()));
    await submit(tester);
    expect(find.text('Sign-in failed'), findsOneWidget);
    expect(find.text('Try again later'), findsOneWidget);
    expectFieldErrors(tester, false);
  });
}
