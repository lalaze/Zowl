import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:zowl_mobile/core/api.dart';
import 'package:zowl_mobile/core/config.dart';
import 'package:zowl_mobile/core/providers.dart';
import 'package:zowl_mobile/core/repository.dart';
import 'package:zowl_mobile/features/common/owl_motion.dart';
import 'package:zowl_mobile/main.dart';

import 'support/fixtures.dart';
import 'support/ledger_clock.dart';
import 'support/test_harness.dart';

class _AccountSpec {
  const _AccountSpec({
    required this.id,
    required this.email,
    required this.token,
    required this.tag,
    required this.displayName,
    required this.categoryId,
    required this.categoryName,
    required this.txId,
    required this.merchantName,
    required this.providerLabel,
    required this.captureId,
    required this.expenseRuleName,
  });

  final String id;
  final String email;
  final String token;
  final String tag;
  final String displayName;
  final String categoryId;
  final String categoryName;
  final String txId;
  final String merchantName;
  final String providerLabel;
  final String captureId;
  final String expenseRuleName;

  Map<String, dynamic> get userJson => {
    'id': id,
    'email': email,
    'displayName': displayName,
    'avatarPreset': 'sprout',
    'timezone': 'Asia/Shanghai',
  };
}

const _alice = _AccountSpec(
  id: 'acc-alice',
  email: 'alice@zowl.local',
  token: 'tok-alice',
  tag: 'ALICE_TAG',
  displayName: 'ALICE_TAG_User',
  categoryId: 'cat-ALICE_TAG',
  categoryName: 'ALICE_TAG_Food',
  txId: 'tx-ALICE_TAG',
  merchantName: 'ALICE_TAG_Cafe',
  providerLabel: 'ALICE_TAG_AI',
  captureId: 'cap-ALICE_TAG',
  expenseRuleName: 'ALICE_TAG_Rent',
);

const _bob = _AccountSpec(
  id: 'acc-bob',
  email: 'bob@zowl.local',
  token: 'tok-bob',
  tag: 'BOB_TAG',
  displayName: 'BOB_TAG_User',
  categoryId: 'cat-BOB_TAG',
  categoryName: 'BOB_TAG_Book',
  txId: 'tx-BOB_TAG',
  merchantName: 'BOB_TAG_Shop',
  providerLabel: 'BOB_TAG_AI',
  captureId: 'cap-BOB_TAG',
  expenseRuleName: 'BOB_TAG_Gym',
);

class _PendingReply {
  _PendingReply({
    required this.owner,
    required this.path,
    required this.build,
    required this.completer,
  });

  final _AccountSpec? owner;
  final String path;
  final ResponseBody Function({bool fail401}) build;
  final Completer<ResponseBody> completer;
}

class _TaggedFakeServer implements HttpClientAdapter {
  bool offline = false;
  bool slow = false;
  final Set<String> expiredTokens = {};
  final List<_PendingReply> pending = [];
  final List<String> violations = [];
  int requestCount = 0;

  _AccountSpec? _ownerOf(String? authHeader) {
    if (authHeader == 'Bearer ${_alice.token}') return _alice;
    if (authHeader == 'Bearer ${_bob.token}') return _bob;
    return null;
  }

  ResponseBody _json(int status, Map<String, dynamic> body) =>
      ResponseBody.fromString(
        jsonEncode(body),
        status,
        headers: {
          Headers.contentTypeHeader: ['application/json'],
        },
      );

  Map<String, dynamic> _txJson(_AccountSpec a, {String? id}) => {
    'id': id ?? a.txId,
    'type': 'expense',
    'amountMinor': a == _alice ? 1234 : 5678,
    'amount': a == _alice ? '12.34' : '56.78',
    'currency': 'CNY',
    'merchantName': a.merchantName,
    'description': '${a.tag}_Note',
    'categoryId': a.categoryId,
    'categoryName': a.categoryName,
    'categoryColor': '#f97316',
    'transactionTime': '2026-07-18T04:30:00.000Z',
    'source': 'manual',
    'paymentMethod': 'Alipay',
    'currentRevisionId': 'rev-${a.tag}',
    'revisionNumber': 1,
  };

