import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:timezone/data/latest_all.dart' as zones;
import 'package:timezone/timezone.dart' as tz;

import 'api.dart';
import 'config.dart';
import 'day_time.dart';
import 'l10n.dart';
import 'models.dart';
import 'native_language.dart';
import 'payment_capture.dart';
import 'recurring_expenses.dart';
import 'repository.dart';
import 'screenshot_picker.dart';
import 'theme.dart';

/// The scope the app runs in, and its tests with it.
///
/// Riverpod would retry a failed request by itself for most of a minute, and a
/// page waits through that as if nothing had failed. Here a failure shows at
/// once; pages offer Retry, and coming back to the app refreshes.
class ZowlScope extends StatelessWidget {
  const ZowlScope({super.key, required this.overrides, required this.child});

  final List<Override> overrides;
  final Widget child;

  @override
  Widget build(BuildContext context) =>
      ProviderScope(overrides: overrides, retry: (_, _) => null, child: child);
}

final apiConfigProvider = Provider<ApiConfig>(
  (ref) => throw UnimplementedError('ApiConfig must be overridden'),
);
final preferencesProvider = Provider<SharedPreferences>(
  (ref) => throw UnimplementedError('SharedPreferences must be overridden'),
);
final tokenStoreProvider = Provider<TokenStore>(
  (ref) => throw UnimplementedError('TokenStore must be overridden'),
);
final paymentCaptureBridgeProvider = Provider<PaymentCaptureBridge>(
  (ref) => SystemPaymentCaptureBridge(),
);

class SessionInvalidationController extends Notifier<int> {
  @override
  int build() => 0;

  void invalidateSession() => state++;
}

/// Bumped whenever the app returns to the foreground so screens holding their own
/// list state can reload: captures are posted in the background while the app is away.
class ForegroundRefreshController extends Notifier<int> {
  @override
  int build() => 0;

  void bump() => state++;
}

final foregroundRefreshProvider =
    NotifierProvider<ForegroundRefreshController, int>(
      ForegroundRefreshController.new,
    );

final sessionInvalidationProvider =
    NotifierProvider<SessionInvalidationController, int>(
      SessionInvalidationController.new,
    );

final apiClientProvider = Provider<ApiClient>(
  (ref) => ApiClient(
    ref.watch(apiConfigProvider),
    ref.watch(tokenStoreProvider),
    onUnauthorized: () async {
      await ref.read(paymentCaptureBridgeProvider).pauseSession();
      ref.read(sessionInvalidationProvider.notifier).invalidateSession();
    },
  ),
);
final repositoryProvider = Provider<ZowlRepository>(
  (ref) => ZowlRepository(
    ref.watch(apiClientProvider),
    ref.watch(tokenStoreProvider),
  ),
);

final screenshotPickerProvider = Provider<ScreenshotPicker>(
  (ref) => SystemScreenshotPicker(),
);

class AuthController extends AsyncNotifier<SessionUser?> {
  Future<void> _syncCaptureSession(SessionUser user) async {
    final bridge = ref.read(paymentCaptureBridgeProvider);
    final status = await bridge.getStatus();
    if (!status.enabled) return;
    final token = await ref.read(tokenStoreProvider).read();
    if (token == null) return;
    await bridge.configureSession(
      ref.read(apiConfigProvider).baseUrl,
      token,
      user.id,
    );
  }

  @override
  Future<SessionUser?> build() async {
    ref.watch(sessionInvalidationProvider);
    final repository = ref.read(repositoryProvider);
    if (await repository.tokenStore.read() == null) {
      return null;
    }
    try {
      final user = await repository.session();
      await _syncCaptureSession(user);
      return user;
    } on ApiException catch (error) {
      if (error.statusCode == 401) return null;
      rethrow;
    }
  }

  Future<void> login(String email, String password) async {
    state = const AsyncLoading();
    try {
      final session = await ref.read(repositoryProvider).login(email, password);
      await _syncCaptureSession(session.user);
      state = AsyncData(session.user);
    } catch (error, stack) {
      state = const AsyncData(null);
      Error.throwWithStackTrace(error, stack);
    }
  }

  /// Sends queued captures now, under the account that is signed in.
  Future<void> uploadCaptures() async {
    final user = await future;
    if (user == null) return;
    await _syncCaptureSession(user);
    await ref.read(paymentCaptureBridgeProvider).flushNow();
  }

  Future<bool> logout() async {
    try {
      await ref.read(repositoryProvider).logout();
      return true;
    } on ApiException catch (error) {
      return error.statusCode == 401;
    } finally {
      await ref.read(paymentCaptureBridgeProvider).clearSession();
      state = const AsyncData(null);
    }
  }

  /// Shows a saved profile, unless its owner signed out while it was saving.
  void replaceUser(SessionUser user) {
    if (state.value?.id == user.id) state = AsyncData(user);
  }
}

final authControllerProvider =
    AsyncNotifierProvider<AuthController, SessionUser?>(AuthController.new);

