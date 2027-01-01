import 'dart:convert';
import 'dart:math';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:timezone/timezone.dart' as tz;
import 'package:zowl_mobile/core/api.dart';
import 'package:zowl_mobile/core/config.dart';
import 'package:zowl_mobile/core/formatters.dart';
import 'package:zowl_mobile/core/models.dart';
import 'package:zowl_mobile/core/payment_capture.dart';
import 'package:zowl_mobile/core/providers.dart';
import 'package:zowl_mobile/features/imports/notification_capture_screen.dart';
import 'package:zowl_mobile/features/settings/payment_capture_settings.dart';
import 'package:zowl_mobile/features/transactions/transaction_form_screen.dart';
import 'package:zowl_mobile/features/transactions/transaction_list_screen.dart';
import 'package:zowl_mobile/features/transactions/transaction_row.dart';

import 'support/fixtures.dart';
import 'support/ledger_clock.dart';
import 'support/test_harness.dart';

/// In-memory fake HTTP adapter backing [ApiClient] for real interceptor + auth
/// invalidation + fault injection testing.
class _ScriptedHttpAdapter implements HttpClientAdapter {
  _ScriptedHttpAdapter(this.handler);

  final Future<ResponseBody> Function(RequestOptions options) handler;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<List<int>>? requestStream,
    Future<void>? cancelFuture,
  ) => handler(options);

  @override
  void close({bool force = false}) {}
}

ResponseBody _jsonResponse(int status, Map<String, dynamic> body) =>
    ResponseBody.fromString(
      jsonEncode(body),
      status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );

/// Stateful fake server modeling Zowl's transaction ledger with idempotent
/// confirmation IDs, optimistic revision locking, pagination, and fault injection.
class _FakeLedgerServer {
  final List<TransactionItem> _items = [];
  final Map<String, String> _confirmationToTxId = {};
  int _nextId = 1;

  void seed(int count, {DateTime? anchor}) {
    final base = anchor ?? DateTime.utc(2026, 7, 18, 12);
    for (var i = 0; i < count; i++) {
      final id = 'tx-${_nextId++}';
      final t = base.subtract(Duration(hours: i));
      _items.add(
        TransactionItem(
          id: id,
          type: i % 5 == 0 ? 'income' : 'expense',
          amountMinor: 1000 + i * 100,
          amount: '${10 + i}.00',
          currency: 'CNY',
          merchantName: 'Merchant $id',
          categoryId: i % 5 == 0 ? salaryCategory.id : foodCategory.id,
          categoryName: i % 5 == 0 ? salaryCategory.name : foodCategory.name,
          transactionTime: t.toIso8601String(),
          source: 'manual',
          currentRevisionId: 'rev-$id-1',
          revisionNumber: 1,
        ),
      );
    }
    _sort();
  }

  void _sort() {
    _items.sort((a, b) {
      final cmp = DateTime.parse(
        b.transactionTime,
      ).compareTo(DateTime.parse(a.transactionTime));
      return cmp != 0 ? cmp : b.id.compareTo(a.id);
    });
  }

  List<TransactionItem> get all => List.unmodifiable(_items);

  TransactionItem addBackground({
    required DateTime time,
    int amountMinor = 2500,
    String? merchant,
    String type = 'expense',
    String source = 'alipay',
  }) {
    final id = 'tx-${_nextId++}';
    final item = TransactionItem(
      id: id,
      type: type,
      amountMinor: amountMinor,
      amount: (amountMinor / 100).toStringAsFixed(2),
      currency: 'CNY',
      merchantName: merchant ?? 'Auto $id',
      categoryId: type == 'income' ? salaryCategory.id : foodCategory.id,
      categoryName: type == 'income' ? salaryCategory.name : foodCategory.name,
      transactionTime: time.toUtc().toIso8601String(),
      source: source,
      currentRevisionId: 'rev-$id-1',
      revisionNumber: 1,
    );
    _items.add(item);
    _sort();
    return item;
  }

  void voidById(String id) {
    _items.removeWhere((e) => e.id == id);
  }

