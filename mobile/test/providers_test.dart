import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show ProviderListenable;
import 'package:flutter_test/flutter_test.dart';
import 'package:zowl_mobile/core/api.dart';
import 'package:zowl_mobile/core/models.dart';
import 'package:zowl_mobile/core/providers.dart';
import 'package:zowl_mobile/core/theme.dart';

import 'support/fixtures.dart';
import 'support/test_harness.dart';

ApiException _apiError(int statusCode, String message) =>
    ApiException(statusCode: statusCode, code: 'TEST_ERROR', message: message);

ProviderContainer _container(MobileTestHarness harness) =>
    ProviderContainer(overrides: harness.overrides, retry: (_, _) => null);

void main() {
  test('authentication stays signed out when no device token exists', () async {
    final harness = await MobileTestHarness.create(token: null);
    final container = _container(harness);
    addTearDown(container.dispose);

    final user = await container.read(authControllerProvider.future);

    expect(user, isNull);
    expect(harness.repository.sessionCalls, 0);
  });

  test(
    'authentication restores valid sessions and treats a 401 as signed out',
    () async {
      final validHarness = await MobileTestHarness.create();
      validHarness.capture.enableForTest();
      final validContainer = _container(validHarness);
      addTearDown(validContainer.dispose);
      expect(
        await validContainer.read(authControllerProvider.future),
        testUser,
      );
      expect(validHarness.capture.configuredUserId, testUser.id);

      final expiredHarness = await MobileTestHarness.create();
      expiredHarness.repository.sessionHandler = () async =>
          throw _apiError(401, 'Sign in first');
      final expiredContainer = _container(expiredHarness);
      addTearDown(expiredContainer.dispose);

      expect(
        await expiredContainer.read(authControllerProvider.future),
        isNull,
      );
    },
  );

  test(
    'non-authentication session failures remain visible to the app',
    () async {
      final harness = await MobileTestHarness.create();
      harness.repository.sessionHandler = () async =>
          throw _apiError(503, 'Service temporarily unavailable');
      final container = _container(harness);
      addTearDown(container.dispose);

      await expectLater(
        container.read(authControllerProvider.future),
        throwsA(
          isA<ApiException>().having(
            (error) => error.message,
            'message',
            'Service temporarily unavailable',
          ),
        ),
      );
    },
  );

  test(
    'login, profile replacement, and logout update observable auth state',
    () async {
      final harness = await MobileTestHarness.create(token: null);
      harness.capture.enableForTest();
      final container = _container(harness);
      addTearDown(container.dispose);
      await container.read(authControllerProvider.future);
      final controller = container.read(authControllerProvider.notifier);

      await controller.login('test@zowl.local', 'secret');
      expect(container.read(authControllerProvider).value, testUser);
      expect(harness.repository.loginCalls, 1);
      expect(harness.capture.configuredUserId, testUser.id);

      controller.replaceUser(testUser.copyWith(displayName: 'New nickname'));
      expect(
        container.read(authControllerProvider).value?.displayName,
        'New nickname',
      );

      await controller.logout();
      expect(container.read(authControllerProvider).value, isNull);
      expect(harness.repository.logoutCalls, 1);
    },
  );

  test(
    'failed login returns to signed out and rethrows the public API error',
    () async {
      final harness = await MobileTestHarness.create(token: null);
      harness.repository.loginHandler = (_, _) async =>
          throw _apiError(401, 'Incorrect email or password');
      final container = _container(harness);
      addTearDown(container.dispose);
      await container.read(authControllerProvider.future);

      await expectLater(
        container
            .read(authControllerProvider.notifier)
            .login('test@zowl.local', 'bad'),
        throwsA(isA<ApiException>()),
      );
      expect(container.read(authControllerProvider).value, isNull);
    },
  );

  test(
    'session invalidation causes the authenticated user to be reloaded',
    () async {
      final harness = await MobileTestHarness.create();
      final container = _container(harness);
      addTearDown(container.dispose);
      await container.read(authControllerProvider.future);
      harness.repository.user = testUser.copyWith(
        displayName: 'Server nickname',
      );

      container.read(sessionInvalidationProvider.notifier).invalidateSession();
      final user = await container.read(authControllerProvider.future);

      expect(user?.displayName, 'Server nickname');
      expect(harness.repository.sessionCalls, 2);
    },
  );

  test(
    'appearance changes are observable and persisted independently',
    () async {
      final harness = await MobileTestHarness.create();
      final container = _container(harness);
      addTearDown(container.dispose);
      final controller = container.read(appearanceProvider.notifier);

      await controller.setMode(ThemeMode.dark);
      await controller.setAccent(AccentColor.forest);

      expect(container.read(appearanceProvider).mode, ThemeMode.dark);
      expect(container.read(appearanceProvider).accent, AccentColor.forest);
      expect(harness.preferences.getString('zemoney-theme'), 'dark');
      expect(harness.preferences.getString('zemoney-accent'), 'forest');
    },
  );

  test(
    'family providers forward public identifiers without reshaping them',
    () async {
      final harness = await MobileTestHarness.create();
      String? statisticsKey;
      String? transactionId;
      harness.repository.statisticsHandler = (month, currency) async {
        statisticsKey = '$month|$currency';
        return testStatistics;
      };
      harness.repository.transactionHandler = (id) async {
        transactionId = id;
        return testTransaction;
      };
      final container = _container(harness);
      addTearDown(container.dispose);

      const account = 'user-1';
      await container.read(categoriesProvider(account).future);
      await container.read(statisticsProvider((account, '2026-06|USD')).future);
      await container.read(transactionProvider((account, 'tx-public')).future);
      await container.read(recognitionProviderInfoProvider(account).future);

      expect(statisticsKey, '2026-06|USD');
      expect(transactionId, 'tx-public');
    },
  );

  // What a screen reads for whoever is signed in.
  final ledgerData =
      <String, ProviderListenable<AsyncValue<Object?>> Function(String?)>{
        'categories': categoriesProvider.call,
        'transaction': (account) => transactionProvider((account, 'tx-1')),
        'statistics': (account) => statisticsProvider((account, '2026-07|CNY')),
        'recognition provider': recognitionProviderInfoProvider.call,
        'pending captures': notificationCapturePageProvider.call,
        'pending captures, page 2': (account) =>
            notificationCapturePagesProvider((account, 2)),
        'capture history': notificationHistoryProvider.call,
        'recognition jobs': recognitionJobsProvider.call,
        'pending count': pendingReviewCountProvider.call,
        'recent entries': recentEntryTemplatesProvider.call,
        'recurring expenses': accountExpensesProvider.call,
      };

  void answerAll(
    FakeZowlRepository repository,
    Future<Never> Function() answer,
  ) {
    repository
      ..categoriesHandler = answer
      ..transactionHandler = ((_) => answer())
      ..statisticsHandler = ((_, _) => answer())
      ..providerHandler = answer
      ..notificationCapturesHandler = answer
      ..jobsHandler = answer
      ..transactionsHandler = ((_) => answer())
      ..loadExpenses = answer;
  }

  for (final expired in [false, true]) {
    for (final offline in [false, true]) {
      test(
        'ledger data never crosses accounts '
        '(${expired ? 'expired session' : 'signed out'}, '
        'next account ${offline ? 'fails to load' : 'still loading'})',
        () async {
          final harness = await MobileTestHarness.create();
          final container = _container(harness);
          addTearDown(container.dispose);
          await container.read(authControllerProvider.future);

          // One listener per provider that follows the account, as a screen does.
          final shown = <String, AsyncValue<Object?>>{};
          final screens = [
            for (final MapEntry(key: name, value: of) in ledgerData.entries)
              Provider((ref) {
                shown[name] = ref.watch(of(ref.watch(currentAccount)));
              }),
          ];
          for (final screen in screens) {
            container.listen(screen, (_, _) {});
          }
          await pumpEventQueue();
          for (final name in ledgerData.keys) {
            expect(shown[name]!.hasValue, isTrue, reason: name);
          }

          if (expired) {
            harness.tokens.token = null;
            container
                .read(sessionInvalidationProvider.notifier)
                .invalidateSession();
          } else {
            await container.read(authControllerProvider.notifier).logout();
          }
          await pumpEventQueue();
          for (final name in ledgerData.keys) {
            expect(shown[name]!.hasValue, isFalse, reason: '$name signed out');
          }

          answerAll(
            harness.repository,
            offline
                ? () async => throw _apiError(0, 'Offline')
                : () => Completer<Never>().future,
          );
          harness.repository.user = const SessionUser(
            id: 'someone-else',
            email: 'bob@zowl.local',
            displayName: 'Bob',
            avatarPreset: 'sprout',
            timezone: 'Asia/Shanghai',
          );
          await container
              .read(authControllerProvider.notifier)
              .login('bob@zowl.local', 'password123456');
          await pumpEventQueue();
          for (final name in ledgerData.keys) {
            expect(shown[name]!.hasValue, isFalse, reason: name);
            expect(shown[name]!.hasError, offline, reason: name);
          }
        },
      );
    }
  }

  test('a profile saved after its owner left changes nobody else', () async {
    final harness = await MobileTestHarness.create();
    final container = _container(harness);
    addTearDown(container.dispose);
    final alice = (await container.read(authControllerProvider.future))!;
    final auth = container.read(authControllerProvider.notifier);

    await auth.logout();
    auth.replaceUser(alice.copyWith(displayName: 'Renamed'));
    expect(container.read(authControllerProvider).value, isNull);

    final bob = SessionUser.fromJson({...testUserJson, 'id': 'someone-else'});
    harness.repository.user = bob;
    await auth.login('bob@zowl.local', 'password123456');
    auth.replaceUser(alice.copyWith(displayName: 'Renamed'));
    expect(container.read(authControllerProvider).value, bob);
  });

  test('a failed refresh keeps the same account\'s data', () async {
    final harness = await MobileTestHarness.create();
    final container = _container(harness);
    addTearDown(container.dispose);
    final account = (await container.read(authControllerProvider.future))!.id;
    for (final of in ledgerData.values) {
      container.listen(of(account), (_, _) {});
    }
    await pumpEventQueue();

    answerAll(harness.repository, () async => throw _apiError(0, 'Offline'));
    for (final family in [
      categoriesProvider,
      transactionProvider,
      statisticsProvider,
      recognitionProviderInfoProvider,
      notificationCapturePageProvider,
      notificationCapturePagesProvider,
      notificationHistoryProvider,
      recognitionJobsProvider,
      recentEntryTemplatesProvider,
      accountExpensesProvider,
    ]) {
      container.invalidate(family);
    }
    await pumpEventQueue();
    for (final MapEntry(key: name, value: of) in ledgerData.entries) {
      expect(container.read(of(account)).hasError, isTrue, reason: name);
      expect(container.read(of(account)).hasValue, isTrue, reason: name);
    }
  });
}