  Map<String, dynamic> _statsJson(_AccountSpec a, String month) => {
    'month': month,
    'currency': 'CNY',
    'summary': {
      'grossExpenseMinor': a == _alice ? 1234 : 5678,
      'refundMinor': 0,
      'netExpenseMinor': a == _alice ? 1234 : 5678,
      'incomeMinor': 100000,
      'transferMinor': 0,
      'balanceMinor': a == _alice ? 98766 : 94322,
      'expenseCount': 1,
      'refundCount': 0,
      'incomeCount': 1,
      'transferCount': 0,
      'transactionCount': 2,
    },
    'categoryDistribution': [
      {
        'categoryId': a.categoryId,
        'name': a.categoryName,
        'color': '#f97316',
        'amountMinor': a == _alice ? 1234 : 5678,
        'transactionCount': 1,
        'sharePercent': 100.0,
      },
    ],
    'sourceDistribution': [
      {
        'source': 'manual',
        'amountMinor': a == _alice ? 1234 : 5678,
        'transactionCount': 1,
        'sharePercent': 100.0,
      },
    ],
    'dailyTrend': [
      {
        'label': '18Day',
        'date': '$month-18',
        'netExpenseMinor': a == _alice ? 1234 : 5678,
        'incomeMinor': 0,
      },
    ],
    'monthlyTrend': [
      {
        'label': '7Month',
        'month': month,
        'netExpenseMinor': a == _alice ? 1234 : 5678,
        'incomeMinor': 100000,
      },
    ],
    'recentTransactions': [_txJson(a)],
  };

  void releaseOne(Random rng) {
    if (pending.isEmpty) return;
    final item = pending.removeAt(rng.nextInt(pending.length));
    if (item.completer.isCompleted) return;
    final mode = rng.nextInt(10);
    if (mode == 0) {
      item.completer.completeError(
        DioException(
          requestOptions: RequestOptions(path: item.path),
          type: DioExceptionType.connectionError,
        ),
      );
    } else if (mode == 1) {
      item.completer.complete(item.build(fail401: true));
    } else {
      item.completer.complete(item.build());
    }
  }

  void releaseAll() {
    final copy = List<_PendingReply>.from(pending);
    pending.clear();
    for (final item in copy) {
      if (item.completer.isCompleted) continue;
      item.completer.complete(item.build());
    }
  }

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requestCount++;
    final auth = options.headers['authorization']?.toString();
    final owner = _ownerOf(auth);
    final rawBody = options.data == null
        ? ''
        : options.data is String
        ? options.data as String
        : jsonEncode(options.data);
    final wire =
        '${options.method} ${options.path} ${options.queryParameters} $rawBody';

    if (owner != null) {
      final other = owner == _alice ? _bob : _alice;
      if (wire.contains(other.tag) || wire.contains(other.id)) {
        violations.add(
          'Cross-account request by ${owner.id} leaked ${other.tag}: $wire',
        );
      }
    }

