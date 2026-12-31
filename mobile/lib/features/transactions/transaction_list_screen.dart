import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:timezone/timezone.dart' as tz;

import '../../core/api.dart';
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
  static const _pageSize = 20;
  final _rowKeys = <String, GlobalKey>{};
  final _scroll = _LedgerScrollController();
  final _search = TextEditingController();
  final List<TransactionItem> _items = [];
  List<_DayGroup> _groups = const [];
  int _generation = 0;
  bool _loading = true;
  bool _loadingMore = false;
  bool _refreshPending = false;
  String? _error;
  int _page = 1;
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
      if (_scroll.position.extentAfter < 280) _loadMore();
    });
    ref.listenManual(ledgerRefreshProvider, (_, _) {
      _backgroundRefresh();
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
    _generation++;
    _loadingMore = false;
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

  DateTime get _ledgerNow => tz.TZDateTime.now(ref.read(ledgerZoneProvider));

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
    final ids = _items.map((item) => item.id).toSet();
    _rowKeys.removeWhere((id, _) => !ids.contains(id));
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

  Future<TransactionPage> _fetch({int page = 1, int limit = _pageSize}) => ref
      .read(repositoryProvider)
      .transactions(
        page: page,
        limit: limit,
        keyword: _search.text.trim(),
        type: _type,
        source: _source,
        categoryId: _uncategorized ? null : _categoryId,
        uncategorized: _uncategorized ? true : null,
        currency: _currency,
        dateFrom: _dates == null ? null : _date(_dates!.start),
        dateTo: _dates == null ? null : _date(_dates!.end),
      );

  // Read through the requested page without publishing intermediate pages.
  // The API caps each read at 100. Retry once if the ledger moves between reads.
  Future<TransactionPage?> _readThrough(int target, int generation) async {
    if (target == 1) return _fetch();
    final count = target * _pageSize;
    final limit = count.clamp(1, 100);
    for (var attempt = 0; attempt < 2; attempt++) {
      final first = await _fetch(limit: limit);
      if (!mounted || generation != _generation) return null;
      final items = [...first.items];
      final total = first.pagination.total;
      final wanted = count.clamp(0, total);
      for (
        var page = 2;
        items.length < wanted && page <= first.pagination.totalPages;
        page++
      ) {
        final next = await _fetch(page: page, limit: limit);
        if (!mounted || generation != _generation) return null;
        if (!_sameLedger(next, total, first.totals)) break;
        items.addAll(next.items);
      }
      if (items.length >= wanted &&
          items.map((item) => item.id).toSet().length == items.length) {
        final pages = (total / _pageSize).ceil();
        return TransactionPage(
          items: items.take(wanted).toList(),
          pagination: Pagination(
            page: target.clamp(1, pages < 1 ? 1 : pages),
            limit: _pageSize,
            total: total,
            totalPages: pages,
          ),
          totals: first.totals,
        );
      }
    }
    return null;
  }

  void _replace(TransactionPage result, {required bool preservePosition}) {
    if (preservePosition && _scroll.hasClients && _scroll.offset > 0) {
      _keepVisibleRow(result.items);
    }
    setState(() {
      _items
        ..clear()
        ..addAll(result.items);
      _regroup();
      _page = result.pagination.page;
      _totalPages = result.pagination.totalPages;
      _total = result.pagination.total;
      _totals = result.totals;
    });
    ref.invalidate(statisticsProvider('${monthKey(_ledgerNow)}|CNY'));
  }

  // Row heights and day headers vary with text scale and language.
  void _keepVisibleRow(List<TransactionItem> next) {
    final ids = next.map((item) => item.id).toSet();
    final generation = _generation;
    final offset = _scroll.offset;
    final height = _scroll.position.viewportDimension;
    for (final item in _items.reversed) {
      final key = _rowKeys[item.id];
      if (key == null || !ids.contains(item.id)) continue;
      double? top() {
        final row = key.currentContext?.findRenderObject() as RenderBox?;
        if (row == null) return null;
        return row
            .localToGlobal(
              Offset.zero,
              ancestor: RenderAbstractViewport.of(row),
            )
            .dy;
      }

      final before = top();
      if (before == null || before < 0 || before >= height) {
        continue;
      }
      _scroll.anchor = () {
        if (!mounted || generation != _generation) return null;
        final after = top();
        return after == null ? null : offset + after - before;
      };
      return;
    }
  }

  void _backgroundRefresh() {
    if (_loading || _loadingMore) {
      _refreshPending = true;
    } else {
      _refresh(throughPage: _page);
    }
  }

  Future<void> _refresh({int? throughPage}) async {
    _refreshPending = false;
    final generation = ++_generation;
    final target = throughPage ?? 1;
    setState(() {
      _loading = true;
      _loadingMore = false;
      _error = null;
    });
    try {
      final result = await _readThrough(target, generation);
      if (!mounted ||
          generation != _generation ||
          result == null ||
          _refreshPending) {
        return;
      }
      _replace(result, preservePosition: throughPage != null);
    } on ApiException catch (error) {
      if (!mounted || generation != _generation) return;
      if (_items.isEmpty) {
        setState(() => _error = error.message);
      } else {
        context.showMessage(error.message);
      }
    } finally {
      if (mounted && generation == _generation) {
        setState(() => _loading = false);
        if (_refreshPending) _refresh(throughPage: throughPage);
      }
    }
  }

  Future<void> _openTransaction(TransactionItem item) async {
    await context.push('/transactions/${item.id}', extra: item);
    if (mounted) _backgroundRefresh();
  }

  Future<void> _loadMore() async {
    if (_loading ||
        _loadingMore ||
        _page >= _totalPages ||
        (_searchDebounce?.isActive ?? false)) {
      return;
    }
    final generation = _generation;
    setState(() => _loadingMore = true);
    try {
      final result = await _fetch(page: _page + 1);
      if (!mounted || generation != _generation) return;
      if (_refreshPending || !_sameLedger(result, _total, _totals)) {
        _refreshPending = false;
        final updated = await _readThrough(_page + 1, generation);
        if (mounted &&
            generation == _generation &&
            updated != null &&
            !_refreshPending) {
          _replace(updated, preservePosition: true);
        }
        return;
      }
      final shown = {for (final item in _items) item.id};
      setState(() {
        _items.addAll(result.items.where((item) => shown.add(item.id)));
        _regroup();
        _page = result.pagination.page;
        _totalPages = result.pagination.totalPages;
        _totals = result.totals;
      });
    } on ApiException catch (error) {
      if (mounted && generation == _generation) {
        context.showMessage(error.message);
      }
    } finally {
      if (mounted && generation == _generation) {
        if (_refreshPending) {
          _refresh(throughPage: _page + 1);
        } else {
          setState(() => _loadingMore = false);
        }
      }
    }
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

// Correct during layout so the shifted rows are never painted for a frame.
class _LedgerScrollController extends ScrollController {
  double? Function()? anchor;

  @override
  ScrollPosition createScrollPosition(
    ScrollPhysics physics,
    ScrollContext context,
    ScrollPosition? oldPosition,
  ) => _LedgerPosition(
    controller: this,
    physics: physics,
    context: context,
    oldPosition: oldPosition,
  );
}

class _LedgerPosition extends ScrollPositionWithSingleContext {
  _LedgerPosition({
    required this.controller,
    required super.physics,
    required super.context,
    super.oldPosition,
  });

  final _LedgerScrollController controller;

  @override
  bool applyContentDimensions(double minScrollExtent, double maxScrollExtent) {
    final target = controller.anchor?.call()?.clamp(
      minScrollExtent,
      maxScrollExtent,
    );
    controller.anchor = null;
    if (target != null && target != pixels) {
      correctPixels(target);
      return false;
    }
    return super.applyContentDimensions(minScrollExtent, maxScrollExtent);
  }
}

bool _sameLedger(
  TransactionPage page,
  int total,
  List<TransactionCurrencyTotal>? totals,
) {
  final current = page.totals;
  if (page.pagination.total != total) return false;
  if (current == null || totals == null) return current == totals;
  (String, int, int, int, int) amounts(TransactionCurrencyTotal entry) => (
    entry.currency,
    entry.expenseMinor,
    entry.refundMinor,
    entry.incomeMinor,
    entry.transferMinor,
  );
  return listEquals(
    current.map(amounts).toList(),
    totals.map(amounts).toList(),
  );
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
