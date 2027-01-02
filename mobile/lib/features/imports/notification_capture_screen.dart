import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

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
import '../common/ze_labels.dart';
import '../common/ze_rows.dart';
import '../common/ze_surfaces.dart';

part 'notification_capture_card.dart';
part 'notification_capture_editor.dart';
part 'notification_capture_sections.dart';

class NotificationCaptureScreen extends ConsumerStatefulWidget {
  const NotificationCaptureScreen({super.key});

  @override
  ConsumerState<NotificationCaptureScreen> createState() =>
      _NotificationCaptureScreenState();
}

class _NotificationCaptureScreenState
    extends ConsumerState<NotificationCaptureScreen> {
  final _busyIds = <String>{};
  final _selected = <String>{};
  int _page = 1;
  bool _batchBusy = false;
  bool _batchMode = false;
  bool _privacyExpanded = false;

  Future<void> _refresh() async {
    refreshLedger(ref);
    final account = ref.read(currentAccount);
    NotificationCapturePage page;
    try {
      page = await ref.read(
        (_page == 1
                ? notificationCapturePageProvider(account)
                : notificationCapturePagesProvider((account, _page)))
            .future,
      );
    } catch (_) {
      return;
    }
    if (!mounted) return;
    setState(() {
      _selected.clear();
      _batchMode = false;
      if (_page > page.pagination.totalPages) {
        _page = page.pagination.totalPages;
      }
    });
  }

  Future<void> _runItemAction({
    String? itemId,
    required Future<void> Function() action,
    required String Function() resultMessage,
    bool refreshOnError = false,
    bool messageBeforeErrorRefresh = false,
  }) async {
    setState(() {
      if (itemId == null) {
        _batchBusy = true;
      } else {
        _busyIds.add(itemId);
      }
    });
    final container = ProviderScope.containerOf(context, listen: false);
    try {
      await action();
      if (!mounted) return refreshLedgerIn(container);
      await _refresh();
      if (mounted) context.showMessage(resultMessage());
    } on ApiException catch (error) {
      if (!mounted) {
        if (refreshOnError) refreshLedgerIn(container);
        return;
      }
      if (refreshOnError && !messageBeforeErrorRefresh) {
        await _refresh();
      }
      if (mounted) context.showMessage(error.message);
      if (refreshOnError && messageBeforeErrorRefresh) {
        await _refresh();
      }
    } finally {
      if (mounted) {
        setState(() {
          if (itemId == null) {
            _batchBusy = false;
          } else {
            _busyIds.remove(itemId);
          }
        });
      }
    }
  }

  Future<void> _confirmSelected(List<NotificationCaptureItem> items) async {
    final selected = items
        .where(
          (item) =>
              _selected.contains(item.id) && item.duplicateStatus == 'unique',
        )
        .toList();
    if (selected.isEmpty || _batchBusy) return;
    final zone = ref.read(ledgerZoneProvider);
    final approved = await confirmDialog(
      context,
      title: tr(
        'Post ${selected.length} reviewed transactions?',
        '将 ${selected.length} 笔已核对的交易入账？',
      ),
      content: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final (index, item) in selected.indexed) ...[
            if (index > 0) const Divider(height: 21),
            DialogPayment(
              name: item.merchantName ?? _platformText(item.platform),
              time: formatDateTime(item.transactionTime, zone: zone),
              amount: formatMoneyWithSymbol(item.amountMinor, item.currency),
            ),
          ],
        ],
      ),
      message: tr(
        'If any transaction changes or needs duplicate review, the entire batch stays unposted.',
        '只要有一笔发生变化或需要核对重复，整批都不会入账。',
      ),
      confirmLabel: tr('Confirm batch', '确认整批入账'),
    );
    if (!approved || !mounted) return;
    await _runItemAction(
      action: () =>
          ref.read(repositoryProvider).confirmNotificationCaptures(selected),
      resultMessage: () => tr('Batch posting confirmed', '已批量入账'),
      refreshOnError: true,
      messageBeforeErrorRefresh: true,
    );
  }

  Future<void> _confirm(
    NotificationCaptureItem item, {
    required String decision,
  }) async {
    if (_busyIds.contains(item.id) || _batchBusy) return;
    if (decision == 'post' && item.duplicateStatus == 'possible_duplicate') {
      TransactionItem? matched;
      if (item.duplicateTransactionId != null) {
        try {
          matched = await ref
              .read(repositoryProvider)
              .transaction(item.duplicateTransactionId!);
        } on ApiException {
          /* Link remains available for retry. */
        }
      }
      if (!mounted) return;
      final match = matched;
      final zone = ref.read(ledgerZoneProvider);
      final proceed =
          await showDialog<bool>(
            context: context,
            builder: (context) => AlertDialog(
              scrollable: true,
              title: Text(tr('This may already be recorded', '这笔可能已经记过')),
              content: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  DialogPayment(
                    label: tr('New', '本次'),
                    name: item.merchantName ?? _platformText(item.platform),
                    time: formatDateTime(item.transactionTime, zone: zone),
                    amount: formatMoneyWithSymbol(
                      item.amountMinor,
                      item.currency,
                    ),
                  ),
                  if (match != null) ...[
                    const Divider(height: 21),
                    DialogPayment(
                      label: tr('Existing', '已有'),
                      name: displayNameFor(match),
                      time: formatDateTime(match.transactionTime, zone: zone),
                      amount: formatMoneyWithSymbol(
                        match.amountMinor,
                        match.currency,
                      ),
                    ),
                  ],
                  const SizedBox(height: 14),
                  Text(
                    tr(
                      'A bank debit and payment notice can describe the same purchase. Post only if these are separate transactions.',
                      '银行扣款通知和支付通知可能对应同一笔消费。只有确认是两笔不同的交易时才入账。',
                    ),
                  ),
                  if (item.duplicateTransactionId != null)
                    TextButton(
                      // The label starts with the text above it.
                      style: TextButton.styleFrom(
                        padding: EdgeInsets.zero,
                        minimumSize: const Size(44, 44),
                      ),
                      onPressed: () {
                        Navigator.pop(context, false);
                        this.context.push(
                          '/transactions/${item.duplicateTransactionId}',
                        );
                      },
                      child: Text(tr('View matching transaction', '查看匹配的交易')),
                    ),
                ],
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.pop(context, false),
                  child: Text(tr('Cancel', '取消')),
                ),
                FilledButton(
                  onPressed: () => Navigator.pop(context, true),
                  child: Text(tr('Post anyway', '仍然入账')),
                ),
              ],
            ),
          ) ??
          false;
      if (!proceed || !mounted) return;
    }
    String? outcome;
    await _runItemAction(
      itemId: item.id,
      action: () async {
        final result = await ref
            .read(repositoryProvider)
            .confirmNotificationCapture(
              item.id,
              version: item.confirmationVersion,
              linkTransactionId:
                  decision == 'post' && item.duplicateStatus == 'duplicate'
                  ? item.duplicateTransactionId
                  : null,
              decision: decision,
              assessmentDigest:
                  decision == 'post' &&
                      item.duplicateStatus == 'possible_duplicate'
                  ? item.duplicateAssessmentDigest
                  : null,
            );
        outcome = result['outcome']?['outcome'] as String?;
      },
      resultMessage: () => switch (outcome) {
        'duplicate' => tr(
          'Linked to existing transaction; no new posting',
          '已关联到已有交易，未重复入账',
        ),
        'skipped' => tr('Skipped', '已跳过'),
        'posted' => tr('Posting confirmed', '已确认入账'),
        _ => tr('Review updated', '已更新核对结果'),
      },
      refreshOnError: true,
    );
  }

  Future<void> _edit(
    NotificationCaptureItem item,
    List<Category> categories,
  ) async {
    final message = await showModalBottomSheet<String>(
      context: context,
      useRootNavigator: true,
      isScrollControlled: true,
      builder: (_) => _EditCaptureSheet(item: item, categories: categories),
    );
    if (message == null || !mounted) return;
    await _refresh();
    if (mounted) context.showMessage(message);
  }

  Future<void> _quickAddMerchant(NotificationCaptureItem item) async {
    final message = await showDialog<String>(
      context: context,
      builder: (_) => _MerchantQuickConfirmDialog(
        post: (merchantName) => ref
            .read(repositoryProvider)
            .quickConfirmNotificationCapture(
              item.id,
              version: item.confirmationVersion,
              merchantName: merchantName,
            ),
      ),
    );
    if (message == null || !mounted) return;
    await _refresh();
    if (mounted) context.showMessage(message);
  }

  @override
  Widget build(BuildContext context) {
    final account = ref.watch(currentAccount);
    final pageProvider = _page == 1
        ? notificationCapturePageProvider(account)
        : notificationCapturePagesProvider((account, _page));
    ref.listen(pageProvider, (_, next) {
      final items = next.value?.items;
      if (items == null) return;
      final nextUnique = {
        for (final item in items)
          if (item.duplicateStatus == 'unique') item.id,
      };
      final staleSelected = _selected.any((id) => !nextUnique.contains(id));
      final shouldExitBatch = _batchMode && nextUnique.isEmpty;
      if (staleSelected || shouldExitBatch) {
        setState(() {
          _selected.removeWhere((id) => !nextUnique.contains(id));
          if (shouldExitBatch) _batchMode = false;
        });
      }
    });
    final page = ref.watch(pageProvider);
    final jobs = ref.watch(recognitionJobsProvider(account));
    final due = watchDueExpenseCount(ref);
    final history = ref.watch(notificationHistoryProvider(account));
    final categories =
        ref.watch(categoriesProvider(account)).value ?? const <Category>[];
    final currentItems = page.value?.items ?? const <NotificationCaptureItem>[];
    final uniqueIds = [
      for (final item in currentItems)
        if (item.duplicateStatus == 'unique') item.id,
    ];
    final uniqueIdSet = uniqueIds.toSet();
    final selectedIds = [
      for (final id in _selected)
        if (uniqueIdSet.contains(id)) id,
    ];
    final activeBatchMode = _batchMode && uniqueIds.isNotEmpty;
    final allUniqueSelected =
        uniqueIds.isNotEmpty && selectedIds.length == uniqueIds.length;
    void toggleBatchMode() => setState(() {
      _batchMode = !activeBatchMode;
      if (!_batchMode) _selected.clear();
    });
    return Scaffold(
      body: Column(
        children: [
          Expanded(
            child: RefreshIndicator(
              edgeOffset: skyBarExtent(context),
              onRefresh: _refresh,
              child: SkyScrollScope(
                child: CustomScrollView(
                  physics: const AlwaysScrollableScrollPhysics(),
                  slivers: [
                    ...skyStripSlivers(
                      title: tr('Review inbox', '待核对'),
                      actions: [
                        if (uniqueIds.isNotEmpty || activeBatchMode)
                          IconButton(
                            tooltip: activeBatchMode
                                ? tr('Exit batch review', '退出批量核对')
                                : tr('Batch review', '批量核对'),
                            onPressed: _batchBusy ? null : toggleBatchMode,
                            icon: Icon(
                              activeBatchMode
                                  ? Icons.close_rounded
                                  : Icons.checklist_rounded,
                            ),
                          ),
                      ],
                    ),
                    SliverPadding(
                      padding: EdgeInsets.fromLTRB(
                        24,
                        6,
                        24,
                        activeBatchMode
                            ? 20
                            : MediaQuery.paddingOf(context).bottom + 28,
                      ),
                      sliver: SliverToBoxAdapter(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            _PrivacyBanner(
                              expanded: _privacyExpanded,
                              onToggle: () => setState(
                                () => _privacyExpanded = !_privacyExpanded,
                              ),
                            ),
                            const SizedBox(height: 12),
                            if (due > 0)
                              ZeGroup(
                                children: [
                                  ZeNavRow(
                                    icon: Icons.event_repeat_rounded,
                                    tone: ZeTone.warn,
                                    title: tr('Fixed expenses', '固定支出'),
                                    subtitle: tr(
                                      '$due awaiting confirmation',
                                      '$due 笔待确认',
                                    ),
                                    onTap: () => context.push('/recurring'),
                                  ),
                                ],
                              ),
                            _RecognitionJobsSection(
                              jobs: jobs,
                              pageLoading: page.isLoading,
                              onRetry: () => ref.invalidate(
                                recognitionJobsProvider(account),
                              ),
                              onOpenJob: (jobId) async {
                                await context.push(
                                  '/imports/screenshots/$jobId',
                                );
                                if (mounted) await _refresh();
                              },
                            ),
                            _CandidatesSection(
                              page: page,
                              categories: categories,
                              currentPage: _page,
                              batchMode: activeBatchMode,
                              batchBusy: _batchBusy,
                              busyIds: _busyIds,
                              selectedIds: _selected,
                              uniqueIdSet: uniqueIdSet,
                              onRetry: _refresh,
                              onToggleBatchMode: toggleBatchMode,
                              onEdit: (item) => _edit(item, categories),
                              onAddMerchant: _quickAddMerchant,
                              onPost: (item) =>
                                  _confirm(item, decision: 'post'),
                              onSkip: (item) =>
                                  _confirm(item, decision: 'skip'),
                              onToggleSelected: (id, checked) => setState(() {
                                if (checked) {
                                  _selected.add(id);
                                } else {
                                  _selected.remove(id);
                                }
                              }),
                              onPageChanged: (nextPage) => setState(() {
                                _page = nextPage;
                                _batchMode = false;
                                _selected.clear();
                              }),
                            ),
                            const SizedBox(height: 22),
                            _HistorySection(
                              history: history,
                              pageLoading: page.isLoading,
                              categories: categories,
                              onRetry: () => ref.invalidate(
                                notificationHistoryProvider(account),
                              ),
                              onOpenTransaction: (id) =>
                                  context.push('/transactions/$id'),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
          if (activeBatchMode)
            ZeBottomBar(
              child: Row(
                spacing: 10,
                children: [
                  OutlinedButton(
                    onPressed: _batchBusy || uniqueIds.isEmpty
                        ? null
                        : () => setState(() {
                            if (allUniqueSelected) {
                              _selected.clear();
                            } else {
                              _selected
                                ..clear()
                                ..addAll(uniqueIds);
                            }
                          }),
                    child: Text(
                      allUniqueSelected
                          ? tr('Clear', '取消全选')
                          : tr('Select all', '全选'),
                    ),
                  ),
                  Expanded(
                    child: FilledButton(
                      onPressed: _batchBusy || selectedIds.isEmpty
                          ? null
                          : () => _confirmSelected(currentItems),
                      // One line in large type too.
                      child: FittedBox(
                        fit: BoxFit.scaleDown,
                        child: Text(
                          selectedIds.isEmpty
                              ? tr('Select items to post', '选择要入账的交易')
                              : tr(
                                  'Review and post ${selectedIds.length} selected',
                                  '核对并入账选中的 ${selectedIds.length} 笔',
                                ),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _PrivacyBanner extends StatelessWidget {
  const _PrivacyBanner({required this.expanded, required this.onToggle});

  final bool expanded;
  final VoidCallback onToggle;

  @override
  Widget build(BuildContext context) {
    final t = context.ze;
    return InkWell(
      onTap: onToggle,
      borderRadius: BorderRadius.circular(14),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        decoration: BoxDecoration(
          color: t.well,
          borderRadius: BorderRadius.circular(14),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 1),
              child: Icon(Icons.privacy_tip_rounded, size: 15, color: t.income),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                expanded
                    ? tr(
                        'Review screenshots and captured payments here. Only structured transaction fields appear. Original page and notification text is never saved; skipping creates no transaction.',
                        '截图和采集到的支付都在这里核对。这里只显示结构化的交易字段，不会保存原始页面和通知正文；跳过不会产生交易。',
                      )
                    : tr(
                        'Structured fields only · Original page and notification text is never saved.',
                        '仅保留结构化字段 · 不会保存原始页面和通知正文。',
                      ),
                maxLines: expanded ? null : 1,
                overflow: expanded ? null : TextOverflow.ellipsis,
                style: Theme.of(
                  context,
                ).textTheme.bodySmall?.copyWith(fontSize: 12),
              ),
            ),
            const SizedBox(width: 4),
            Icon(
              expanded
                  ? Icons.keyboard_arrow_up_rounded
                  : Icons.keyboard_arrow_down_rounded,
              size: 16,
              color: t.faint,
            ),
          ],
        ),
      ),
    );
  }
}