    ResponseBody buildResponse({bool fail401 = false}) {
      if (fail401) {
        return _json(401, {
          'error': {'code': 'UNAUTHORIZED', 'message': 'Session expired'},
        });
      }
      if (options.path == '/api/auth/token') {
        final map = jsonDecode(rawBody) as Map<String, dynamic>;
        final target = map['email'] == _alice.email ? _alice : _bob;
        expiredTokens.remove(target.token);
        return _json(200, {
          'data': {
            'tokenType': 'Bearer',
            'accessToken': target.token,
            'expiresAt': '2028-01-01T00:00:00.000Z',
            'user': target.userJson,
          },
        });
      }
      if (options.path == '/api/auth/logout') {
        return _json(200, {
          'data': {'ok': true},
        });
      }
      if (owner == null || expiredTokens.contains(owner.token)) {
        return _json(401, {
          'error': {'code': 'UNAUTHORIZED', 'message': 'Sign in first'},
        });
      }
      if (options.path == '/api/auth/session') {
        return _json(200, {
          'data': {'user': owner.userJson},
        });
      }
      if (options.path == '/api/categories') {
        return _json(200, {
          'data': [
            {
              'id': owner.categoryId,
              'name': owner.categoryName,
              'kind': 'expense',
              'color': '#f97316',
            },
          ],
        });
      }
      if (options.path == '/api/statistics/overview') {
        final month = options.queryParameters['month']?.toString() ?? '2026-07';
        return _json(200, {'data': _statsJson(owner, month)});
      }
      if (options.path == '/api/transactions' && options.method == 'GET') {
        return _json(200, {
          'data': {
            'items': [_txJson(owner)],
            'pagination': {'page': 1, 'limit': 20, 'total': 1, 'totalPages': 1},
          },
        });
      }
      if (options.path == '/api/transactions' && options.method == 'POST') {
        return _json(200, {
          'data': {'id': owner.txId},
        });
      }
      if (options.path.startsWith('/api/transactions/')) {
        final id = options.path.substring('/api/transactions/'.length);
        return _json(200, {'data': _txJson(owner, id: id)});
      }
      if (options.path == '/api/imports/screenshots/provider') {
        return _json(200, {
          'data': {
            'id': 'prov-${owner.tag}',
            'label': owner.providerLabel,
            'sendsImagesToThirdParty': false,
            'disclosure': 'Disclosure for ${owner.tag}',
            'retentionPolicy': 'None',
          },
        });
      }
      if (options.path == '/api/imports/screenshots') {
        return _json(200, {'data': []});
      }
      if (options.path == '/api/captures/notifications') {
        return _json(200, {
          'data': {
            'items': [
              {
                'id': owner.captureId,
                'platform': 'alipay',
                'notificationPostedAt': '2026-07-18T04:30:00.000Z',
                'amountMinor': 990,
                'currency': 'CNY',
                'transactionTime': '2026-07-18T04:30:00.000Z',
                'confidenceBasisPoints': 9500,
                'merchantName': '${owner.tag}_Cap',
                'categoryId': owner.categoryId,
                'duplicateStatus': 'unique',
                'status': options.queryParameters['status'] ?? 'reviewing',
              },
            ],
            'pagination': {'page': 1, 'limit': 20, 'total': 1, 'totalPages': 1},
            'pendingCount': 1,
          },
        });
      }
      if (options.path == '/api/recurring-expenses') {
        return _json(200, {
          'data': {
            'rules': [
              {
                'id': 'rule-${owner.tag}',
                'version': 1,
                'name': owner.expenseRuleName,
                'dayOfMonth': 1,
                'nextDueDate': '2026-08-01',
                'settled': [],
              },
            ],
            'pending': [],
          },
        });
      }
      if (options.path == '/api/settings/profile') {
        return _json(200, {
          'data': {'displayName': owner.displayName, 'avatarPreset': 'sprout'},
        });
      }
      return _json(404, {
        'error': {'code': 'NOT_FOUND', 'message': 'Not found: ${options.path}'},
      });
    }

    if (offline && options.path != '/api/auth/token') {
      throw DioException(
        requestOptions: options,
        type: DioExceptionType.connectionError,
      );
    }

    if (slow &&
        options.path != '/api/auth/token' &&
        options.path != '/api/auth/logout') {
      final completer = Completer<ResponseBody>();
      pending.add(
        _PendingReply(
          owner: owner,
          path: options.path,
          build: buildResponse,
          completer: completer,
        ),
      );
      return completer.future;
    }

    return buildResponse();
  }

  @override
  void close({bool force = false}) {}
}

String _collectVisibleText(WidgetTester tester) {
  final buffer = StringBuffer();
  for (final element in find.byType(RichText).evaluate()) {
    final widget = element.widget as RichText;
    buffer.writeln(widget.text.toPlainText());
  }
  for (final element in find.byType(EditableText).evaluate()) {
    final widget = element.widget as EditableText;
    buffer.writeln(widget.controller.text);
  }
  return buffer.toString();
}

