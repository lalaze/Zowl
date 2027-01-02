import 'dart:async';

import 'package:flutter/foundation.dart' show listEquals;
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:timezone/timezone.dart' as tz;

import '../../core/api.dart';
import '../../core/day_time.dart';
import '../../core/formatters.dart';
import '../../core/l10n.dart';
import '../../core/models.dart';
import '../../core/providers.dart';
import '../../core/theme.dart';
import '../common/category_visuals.dart';
import '../common/feedback.dart';
import '../common/owl_motion.dart';
import '../common/page_states.dart';
import '../common/sky.dart';
import '../common/ze_controls.dart';
import '../common/ze_labels.dart';
import '../common/ze_surfaces.dart';
import 'transaction_row.dart';

part 'transaction_list_filters.dart';
part 'transaction_list_view.dart';

class TransactionListScreen extends ConsumerStatefulWidget {
  const TransactionListScreen({super.key});
  @override
  ConsumerState<TransactionListScreen> createState() =>
      _TransactionListScreenState();
}

class _TransactionListScreenState extends ConsumerState<TransactionListScreen> {
  final _scroll = ScrollController();
  final _search = TextEditingController();
  final List<TransactionItem> _items = [];
  List<_DayGroup> _groups = const [];
  int _generation = 0;
  bool _loading = true;
  bool _loadingMore = false;
  String? _error;
  bool _refreshPending = false;
  bool _refreshAtTop = false;
  bool _pageShifted = false;
  TransactionPage? _lastPage;
  String? _openedId;
  int get _page => _lastPage?.pagination.page ?? 1;
  int _totalPages = 1;
  int _total = 0;
  List<TransactionCurrencyTotal>? _totals;
  bool _searching = false;
  Timer? _searchDebounce;
  String? _type;
  String? _source;
  String? _categoryId;
  bool _uncategorized = false;
  String? _currency;
  DateTimeRange? _dates;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      if (_loading || _loadingMore || _searchDebounce?.isActive == true) return;
      if (_refreshAtTop && _scroll.offset <= 0) {
        _refresh();
      } else if (_scroll.position.extentAfter < 280 && _page < _totalPages) {
        _refresh(more: true);
      }
    });
    ref.listenManual(ledgerRefreshProvider, (_, _) {
      _backgroundRefresh();
      final id = _openedId;
      if (id != null) _refreshItem(id);
    });
    Future.microtask(() {
      final pending = ref.read(activityFilterRequestProvider);
      if (pending != null) {
        _applyFilterRequest(pending);
      } else {
        _refresh();
      }
    });
  }

  void _applyFilterRequest(ActivityFilterRequest request) {
    ref.read(activityFilterRequestProvider.notifier).clear();
    _searchDebounce?.cancel();
    _search.clear();
    setState(() {
      _searching = false;
      _type = request.type;
      _source = request.source;
      _categoryId = request.uncategorized ? null : request.categoryId;
      _uncategorized = request.uncategorized;
      _currency = request.currency;
      _dates = request.dates;
    });
    if (_scroll.hasClients) _scroll.jumpTo(0);
    _refresh();
  }

  void _onSearchChanged(String _) {
    _searchDebounce?.cancel();
    _searchDebounce = Timer(const Duration(milliseconds: 350), () {
      if (mounted) _refresh();
    });
  }

  void _update(VoidCallback mutation) => setState(mutation);

  @override
  void dispose() {
    _searchDebounce?.cancel();
    _scroll.dispose();
    _search.dispose();
    super.dispose();
  }

  String _date(DateTime value) => value.toIso8601String().substring(0, 10);

  Future<void> _setQuickType(String? type) async {
    setState(() => _type = type);
    await _refresh();
  }

  DateTime get _ledgerNow => ledgerNow(ref.read(ledgerZoneProvider));

  void _regroup() {
    final zone = ref.read(ledgerZoneProvider);
    final groups = <String, List<TransactionItem>>{};
    final dayFormat = DateFormat('yyyy-MM-dd');
    for (final item in _items) {
      final parsed = DateTime.tryParse(item.transactionTime);
      final key = parsed == null
          ? item.transactionTime
          : dayFormat.format(tz.TZDateTime.from(parsed, zone));
      groups.putIfAbsent(key, () => []).add(item);
    }
    final dayCurrency = _currency ?? 'CNY';
    _groups = [
      for (final entry in groups.entries)
        _DayGroup(
          key: entry.key,
          items: entry.value,
          currency: dayCurrency,
          // Net movement for the day in the active currency (CNY by default);
          // transfers move money between the user's own accounts, so they are left out.
          netMinor: entry.value
              .where(
                (item) =>
                    item.currency == dayCurrency && item.type != 'transfer',
              )
              .fold<int>(
                0,
                (sum, item) => isIncoming(item.type)
                    ? sum + item.amountMinor
                    : sum - item.amountMinor,
              ),
        ),
    ];
  }

  Future<TransactionPage> _fetch({int page = 1}) => ref
      .read(repositoryProvider)
      .transactions(
        page: page,
        keyword: _search.text.trim(),
        type: _type,
        source: _source,
        categoryId: _uncategorized ? null : _categoryId,
        uncategorized: _uncategorized ? true : null,
        currency: _currency,
        dateFrom: _dates == null ? null : _date(_dates!.start),
        dateTo: _dates == null ? null : _date(_dates!.end),
      );

  void _backgroundRefresh() {
    if (_loading || _loadingMore) {
      _refreshPending = true;
    } else {
      _refresh(background: true);
    }
  }

  Future<void> _refresh({bool more = false, bool background = false}) async {
    final generation = ++_generation;
    _refreshPending = false;
    setState(() {
      _loading = !more;
      _loadingMore = more;
      _error = null;
    });
    try {
      final result = await _fetch(page: more ? _page + 1 : 1);
      if (!mounted || generation != _generation) return;
      TransactionPage? overlap;
      if (more &&
          (_pageShifted ||
              !_sameLedger(result, _lastPage!) ||
              _containsLoadedId(result))) {
        // A void or timestamp move can shift unseen payments onto the previous page.
        _refreshPending = false;
        overlap = await _fetch(page: _page);
        if (!mounted || generation != _generation) return;
      }
      final summary = overlap ?? result;
      setState(() {
        _totalPages = summary.pagination.totalPages;
        _total = summary.pagination.total;
        _totals = summary.totals;
        if (background && _scroll.hasClients && _scroll.offset > 0) {
          _refreshAtTop = true;
          return;
        }
        if (more) {
          final shown = _items.map((item) => item.id).toSet();
          final previous = overlap?.items ?? const <TransactionItem>[];
          final boundary = previous.lastIndexWhere(
            (item) => shown.contains(item.id),
          );
          _items.addAll(
            [
              ...previous.skip(boundary + 1),
              ...result.items,
            ].where((item) => shown.add(item.id)),
          );
          _refreshAtTop |= overlap != null;
          _pageShifted = false;
        } else {
          _items
            ..clear()
            ..addAll(result.items);
          _refreshAtTop = false;
          _pageShifted = false;
        }
        _lastPage = result;
        _regroup();
      });
      if (!more || overlap != null) {
        ref.invalidate(
          statisticsProvider((
            ref.read(currentAccount),
            '${monthKey(_ledgerNow)}|CNY',
          )),
        );
      }
    } on ApiException catch (error) {
      if (!mounted || generation != _generation) return;
      if (_items.isEmpty) {
        setState(() => _error = error.message);
      } else {
        context.showMessage(error.message);
      }
    } finally {
      if (mounted && generation == _generation) {
        setState(() => _loading = _loadingMore = false);
        if (_refreshPending) _backgroundRefresh();
      }
    }
  }

  Future<void> _openTransaction(TransactionItem item) async {
    _openedId = item.id;
    await context.push('/transactions/${item.id}', extra: item);
    _openedId = null;
  }

  bool _matchesFilters(TransactionItem item) {
    if (_type != null && item.type != _type) return false;
    if (_source != null && item.source != _source) return false;
    if (_currency != null && item.currency != _currency) return false;
    if (_uncategorized && item.categoryId != null) return false;
    if (_categoryId != null && item.categoryId != _categoryId) return false;
    final dates = _dates;
    if (dates != null) {
      final local = tz.TZDateTime.from(
        DateTime.parse(item.transactionTime),
        ref.read(ledgerZoneProvider),
      );
      final day = DateTime(local.year, local.month, local.day);
      if (day.isBefore(dates.start) || day.isAfter(dates.end)) return false;
    }
    final keyword = _search.text.trim().toLowerCase();
    return keyword.isEmpty ||
        (item.merchantName ?? '').toLowerCase().contains(keyword) ||
        (item.description ?? '').toLowerCase().contains(keyword);
  }

  bool _containsLoadedId(TransactionPage page) {
    final shown = _items.map((item) => item.id).toSet();
    return page.items.any((item) => shown.contains(item.id));
  }

  Future<void> _refreshItem(String id) async {
    final revision = ref.read(ledgerRefreshProvider);
    TransactionItem? updated;
    try {
      updated = await ref.read(repositoryProvider).transaction(id);
    } on ApiException catch (error) {
      if (error.statusCode != 404) {
        if (mounted) context.showMessage(error.message);
        return;
      }
    }
    if (!mounted || revision != ref.read(ledgerRefreshProvider)) return;
    final index = _items.indexWhere((item) => item.id == id);
    if (index < 0) return;
    final previous = _items.removeAt(index);
    if (updated != null && _matchesFilters(updated)) {
      var position = index;
      if (updated.transactionTime != previous.transactionTime) {
        final time = DateTime.parse(updated.transactionTime);
        position = _items.indexWhere((row) {
          final order = DateTime.parse(row.transactionTime).compareTo(time);
          return order < 0 || (order == 0 && row.id.compareTo(id) < 0);
        });
      }
      if (position < 0 && _page < _totalPages) {
        // The amended payment now belongs to a later, unloaded page; let that
        // page bring it in order and repair the page boundary on the next fetch.
        _pageShifted = true;
        _refreshAtTop = true;
      } else {
        _items.insert(position < 0 ? _items.length : position, updated);
      }
    } else if (_page < _totalPages) {
      _pageShifted = true;
    }
    setState(_regroup);
  }

  @override
  Widget build(BuildContext context) {
    // Captures post in the background; reload when the app comes back to the foreground.
    ref.listen(foregroundRefreshProvider, (_, _) => _backgroundRefresh());
    ref.listen(ledgerZoneProvider, (_, _) => setState(_regroup));
    ref.listen(activityFilterRequestProvider, (_, next) {
      if (next != null) _applyFilterRequest(next);
    });
    return _buildTransactionList(context);
  }
}

bool _sameLedger(TransactionPage a, TransactionPage b) {
  List<Record>? amounts(TransactionPage page) => page.totals?.map((t) {
    return (
      t.currency,
      t.expenseMinor,
      t.refundMinor,
      t.incomeMinor,
      t.transferMinor,
    );
  }).toList();
  return a.pagination.total == b.pagination.total &&
      listEquals(amounts(a), amounts(b));
}

class _DayGroup {
  const _DayGroup({
    required this.key,
    required this.items,
    required this.currency,
    required this.netMinor,
  });

  /// The local `yyyy-MM-dd` day, or the raw time when it does not parse.
  final String key;

  // Worked out on every build so the header follows the UI language.
  String label(DateTime now) {
    final day = DateTime.tryParse(key);
    return day == null ? key : formatDayLabel(day, now: now);
  }

  final List<TransactionItem> items;
  final String currency;
  final int netMinor;
}