final ledgerZoneProvider = Provider((ref) {
  if (tz.timeZoneDatabase.locations.isEmpty) zones.initializeTimeZones();
  final name = ref.watch(authControllerProvider).value?.timezone;
  return tz.timeZoneDatabase.locations[name] ?? tz.UTC;
});

final ledgerTodayProvider = Provider.autoDispose((ref) {
  ref.watch(foregroundRefreshProvider);
  final zone = ref.watch(ledgerZoneProvider);
  final now = ledgerNow(zone);
  // The next local midnight can be 23 or 25 hours from today's.
  final tomorrow = tz.TZDateTime(zone, now.year, now.month, now.day + 1);
  final timer = Timer(tomorrow.difference(now), ref.invalidateSelf);
  ref.onDispose(timer.cancel);
  return tz.TZDateTime(zone, now.year, now.month, now.day);
});

class AppearanceController extends Notifier<AppAppearance> {
  SharedPreferences get _preferences => ref.read(preferencesProvider);

  @override
  AppAppearance build() => readAppearance(_preferences);

  Future<void> setMode(ThemeMode mode) async {
    await _preferences.setString(themeModeStorageKey, mode.name);
    state = AppAppearance(mode: mode, accent: state.accent);
  }

  Future<void> setAccent(AccentColor accent) async {
    await _preferences.setString(accentColorStorageKey, accent.name);
    state = AppAppearance(mode: state.mode, accent: accent);
  }
}

final appearanceProvider =
    NotifierProvider<AppearanceController, AppAppearance>(
      AppearanceController.new,
    );

class LanguageController extends Notifier<AppLanguage> {
  SharedPreferences get _preferences => ref.read(preferencesProvider);

  NativeLanguageBridge get _native => ref.read(nativeLanguageBridgeProvider);

  // Android native text (notifications, the tile, capture errors) follows the
  // same choice, so it is handed over at start and on every change.
  @override
  AppLanguage build() {
    final language = readLanguage(_preferences);
    applyLanguage(language);
    unawaited(_native.setLanguage(language));
    return language;
  }

  Future<void> setLanguage(AppLanguage language) async {
    await _preferences.setString(languagePreferenceKey, language.name);
    // Sent before the switch (channel messages arrive in order), so a screen
    // that reloads native status on the switch already gets the new wording.
    unawaited(_native.setLanguage(language));
    applyLanguage(language);
    state = language;
  }
}

final languageProvider = NotifierProvider<LanguageController, AppLanguage>(
  LanguageController.new,
);

/// Who is signed in, or null. Everything loaded from the ledger is keyed by
/// this: Riverpod carries the last value through every rebuild, `invalidate`
/// included, so that a failed refresh can still show it. A key per account is
/// what keeps that value from reaching the next one.
final currentAccount = authControllerProvider.select(
  (session) => session.value?.id,
);

/// Signed out there is nothing to ask for, so the provider stays loading.
Future<T> _loadFor<T>(
  Ref ref,
  String? account,
  Future<T> Function(ZowlRepository repository) load,
) => account == null
    ? Completer<T>().future
    : load(ref.watch(repositoryProvider));

final categoriesProvider = FutureProvider.family<List<Category>, String?>(
  (ref, account) => _loadFor(ref, account, (repo) => repo.categories()),
);

/// Keyed by account and transaction ID.
final transactionProvider =
    FutureProvider.family<TransactionItem, (String?, String)>((ref, key) {
      final (account, id) = key;
      return _loadFor(ref, account, (repo) => repo.transaction(id));
    });

/// Keyed by account and `month|currency`.
final statisticsProvider =
    FutureProvider.family<StatisticsOverview, (String?, String)>((ref, key) {
      final (account, period) = key;
      final parts = period.split('|');
      return _loadFor(
        ref,
        account,
        (repo) => repo.statistics(parts[0], parts[1]),
      );
    });

/// An account can have its own AI provider, and with it its own disclosure.
/// Asked for again each time a page needs it, as the server can change it.
final recognitionProviderInfoProvider = FutureProvider.autoDispose
    .family<RecognitionProviderInfo, String?>(
      (ref, account) =>
          _loadFor(ref, account, (repo) => repo.recognitionProvider()),
    );

final accountExpensesProvider =
    FutureProvider.family<RecurringExpenses, String?>(
      (ref, account) =>
          _loadFor(ref, account, (repo) => repo.recurringExpenses()),
    );

int _dueCount(AsyncValue<RecurringExpenses> page) =>
    page.value?.pending.length ?? 0;

// Read straight from the page rather than through another provider: a derived
// provider would notify Home while it builds, when its tab is shown again.
AsyncValue<RecurringExpenses> watchRecurringExpenses(WidgetRef ref) =>
    ref.watch(accountExpensesProvider(ref.watch(currentAccount)));

int watchDueExpenseCount(WidgetRef ref) => ref.watch(
  accountExpensesProvider(ref.watch(currentAccount)).select(_dueCount),
);