void main() {
  setUp(pinLedgerClock);

  test(
    'randomized provider isolation: 500 rounds of account switches, 401 expiry, offline and late slow replies never cross accounts',
    () async {
      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      final tokens = FakeTokenStore(prefs, token: _alice.token);
      final server = _TaggedFakeServer();
      final capture = FakePaymentCaptureBridge();

      late ProviderContainer container;
      final api = ApiClient(
        ApiConfig.parse('http://100.64.0.10:3000', release: false),
        tokens,
        onUnauthorized: () async {
          await capture.pauseSession();
          container
              .read(sessionInvalidationProvider.notifier)
              .invalidateSession();
        },
      );
      api.dio.httpClientAdapter = server;
      final repo = ZowlRepository(api, tokens);

      container = ProviderContainer(
        overrides: [
          apiConfigProvider.overrideWithValue(
            ApiConfig.parse('http://100.64.0.10:3000', release: false),
          ),
          preferencesProvider.overrideWithValue(prefs),
          tokenStoreProvider.overrideWithValue(tokens),
          apiClientProvider.overrideWithValue(api),
          repositoryProvider.overrideWithValue(repo),
          paymentCaptureBridgeProvider.overrideWithValue(capture),
        ],
        retry: (_, _) => null,
      );
      addTearDown(container.dispose);

      // Watch all ledger providers keyed by currentAccount, just as screens do.
      final snapshot = Provider<String>((ref) {
        final account = ref.watch(currentAccount);
        final cats = ref.watch(categoriesProvider(account)).value;
        final stats = ref
            .watch(statisticsProvider((account, '2026-07|CNY')))
            .value;
        final rec = ref.watch(accountExpensesProvider(account)).value;
        final cap = ref.watch(notificationCapturePageProvider(account)).value;
        final recent = ref.watch(recentEntryTemplatesProvider(account)).value;
        final prov = ref.watch(recognitionProviderInfoProvider(account)).value;
        return [
          cats?.map((c) => '${c.id}:${c.name}').join(','),
          stats?.recentTransactions.map((t) => t.merchantName).join(','),
          rec?.rules.map((r) => r.name).join(','),
          cap?.items.map((i) => i.merchantName).join(','),
          recent?.map((t) => t.merchantName).join(','),
          prov?.label,
        ].join('|');
      });
      container.listen(snapshot, (_, _) {});
      await container.read(authControllerProvider.future);
      await pumpEventQueue();

      final rng = Random(20270102);
      for (var round = 0; round < 500; round++) {
        final op = rng.nextInt(8);
        final current = container.read(currentAccount);
        switch (op) {
          case 0: // Switch account
            final target = current == _alice.id ? _bob : _alice;
            server.offline = false;
            await container.read(authControllerProvider.notifier).logout();
            await container
                .read(authControllerProvider.notifier)
                .login(target.email, 'pw123456');
          case 1: // Same account logout + login
            final target = current == _bob.id ? _bob : _alice;
            server.offline = false;
            await container.read(authControllerProvider.notifier).logout();
            await container
                .read(authControllerProvider.notifier)
                .login(target.email, 'pw123456');
          case 2: // Logout
            await container.read(authControllerProvider.notifier).logout();
          case 3: // 401 expiry
            if (current != null) {
              server.expiredTokens.add(
                current == _alice.id ? _alice.token : _bob.token,
              );
              server.offline = false;
              final wasSlow = server.slow;
              server.slow = false;
              refreshLedgerIn(container);
              await pumpEventQueue();
              server.slow = wasSlow;
            }
          case 4: // Toggle slow + release stale reply
            if (server.pending.isNotEmpty && rng.nextBool()) {
              server.releaseOne(rng);
            } else {
              server.slow = !server.slow;
              if (!server.slow) server.releaseAll();
            }
          case 5: // Toggle offline + refresh
            server.offline = !server.offline;
            refreshLedgerIn(container);
          case 6: // Profile replaceUser (same ID, new instance)
            final user = container.read(authControllerProvider).value;
            if (user != null) {
              container
                  .read(authControllerProvider.notifier)
                  .replaceUser(
                    user.copyWith(displayName: '${user.id}_r$round'),
                  );
            }
          case 7: // Login if signed out
            if (current == null) {
              final target = rng.nextBool() ? _alice : _bob;
              server.offline = false;
              await container
                  .read(authControllerProvider.notifier)
                  .login(target.email, 'pw123456');
            }
        }
        await pumpEventQueue();

        expect(server.violations, isEmpty, reason: 'round $round');
        final active = container.read(currentAccount);
        final view = container.read(snapshot);
        if (active == _alice.id) {
          expect(
            view.contains(_bob.tag),
            isFalse,
            reason: 'round $round: $view',
          );
        } else if (active == _bob.id) {
          expect(
            view.contains(_alice.tag),
            isFalse,
            reason: 'round $round: $view',
          );
        } else {
          expect(
            view.contains(_alice.tag) || view.contains(_bob.tag),
            isFalse,
            reason: 'round $round signed out: $view',
          );
        }
        if (server.pending.length > 20) server.releaseAll();
      }
      server.slow = false;
      server.offline = false;
      server.releaseAll();
      await pumpEventQueue();
      expect(server.violations, isEmpty);
    },
  );

  testWidgets(
    'randomized full-app UI isolation: 150 rounds across login, logout, 401 expiry, slow replies, offline, tabs, entry and detail never leak another account',
    (tester) async {
      await tester.binding.setSurfaceSize(const Size(390, 844));
      addTearDown(() => tester.binding.setSurfaceSize(null));

      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      final tokens = FakeTokenStore(prefs, token: _alice.token);
      final server = _TaggedFakeServer();
      final capture = FakePaymentCaptureBridge();
      final picker = FakeScreenshotPicker();

      late ProviderContainer container;
      final api = ApiClient(
        ApiConfig.parse('http://100.64.0.10:3000', release: false),
        tokens,
        onUnauthorized: () async {
          await capture.pauseSession();
          container
              .read(sessionInvalidationProvider.notifier)
              .invalidateSession();
        },
      );
      api.dio.httpClientAdapter = server;
      final repo = ZowlRepository(api, tokens);

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            apiConfigProvider.overrideWithValue(
              ApiConfig.parse('http://100.64.0.10:3000', release: false),
            ),
            preferencesProvider.overrideWithValue(prefs),
            tokenStoreProvider.overrideWithValue(tokens),
            apiClientProvider.overrideWithValue(api),
            repositoryProvider.overrideWithValue(repo),
            screenshotPickerProvider.overrideWithValue(picker),
            paymentCaptureBridgeProvider.overrideWithValue(capture),
          ],
          retry: (_, _) => null,
          child: const ZowlApp(),
        ),
      );
      container = ProviderScope.containerOf(
        tester.element(find.byType(ZowlApp)),
      );
      await tester.pumpAndSettle();

      Future<void> pumpFuture(Future<Object?> future) async {
        var done = false;
        Object? err;
        StackTrace? st;
        future.then(
          (_) => done = true,
          onError: (Object e, StackTrace s) {
            err = e;
            st = s;
            done = true;
          },
        );
        for (var i = 0; i < 30 && !done; i++) {
          await tester.pump(const Duration(milliseconds: 5));
        }
        if (err != null) Error.throwWithStackTrace(err!, st!);
      }

      Future<void> settleRoute() async {
        for (var i = 0; i < 4; i++) {
          await tester.pump(const Duration(milliseconds: 250));
        }
      }

      final rng = Random(20270102);
      final routes = [
        '/',
        '/transactions',
        '/statistics',
        '/settings',
        '/imports/notifications',
        '/imports',
        '/recurring',
      ];
      final log = <String>[];

      void checkInvariants(String step) {
        expect(
          tester.takeException(),
          isNull,
          reason: 'Uncaught exception at $step\n${log.join('\n')}',
        );
        expect(
          server.violations,
          isEmpty,
          reason: 'Server violation at $step\n${log.join('\n')}',
        );
        final current = container.read(currentAccount);
        final screenText = _collectVisibleText(tester);
        if (current == _alice.id) {
          expect(
            screenText.contains(_bob.tag),
            isFalse,
            reason: 'Bob tag leaked while Alice signed in at $step',
          );
        } else if (current == _bob.id) {
          expect(
            screenText.contains(_alice.tag),
            isFalse,
            reason: 'Alice tag leaked while Bob signed in at $step',
          );
        } else {
          expect(
            screenText.contains(_alice.tag) || screenText.contains(_bob.tag),
            isFalse,
            reason: 'Account tag leaked while signed out at $step',
          );
        }
      }

      for (var round = 0; round < 150; round++) {
        log.clear();
        for (var step = 0; step < 5; step++) {
          final op = rng.nextInt(12);
          final signedIn = container.read(currentAccount);
          final router = container.read(routerProvider);
          final label = 'r$round.s$step(op=$op,acc=$signedIn)';
          log.add(label);

          switch (op) {
            case 0: // Switch account (with any pending slow replies still open)
              final target = signedIn == _alice.id ? _bob : _alice;
              server.offline = false;
              await pumpFuture(
                container.read(authControllerProvider.notifier).logout(),
              );
              await settleRoute();
              await pumpFuture(
                container
                    .read(authControllerProvider.notifier)
                    .login(target.email, 'pw123456'),
              );
              await settleRoute();
            case 1: // Same-account logout and login again
              final target = signedIn == _bob.id ? _bob : _alice;
              server.offline = false;
              await pumpFuture(
                container.read(authControllerProvider.notifier).logout(),
              );
              await settleRoute();
              await pumpFuture(
                container
                    .read(authControllerProvider.notifier)
                    .login(target.email, 'pw123456'),
              );
              await settleRoute();
            case 2: // Logout
              await pumpFuture(
                container.read(authControllerProvider.notifier).logout(),
              );
              await settleRoute();
            case 3: // Login when signed out
              if (signedIn == null) {
                final target = rng.nextBool() ? _alice : _bob;
                server.offline = false;
                await pumpFuture(
                  container
                      .read(authControllerProvider.notifier)
                      .login(target.email, 'pw123456'),
                );
                await settleRoute();
              }
            case 4: // 401 session expiry
              if (signedIn != null) {
                server.expiredTokens.add(
                  signedIn == _alice.id ? _alice.token : _bob.token,
                );
                server.offline = false;
                final prevSlow = server.slow;
                server.slow = false;
                refreshLedgerIn(container);
                container.read(foregroundRefreshProvider.notifier).bump();
                await settleRoute();
                server.slow = prevSlow;
              }
            case 5: // Switch page
              if (signedIn != null) {
                final targetRoute = routes[rng.nextInt(routes.length)];
                if (targetRoute == '/' ||
                    targetRoute == '/transactions' ||
                    targetRoute == '/statistics' ||
                    targetRoute == '/settings') {
                  router.go(targetRoute);
                } else {
                  router.go('/');
                  await tester.pump();
                  router.push(targetRoute);
                }
                await tester.pump(const Duration(milliseconds: 50));
              }
            case 6: // Refresh ledger
              if (signedIn != null) {
                refreshLedgerIn(container);
                container.read(foregroundRefreshProvider.notifier).bump();
                await tester.pump(const Duration(milliseconds: 50));
              }
            case 7: // Toggle offline
              server.offline = !server.offline;
              if (signedIn != null) refreshLedgerIn(container);
              await tester.pump(const Duration(milliseconds: 50));
            case 8: // Toggle slow responses and release stale replies
              if (server.pending.isNotEmpty && rng.nextBool()) {
                server.releaseOne(rng);
              } else {
                server.slow = !server.slow;
                if (!server.slow) server.releaseAll();
              }
              await tester.pump(const Duration(milliseconds: 50));
            case 9: // Post a transaction from the entry form
              if (signedIn != null) {
                router.go('/');
                await settleRoute();
                router.push('/transactions/new');
                await tester.pump(const Duration(milliseconds: 200));
                final formFields = find.byType(TextFormField);
                if (formFields.evaluate().isNotEmpty) {
                  final owner = signedIn == _alice.id ? _alice : _bob;
                  final catFinder = find.text(owner.categoryName);
                  if (catFinder.evaluate().isNotEmpty) {
                    await tester.tap(catFinder.first, warnIfMissed: false);
                    await tester.pump();
                  }
                  await tester.enterText(formFields.first, '15.00');
                  await tester.pump();
                  final submitBtn = find.text('Confirm and post');
                  if (submitBtn.evaluate().isNotEmpty) {
                    await tester.tap(submitBtn.first, warnIfMissed: false);
                    await tester.pump(const Duration(milliseconds: 50));
                  }
                }
              }
            case 10: // Open transaction detail
              if (signedIn != null) {
                final owner = signedIn == _alice.id ? _alice : _bob;
                router.go('/');
                await tester.pump();
                router.push('/transactions/${owner.txId}');
                await tester.pump(const Duration(milliseconds: 50));
              }
            case 11: // Profile refresh (same ID, new SessionUser object)
              final current = container.read(authControllerProvider).value;
              if (current != null) {
                container
                    .read(authControllerProvider.notifier)
                    .replaceUser(
                      current.copyWith(
                        displayName: '${current.id}_v${round}_$step',
                      ),
                    );
                await tester.pump(const Duration(milliseconds: 50));
              }
          }

          checkInvariants(label);
        }
        if (server.pending.length > 20) {
          server.releaseAll();
          await tester.pump();
          checkInvariants('r$round.drain');
        }
      }

      server.slow = false;
      server.offline = false;
      server.releaseAll();
      await tester.pumpAndSettle();
      checkInvariants('final');
    },
  );

  testWidgets(
    'refreshing profile with a new SessionUser of the same ID does not reload ledger data or flash loading',
    (tester) async {
      final harness = await MobileTestHarness.create();
      var statsCalls = 0;
      harness.repository.statisticsHandler = (_, _) async {
        statsCalls++;
        return testStatistics;
      };
      await tester.pumpWidget(
        ProviderScope(
          overrides: harness.overrides,
          retry: (_, _) => null,
          child: const ZowlApp(),
        ),
      );
      await tester.pumpAndSettle();
      expect(statsCalls, 1);

      final container = ProviderScope.containerOf(
        tester.element(find.byType(ZowlApp)),
      );
      container
          .read(authControllerProvider.notifier)
          .replaceUser(testUser.copyWith(displayName: 'Renamed Ze'));
      await tester.pump();
      expect(find.byType(PageLoading), findsNothing);
      await tester.pumpAndSettle();
      expect(statsCalls, 1);
      expect(find.textContaining('Renamed Ze'), findsOneWidget);
    },
  );
}