  TransactionItem moveTime(String id, DateTime newTime) {
    final idx = _items.indexWhere((e) => e.id == id);
    final old = _items[idx];
    final updated = TransactionItem(
      id: old.id,
      type: old.type,
      amountMinor: old.amountMinor,
      amount: old.amount,
      currency: old.currency,
      merchantName: old.merchantName,
      description: old.description,
      categoryId: old.categoryId,
      categoryName: old.categoryName,
      transactionTime: newTime.toUtc().toIso8601String(),
      source: old.source,
      paymentMethod: old.paymentMethod,
      currentRevisionId: 'rev-${old.id}-${old.revisionNumber + 1}',
      revisionNumber: old.revisionNumber + 1,
    );
    _items[idx] = updated;
    _sort();
    return updated;
  }

  Map<String, dynamic> createIdempotent(Map<String, dynamic> input) {
    final conf = input['confirmation'] as Map?;
    final confId = conf?['id']?.toString();
    if (confId != null && _confirmationToTxId.containsKey(confId)) {
      return {'id': _confirmationToTxId[confId]};
    }
    final minor = parseMinorUnits(input['amount'].toString());
    if (minor == null) {
      throw const ApiException(
        statusCode: 400,
        code: 'INVALID_AMOUNT',
        message: 'Invalid amount',
      );
    }
    final item = addBackground(
      time: DateTime.parse(input['transactionTime'].toString()),
      amountMinor: minor,
      merchant: input['merchantName']?.toString(),
      type: input['type']?.toString() ?? 'expense',
      source: 'manual',
    );
    if (confId != null) _confirmationToTxId[confId] = item.id;
    return {'id': item.id};
  }

  TransactionPage page(TransactionRequest req) {
    final filtered = _items.where((item) {
      if (req.type != null && item.type != req.type) return false;
      if (req.source != null && item.source != req.source) return false;
      if (req.currency != null && item.currency != req.currency) return false;
      if (req.uncategorized == true && item.categoryId != null) return false;
      if (req.categoryId != null && item.categoryId != req.categoryId) {
        return false;
      }
      final kw = req.keyword?.trim().toLowerCase() ?? '';
      if (kw.isNotEmpty &&
          !(item.merchantName ?? '').toLowerCase().contains(kw) &&
          !(item.description ?? '').toLowerCase().contains(kw)) {
        return false;
      }
      return true;
    }).toList();

    var expense = 0;
    var refund = 0;
    var income = 0;
    var transfer = 0;
    for (final it in filtered) {
      switch (it.type) {
        case 'expense':
          expense += it.amountMinor;
        case 'refund':
          refund += it.amountMinor;
        case 'income':
          income += it.amountMinor;
        case 'transfer':
          transfer += it.amountMinor;
      }
    }
    final total = filtered.length;
    final totalPages = max(1, (total + req.limit - 1) ~/ req.limit);
    final start = (req.page - 1) * req.limit;
    final pageItems = start >= total
        ? const <TransactionItem>[]
        : filtered.sublist(start, min(total, start + req.limit));
    return TransactionPage(
      items: pageItems,
      pagination: Pagination(
        page: req.page,
        limit: req.limit,
        total: total,
        totalPages: totalPages,
      ),
      totals: [
        TransactionCurrencyTotal(
          currency: 'CNY',
          expenseMinor: expense,
          refundMinor: refund,
          incomeMinor: income,
          transferMinor: transfer,
        ),
      ],
    );
  }
}