final notificationCapturePageProvider =
    FutureProvider.family<NotificationCapturePage, String?>(
      (ref, account) =>
          _loadFor(ref, account, (repo) => repo.notificationCaptures()),
    );

final recognitionJobsProvider =
    FutureProvider.family<List<RecognitionJob>, String?>(
      (ref, account) => _loadFor(
        ref,
        account,
        (repo) => repo.recognitionJobs(pendingOnly: true),
      ),
    );

/// Screenshot candidates that were recognised but neither posted nor skipped.
int pendingScreenshotReviews(List<RecognitionJob> jobs) => jobs
    .where((job) => job.status == 'reviewing')
    .fold<int>(
      0,
      (count, job) =>
          count +
          (job.totalCount - job.importedCount - job.skippedCount).clamp(
            0,
            job.totalCount,
          ),
    );

final pendingReviewCountProvider = FutureProvider.autoDispose
    .family<int, String?>((ref, account) async {
      final due = ref.watch(accountExpensesProvider(account).select(_dueCount));
      final (jobs, captures) = await (
        ref.watch(recognitionJobsProvider(account).future),
        ref.watch(notificationCapturePageProvider(account).future),
      ).wait;
      return due + captures.pendingCount + pendingScreenshotReviews(jobs);
    });
final notificationHistoryProvider =
    FutureProvider.family<NotificationCapturePage, String?>(
      (ref, account) => _loadFor(
        ref,
        account,
        (repo) => repo.notificationCaptures(status: 'completed', limit: 5),
      ),
    );

/// Keyed by account and page number.
final notificationCapturePagesProvider = FutureProvider.autoDispose
    .family<NotificationCapturePage, (String?, int)>((ref, key) {
      final (account, page) = key;
      return _loadFor(
        ref,
        account,
        (repo) => repo.notificationCaptures(page: page),
      );
    });

class LedgerRefreshController extends Notifier<int> {
  @override
  int build() => 0;
  void refresh() => state++;
}

final ledgerRefreshProvider = NotifierProvider<LedgerRefreshController, int>(
  LedgerRefreshController.new,
);

void refreshLedger(WidgetRef ref) =>
    refreshLedgerIn(ProviderScope.containerOf(ref.context, listen: false));

/// For a request that can outlive the screen that sent it: take the container
/// before awaiting.
void refreshLedgerIn(ProviderContainer container) {
  container.read(ledgerRefreshProvider.notifier).refresh();
  container.invalidate(categoriesProvider);
  container.invalidate(statisticsProvider);
  container.invalidate(accountExpensesProvider);
  container.invalidate(notificationCapturePageProvider);
  container.invalidate(notificationCapturePagesProvider);
  container.invalidate(notificationHistoryProvider);
  container.invalidate(recognitionJobsProvider);
  container.invalidate(pendingReviewCountProvider);
}

/// Waits for [request] to be answered, either way. For a page that shows the
/// failure itself.
Future<void> requestAnswered(Future<Object?> request) async {
  try {
    await request;
  } catch (_) {
    // On the page.
  }
}

final recentEntryTemplatesProvider =
    FutureProvider.family<List<TransactionItem>, String?>((ref, account) {
      ref.watch(ledgerRefreshProvider);
      return _loadFor(
        ref,
        account,
        (repo) async => (await repo.transactions(limit: 20)).items,
      );
    });

/// One-shot filter handoff from Insights / Home into the Activity ledger.
@immutable
class ActivityFilterRequest {
  const ActivityFilterRequest({
    this.type,
    this.categoryId,
    this.uncategorized = false,
    this.currency,
    this.dates,
    this.source,
  });

  final String? type;
  final String? categoryId;
  final bool uncategorized;
  final String? currency;
  final DateTimeRange? dates;
  final String? source;
}

class ActivityFilterRequestController extends Notifier<ActivityFilterRequest?> {
  @override
  ActivityFilterRequest? build() {
    // A category filter means nothing in another account's ledger.
    ref.watch(currentAccount);
    return null;
  }

  void open(ActivityFilterRequest request) => state = request;

  void clear() => state = null;
}

final activityFilterRequestProvider =
    NotifierProvider<ActivityFilterRequestController, ActivityFilterRequest?>(
      ActivityFilterRequestController.new,
    );

/// One-shot navigation handoff into Insights (e.g. from Home daily bars).
@immutable
class InsightsRequest {
  const InsightsRequest({required this.section, this.month, this.currency});

  final int section;
  final DateTime? month;
  final String? currency;
}

class InsightsSectionRequestController extends Notifier<InsightsRequest?> {
  @override
  InsightsRequest? build() => null;

  void open(InsightsRequest request) => state = request;

  void clear() => state = null;
}

final insightsSectionRequestProvider =
    NotifierProvider<InsightsSectionRequestController, InsightsRequest?>(
      InsightsSectionRequestController.new,
    );