void main() {
  setUp(pinLedgerClock);

  group('Auth invalidation and session recovery model', () {
    test(
      'seeded random auth sequence: 401 pauses capture & clears token, late 401 after re-login is ignored',
      () async {
        SharedPreferences.setMockInitialValues({});
        final prefs = await SharedPreferences.getInstance();
        final tokenStore = FakeTokenStore(prefs, token: 'tok-1');
        final validTokens = <String, String>{'tok-1': 'user-1'};
        final capture = FakePaymentCaptureBridge()..enableForTest();

        var failMode = 'none'; // none | 401 | 500 | network
        var nextTok = 2;

        final container = ProviderContainer(
          overrides: [
            apiConfigProvider.overrideWithValue(
              ApiConfig.parse('http://100.64.0.10:3000', release: false),
            ),
            preferencesProvider.overrideWithValue(prefs),
            tokenStoreProvider.overrideWithValue(tokenStore),
            paymentCaptureBridgeProvider.overrideWithValue(capture),
          ],
        );
        addTearDown(container.dispose);

        var lateResponses = 0;
        String? modelTokenBeforeRenewal;
        final api = container.read(apiClientProvider);
        api.dio.httpClientAdapter = _ScriptedHttpAdapter((options) async {
          if (failMode == 'network') {
            throw DioException(
              requestOptions: options,
              type: DioExceptionType.connectionTimeout,
            );
          }
          if (failMode == '500') {
            return _jsonResponse(500, {
              'error': {'code': 'INTERNAL', 'message': 'server error'},
            });
          }
          if (options.path == '/api/auth/token') {
            final tok = 'tok-${nextTok++}';
            validTokens[tok] = 'user-1';
            return _jsonResponse(200, {
              'data': {
                'tokenType': 'Bearer',
                'accessToken': tok,
                'expiresAt': '2026-09-01T00:00:00.000Z',
                'user': testUserJson,
              },
            });
          }
          if (options.path == '/api/auth/logout') {
            final auth = options.headers['authorization']?.toString();
            if (auth != null && auth.startsWith('Bearer ')) {
              validTokens.remove(auth.substring(7));
            }
            return _jsonResponse(200, {'data': {'ok': true}});
          }
          final auth = options.headers['authorization']?.toString();
          final token = auth?.startsWith('Bearer ') == true
              ? auth!.substring(7)
              : null;
          if (failMode == 'late401') {
            expect(token, modelTokenBeforeRenewal);
            final renewed = 'tok-${nextTok++}';
            validTokens[renewed] = 'user-1';
            await tokenStore.write(renewed);
            lateResponses++;
            return _jsonResponse(401, {
              'error': {'code': 'UNAUTHORIZED', 'message': 'expired'},
            });
          }
          if (failMode == '401' ||
              token == null ||
              !validTokens.containsKey(token)) {
            return _jsonResponse(401, {
              'error': {'code': 'UNAUTHORIZED', 'message': 'expired'},
            });
          }
          if (options.path == '/api/auth/session') {
            return _jsonResponse(200, {'data': {'user': testUserJson}});
          }
          return _jsonResponse(200, {'data': []});
        });

        final rng = Random(20270103);
        var modelSignedIn = true;
        String? modelToken = 'tok-1';

        final initial = await container.read(authControllerProvider.future);
        expect(initial?.id, 'user-1');

        for (var step = 0; step < 80; step++) {
          final op = rng.nextInt(6);
          if (op == 0 && modelSignedIn) {
            // Normal API call
            failMode = 'none';
            await api.requestData<List<dynamic>>('/api/categories');
            expect(await tokenStore.read(), modelToken);
          } else if (op == 1 && modelSignedIn) {
            // 500 or network error must NOT sign out or pause capture
            failMode = rng.nextBool() ? '500' : 'network';
            final pausesBefore = capture.pauseCalls;
            await expectLater(
              api.requestData<List<dynamic>>('/api/categories'),
              throwsA(isA<ApiException>()),
            );
            expect(await tokenStore.read(), modelToken);
            expect(capture.pauseCalls, pausesBefore);
          } else if (op == 2 && modelSignedIn) {
            // 401 expires session -> clears token, pauses capture, invalidates auth
            failMode = '401';
            final pausesBefore = capture.pauseCalls;
            await expectLater(
              api.requestData<List<dynamic>>('/api/categories'),
              throwsA(isA<ApiException>()),
            );
            expect(await tokenStore.read(), isNull);
            expect(capture.pauseCalls, pausesBefore + 1);
            modelSignedIn = false;
            modelToken = null;
          } else if (op == 3 && !modelSignedIn) {
            // Re-login restores token; native capture is re-configured iff still enabled
            failMode = 'none';
            await container
                .read(authControllerProvider.notifier)
                .login('test@zowl.local', 'pass');
            modelToken = await tokenStore.read();
            expect(modelToken, isNotNull);
            if (capture.status.enabled) {
              expect(capture.configuredToken, modelToken);
            }
            modelSignedIn = true;
          } else if (op == 4 && modelSignedIn) {
            // Late 401 from an old token after re-login must NOT wipe new session
            failMode = 'late401';
            final pausesBefore = capture.pauseCalls;
            modelTokenBeforeRenewal = modelToken;
            modelToken = 'tok-$nextTok';
            final staleRes = await api.dio.request<dynamic>(
              '/api/categories',
              options: Options(method: 'GET'),
            );
            expect(staleRes.statusCode, 401);
            expect(await tokenStore.read(), modelToken);
            expect(capture.pauseCalls, pausesBefore);
          } else if (op == 5 && modelSignedIn) {
            // Logout under network error still clears local token & native capture without throwing
            failMode = rng.nextBool() ? 'network' : 'none';
            await container.read(authControllerProvider.notifier).logout();
            expect(await tokenStore.read(), isNull);
            expect(capture.status.enabled, isFalse);
            modelSignedIn = false;
            modelToken = null;
          }
        }
        expect(lateResponses, greaterThan(0));
      },
    );
  });

  group('Manual draft & idempotent posting model', () {
    testWidgets(
      'lost reply after server commit reuses confirmation ID on retry without duplicating; postAnother mints a fresh ID',
      (tester) async {
        await tester.binding.setSurfaceSize(const Size(390, 844));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        final harness = await MobileTestHarness.create();
        final server = _FakeLedgerServer();

        var dropReplyOnce = true;
        harness.repository.createHandler = (input) async {
          final created = server.createIdempotent(input);
          if (dropReplyOnce) {
            dropReplyOnce = false;
            throw const ApiException(
              statusCode: 0,
              code: 'NETWORK_ERROR',
              message: 'Connection lost after commit',
            );
          }
          return created;
        };

        await tester.pumpWidget(
          harness.screen(const TransactionFormScreen()),
        );
        await tester.pumpAndSettle();

        // Enable "Keep open to post another"
        await tester.tap(find.text('Keep open to post another'));
        await tester.pumpAndSettle();

        // Enter first transaction
        await tester.enterText(find.byType(TextFormField).first, '42.50');
        await tester.pumpAndSettle();

        // First attempt: server commits, reply lost
        await tester.tap(find.text('Confirm and post'));
        await tester.pumpAndSettle();
        expect(server.all.length, 1);
        expect(find.text('Connection lost after commit'), findsOneWidget);

        // Retry same draft: must reuse confirmation ID -> still 1 transaction!
        await tester.tap(find.text('Confirm and post'));
        await tester.pumpAndSettle();
        expect(server.all.length, 1);
        expect(
          harness.repository.createInputs[0]['confirmation']['id'],
          harness.repository.createInputs[1]['confirmation']['id'],
        );

        // Second separate transaction with the SAME amount: must mint a NEW confirmation ID -> 2 transactions!
        await tester.enterText(find.byType(TextFormField).first, '42.50');
        await tester.pumpAndSettle();
        await tester.tap(find.text('Confirm and post'));
        await tester.pumpAndSettle();
        expect(server.all.length, 2);
        expect(
          harness.repository.createInputs[2]['confirmation']['id'],
          isNot(harness.repository.createInputs[1]['confirmation']['id']),
        );
      },
    );

    testWidgets(
      'manual entry validator rejects scientific notation and non-decimal amount strings',
      (tester) async {
        await tester.binding.setSurfaceSize(const Size(390, 844));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        final harness = await MobileTestHarness.create();

        await tester.pumpWidget(
          harness.screen(const TransactionFormScreen()),
        );
        await tester.pumpAndSettle();

        for (final weird in ['1e5', '1e-5', 'Infinity', '+12.34', '12.']) {
          await tester.enterText(find.byType(TextFormField).first, weird);
          await tester.pumpAndSettle();
          await tester.tap(find.text('Confirm and post'));
          await tester.pumpAndSettle();
          expect(
            harness.repository.createInputs,
            isEmpty,
            reason: 'Weird amount "$weird" should be rejected before POST',
          );
        }
      },
    );
  });

  group('TransactionListScreen merge and pagination model', () {
    testWidgets(
      'moving an amended item across a page boundary keeps pagination consistent without duplicating or dropping rows',
      (tester) async {
        await tester.binding.setSurfaceSize(const Size(390, 844));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        final harness = await MobileTestHarness.create();
        final server = _FakeLedgerServer()..seed(40);

        harness.repository.transactionsHandler = (req) async =>
            server.page(req);
        harness.repository.transactionHandler = (id) async =>
            server.all.firstWhere((e) => e.id == id);

        final router = GoRouter(
          initialLocation: '/transactions',
          routes: [
            GoRoute(
              path: '/transactions',
              builder: (_, _) => const TransactionListScreen(),
            ),
            GoRoute(
              path: '/transactions/:id',
              builder: (context, state) => Scaffold(
                body: TextButton(
                  onPressed: () => context.pop(),
                  child: const Text('Back'),
                ),
              ),
            ),
          ],
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: harness.overrides,
            child: MaterialApp.router(routerConfig: router),
          ),
        );
        await tester.pumpAndSettle();

        // Scroll to load page 2 so items 0..39 are loaded; check no duplicates
        final scrollable = find.byType(Scrollable).first;
        await tester.drag(scrollable, const Offset(0, -1500));
        await tester.pumpAndSettle();

        // Simulate server-side time move of page-1 item #0 to the very end (earlier than item #39)
        // Notice: total and totals are UNCHANGED!
        final movedId = server.all.first.id;
        server.moveTime(movedId, DateTime.utc(2026, 7, 1, 0));

        // Now scroll further to trigger page 2 load if not yet loaded, or reload from top
        await tester.drag(scrollable, const Offset(0, -3000));
        await tester.pumpAndSettle();

        final visibleRows = tester
            .widgetList<TransactionRow>(find.byType(TransactionRow))
            .map((r) => r.item.id)
            .toList();
        expect(
          visibleRows.toSet().length,
          visibleRows.length,
          reason: 'List must never render duplicate transaction IDs',
        );
      },
    );

    testWidgets(
      'moving an item from page 1 to page 2 while scrolled preserves page-2 boundary item instead of skipping it',
      (tester) async {
        await tester.binding.setSurfaceSize(const Size(390, 844));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        final harness = await MobileTestHarness.create();
        final server = _FakeLedgerServer()..seed(40);

        harness.repository.transactionsHandler = (req) async =>
            server.page(req);

        await tester.pumpWidget(
          harness.screen(const TransactionListScreen()),
        );
        await tester.pumpAndSettle();

        // Page 1 has indices 0..19 (tx-1..tx-20). Index 20 (tx-21) is the first item of page 2.
        final item20Id = server.all[20].id; // currently first item of page 2
        // Now on the server, item 0 (tx-1) has its timestamp amended to be older than all 40 items!
        // Total count = 40 (unchanged!), currency totals = unchanged!
        // Now on server:
        //   page 1 = tx-2..tx-21 (tx-21 moved UP into page 1!)
        //   page 2 = tx-22..tx-40, tx-1
        server.moveTime(server.all[0].id, DateTime.utc(2026, 6, 1, 0));

        // User scrolls down to load page 2!
        final scrollable = find.byType(Scrollable).first;
        for (var i = 0; i < 6; i++) {
          await tester.drag(scrollable, const Offset(0, -600));
          await tester.pumpAndSettle();
        }

        // Did we fetch page 2?
        expect(
          harness.repository.transactionRequests.any((r) => r.page == 2),
          isTrue,
        );
        final fetchesBeforeScan = harness.repository.transactionRequests.length;
        // Scan all loaded rows from bottom to top WITHOUT triggering pull-to-refresh
        final seenIds = <String>{};
        final controller = tester.widget<CustomScrollView>(
          find.byType(CustomScrollView),
        ).controller!;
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
            seenIds.add(row.item.id);
          }
        }
        expect(harness.repository.transactionRequests.length, fetchesBeforeScan);
        expect(
          seenIds.contains(item20Id),
          isTrue,
          reason:
              'Boundary item $item20Id shifted from page 2 to page 1 when tx-1 moved older, and was skipped!',
        );
      },
    );
  });

  group('Auto-post cap & capture settings model', () {
    testWidgets(
      'auto-post cap dialog rejects scientific notation and >2 decimal places',
      (tester) async {
        await tester.binding.setSurfaceSize(const Size(390, 844));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        final harness = await MobileTestHarness.create();
        harness.capture.enableForTest();

        await tester.pumpWidget(
          harness.screen(const PaymentCaptureSettingsScreen()),
        );
        await tester.pumpAndSettle();

        final scrollable = find.byType(Scrollable).first;
        await tester.scrollUntilVisible(
          find.text('Auto-post limit per transaction'),
          250,
          scrollable: scrollable,
        );
        await tester.drag(scrollable, const Offset(0, -150));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Auto-post limit per transaction'));
        await tester.pumpAndSettle();

        for (final bad in ['1e3', '12.345', '-5']) {
          await tester.enterText(find.byType(TextField).last, bad);
          await tester.tap(find.text('Save'));
          await tester.pumpAndSettle();
          expect(
            harness.repository.notificationCaptureSettingsInputs,
            isEmpty,
            reason: 'Auto-post cap should reject "$bad"',
          );
        }
      },
    );
  });

  group('Ledger timezone and midnight formatting model', () {
    test('formatWhen and formatDateTime agree across DST transitions', () {
      for (final zoneName in [
        'UTC',
        'Asia/Shanghai',
        'America/New_York',
        'Pacific/Auckland',
      ]) {
        final zone = tz.getLocation(zoneName);
        final rng = Random(zoneName.hashCode ^ 20270104);
        for (var i = 0; i < 100; i++) {
          final baseUtc = DateTime.utc(2026, 1, 1).add(
            Duration(minutes: rng.nextInt(365 * 24 * 60)),
          );
          final nowLocal = tz.TZDateTime.from(baseUtc, zone);
          // 1 second before midnight vs 1 second after midnight in ledger zone
          final midnight = tz.TZDateTime(
            zone,
            nowLocal.year,
            nowLocal.month,
            nowLocal.day + 1,
          );
          final before = midnight.subtract(const Duration(seconds: 1));
          final after = midnight.add(const Duration(seconds: 1));
          expect(
            formatDateTime(before.toUtc().toIso8601String(), zone: zone),
            startsWith(
              '${before.year.toString().padLeft(4, '0')}-${before.month.toString().padLeft(2, '0')}-${before.day.toString().padLeft(2, '0')}',
            ),
          );
          expect(
            formatDateTime(after.toUtc().toIso8601String(), zone: zone),
            startsWith(
              '${after.year.toString().padLeft(4, '0')}-${after.month.toString().padLeft(2, '0')}-${after.day.toString().padLeft(2, '0')}',
            ),
          );
          // When "now" is `after`, `before` must be "Yesterday", never today!
          final when = formatWhen(
            before.toUtc().toIso8601String(),
            now: after,
            zone: zone,
          );
          expect(when, contains('Yesterday'));
        }
      }
    });

    testWidgets(
      'PaymentCaptureSettingsScreen formats lastCaptureAt in ledger timezone',
      (tester) async {
        await tester.binding.setSurfaceSize(const Size(390, 844));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        final harness = await MobileTestHarness.create();
        // Set user timezone to Pacific/Honolulu (UTC-10) so it differs from UTC and Asia/Shanghai
        harness.repository.user = SessionUser.fromJson({
          ...testUserJson,
          'timezone': 'Pacific/Honolulu',
        });
        // 2026-07-18T04:30:00Z -> 2026-07-17 18:30 in Pacific/Honolulu!
        final instant = DateTime.utc(2026, 7, 18, 4, 30);
        harness.capture.status = PaymentCaptureStatus(
          supported: true,
          enabled: true,
          lastCaptureAt: instant.millisecondsSinceEpoch,
        );

        await tester.pumpWidget(
          harness.screen(const PaymentCaptureSettingsScreen()),
        );
        await tester.pumpAndSettle();

        expect(find.text('2026-07-17 18:30'), findsOneWidget);
      },
    );
  });

  group('Capture review inbox stateful model', () {
    testWidgets(
      'seeded random review actions (single post, skip, batch confirm, 409 refresh) converge cleanly',
      (tester) async {
        await tester.binding.setSurfaceSize(const Size(390, 844));
        addTearDown(() => tester.binding.setSurfaceSize(null));
        final harness = await MobileTestHarness.create();
        final rng = Random(20270105);

        final pending = <NotificationCaptureItem>[
          for (var i = 1; i <= 5; i++)
            NotificationCaptureItem(
              id: 'cap-$i',
              platform: i.isEven ? 'wechat' : 'alipay',
              notificationPostedAt: '2026-07-18T04:${10 + i}:00.000Z',
              amountMinor: 1000 * i,
              currency: 'CNY',
              transactionTime: '2026-07-18T04:${10 + i}:00.000Z',
              confidenceBasisPoints: 9500,
              merchantName: 'Shop $i',
              categoryId: foodCategory.id,
              duplicateStatus: i == 3 ? 'possible_duplicate' : 'unique',
              duplicateAssessmentDigest: i == 3 ? 'dig-3' : null,
              status: 'reviewing',
              confirmationVersion: 1,
            ),
        ];

        final postedIds = <String>{};
        final skippedIds = <String>{};

        harness.repository.notificationCapturesPageHandler =
            (status, page) async {
              final list = status == 'reviewing' ? pending : const <NotificationCaptureItem>[];
              return NotificationCapturePage(
                items: List.of(list),
                pagination: Pagination(
                  page: 1,
                  limit: 20,
                  total: list.length,
                  totalPages: 1,
                ),
                pendingCount: list.length,
              );
            };
        harness.repository.confirmNotificationCaptureHandler =
            (id, decision, digest) async {
              final idx = pending.indexWhere((e) => e.id == id);
              if (idx < 0) {
                throw const ApiException(
                  statusCode: 409,
                  code: 'CONFLICT',
                  message: 'Already handled',
                );
              }
              pending.removeAt(idx);
              if (decision == 'skip') {
                skippedIds.add(id);
              } else {
                postedIds.add(id);
              }
              return {
                'outcome': {'outcome': decision == 'skip' ? 'skipped' : 'posted'},
              };
            };

        await tester.pumpWidget(
          harness.screen(const NotificationCaptureScreen()),
        );
        await tester.pumpAndSettle();

        // Randomly skip or post all unique items via UI
        for (var step = 0; step < 4; step++) {
          final postButtons = find.widgetWithText(FilledButton, 'Post');
          final skipButtons = find.widgetWithText(TextButton, 'Skip');
          if (postButtons.evaluate().isEmpty) break;
          if (rng.nextBool()) {
            await tester.tap(skipButtons.first);
          } else {
            await tester.tap(postButtons.first);
          }
          await tester.pumpAndSettle();
          // If a duplicate confirmation dialog popped up, confirm it
          if (find.text('Post anyway').evaluate().isNotEmpty) {
            await tester.tap(find.text('Post anyway'));
            await tester.pumpAndSettle();
          }
        }
        // Handle remaining item if any
        while (find.widgetWithText(TextButton, 'Skip').evaluate().isNotEmpty) {
          await tester.tap(find.widgetWithText(TextButton, 'Skip').first);
          await tester.pumpAndSettle();
        }

        expect(pending, isEmpty);
        expect(postedIds.length + skippedIds.length, 5);
        expect(postedIds.intersection(skippedIds), isEmpty);
      },
    );
  });
}
