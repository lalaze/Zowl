import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:timezone/data/latest_all.dart' as zones;
import 'package:timezone/timezone.dart' as tz;

import '../../core/api.dart';
import '../../core/formatters.dart';
import '../../core/l10n.dart';
import '../../core/providers.dart';
import '../../core/recurring_expenses.dart';
import '../../core/repository.dart';
import '../../core/theme.dart';
import '../common/category_visuals.dart';
import '../common/feedback.dart';
import '../common/owl_motion.dart';
import '../common/page_states.dart';
import '../common/sky.dart';
import '../common/ze_controls.dart';
import '../common/ze_labels.dart';
import '../common/ze_surfaces.dart';

part 'expense_editor.dart';
part 'pending_card.dart';

final _ledgerZone = Provider((ref) {
  if (tz.timeZoneDatabase.locations.isEmpty) zones.initializeTimeZones();
  final name = ref.watch(authControllerProvider).value?.timezone;
  return tz.timeZoneDatabase.locations[name] ?? tz.UTC;
});

typedef _Mutation = Future<void> Function(ZowlRepository);

class RecurringScreen extends ConsumerStatefulWidget {
  const RecurringScreen({super.key});

  @override
  ConsumerState<RecurringScreen> createState() => _RecurringScreenState();
}

class _RecurringScreenState extends ConsumerState<RecurringScreen> {
  bool _busy = false;

  Future<void> _refresh() async {
    refreshLedger(ref);
    try {
      final userId = ref.read(authControllerProvider).value?.id;
      if (userId != null) {
        await ref.read(accountExpensesProvider(userId).future);
      }
    } catch (_) {
      // The provider exposes the error and retry action in the page.
    }
  }

  Future<void> _run(_Mutation action) async {
    if (_busy) return;
    setState(() => _busy = true);
    final container = ProviderScope.containerOf(context, listen: false);
    try {
      await action(ref.read(repositoryProvider));
      if (!mounted) return refreshLedgerIn(container);
      await _refresh();
    } on ApiException catch (error) {
      if (!mounted) {
        if (error.statusCode == 409) refreshLedgerIn(container);
        return;
      }
      context.showMessage(error.message);
      if (error.statusCode == 409) await _refresh();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _edit([ExpenseRule? rule]) {
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => _ExpenseEditor(rule: rule),
    );
  }

  Future<void> _delete(ExpenseRule rule) async {
    final approved = await confirmDialog(
      context,
      title: tr('Delete ${rule.name}?', '删除「${rule.name}」？'),
      message: tr(
        'Pending entries will be removed. Posted transactions will stay.',
        '待确认记录会一并删除，已入账的交易会保留。',
      ),
      confirmLabel: tr('Delete', '删除'),
    );
    if (approved && mounted) await _run((repo) => repo.deleteExpenseRule(rule));
  }

  @override
  Widget build(BuildContext context) {
    final page = watchRecurringExpenses(ref);
    final data = page.value;
    final disabled = _busy || page.isLoading;
    return Scaffold(
      body: RefreshIndicator(
        edgeOffset: skyBarExtent(context),
        onRefresh: _refresh,
        child: SkyScrollScope(
          child: CustomScrollView(
            physics: const AlwaysScrollableScrollPhysics(),
            slivers: [
              ...skyStripSlivers(
                title: tr('Fixed expenses', '固定支出'),
                actions: [
                  IconButton(
                    tooltip: tr('Add fixed expense', '新增固定支出'),
                    icon: const Icon(Icons.add_rounded),
                    onPressed: disabled ? null : _edit,
                  ),
                ],
              ),
              SliverPadding(
                padding: EdgeInsets.fromLTRB(
                  24,
                  6,
                  24,
                  MediaQuery.paddingOf(context).bottom + 28,
                ),
                sliver: SliverToBoxAdapter(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      if (page.hasError)
                        ErrorView(error: page.error!, onRetry: _refresh),
                      if (data == null && page.isLoading) const OwlLoading(),
                      if (data != null &&
                          data.pending.isEmpty &&
                          data.rules.isEmpty)
                        EmptyView(
                          message: tr('No fixed expenses yet', '还没有固定支出'),
                          subtitle: tr(
                            'Add rent, memberships or utilities. Each one waits here for you when it is due.',
                            '把房租、会员费、水电费加进来，到期会在这里等你确认。',
                          ),
                          action: ZePrimaryButton(
                            label: tr('Add fixed expense', '新增固定支出'),
                            onPressed: disabled ? null : _edit,
                          ),
                        )
                      else if (data != null) ...[
                        ZeSectionHeader(
                          title: tr('Awaiting confirmation', '待确认'),
                          trailing: data.pending.isEmpty
                              ? null
                              : ZeBadge(
                                  label: '${data.pending.length}',
                                  tone: ZeTone.warn,
                                ),
                        ),
                        const SizedBox(height: 12),
                        if (data.pending.isEmpty)
                          Text(
                            tr('Nothing due today', '暂无待确认支出'),
                            style: Theme.of(context).textTheme.bodySmall,
                          ),
                        for (final item in data.pending)
                          _PendingCard(
                            key: ValueKey(item.id),
                            item: item,
                            run: disabled ? null : _run,
                          ),
                        const SizedBox(height: 24),
                        ZeSectionHeader(
                          title: tr('Expense list', '支出清单'),
                          trailing: ZeBadge(label: '${data.rules.length}'),
                        ),
                        ZeGroup(
                          children: [
                            for (final rule in data.rules)
                              _RuleRow(
                                key: ValueKey(rule.id),
                                rule: rule,
                                run: disabled ? null : _run,
                                onEdit: () => _edit(rule),
                                onDelete: () => _delete(rule),
                              ),
                          ],
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

enum _Choice { edit, pause, delete }

class _RuleRow extends StatefulWidget {
  const _RuleRow({
    super.key,
    required this.rule,
    required this.run,
    required this.onEdit,
    required this.onDelete,
  });
  final ExpenseRule rule;
  final ValueChanged<_Mutation>? run;
  final VoidCallback onEdit;
  final VoidCallback onDelete;

  @override
  State<_RuleRow> createState() => _RuleRowState();
}

class _RuleRowState extends State<_RuleRow> {
  bool _earlier = false;

  Widget _period(BuildContext context, SettledExpense period) {
    final status = switch (period.status) {
      Settlement.posted => tr('Posted', '已入账'),
      Settlement.linked => tr('Linked', '已关联'),
      Settlement.autoLinked => tr('Auto-linked', '已自动关联'),
      Settlement.skipped => tr('Skipped', '已跳过'),
      Settlement.unknown => tr('Settled', '已处理'),
    };
    return Row(
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                '${period.dueDate} · $status',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              if (period.transactionVoided)
                Text(
                  tr('Transaction deleted', '账目已删除'),
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
            ],
          ),
        ),
        if (period.status
            case Settlement.linked ||
                Settlement.autoLinked ||
                Settlement.skipped)
          TextButton(
            // Ends on the page margin, under the amounts and badges above.
            style: TextButton.styleFrom(
              padding: const EdgeInsets.only(left: 16),
              alignment: AlignmentDirectional.centerEnd,
            ),
            onPressed: widget.run == null
                ? null
                : () => widget.run!((repo) => repo.reopenExpense(period)),
            child: Text(tr('Undo', '撤销')),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final rule = widget.rule;
    final paused = rule.pausedAt != null;
    final repeat = rule.monthOfYear == null
        ? tr('Monthly', '每月')
        : tr('Yearly', '每年');
    final next = paused
        ? tr('Paused', '已暂停')
        : tr('Next due ${rule.nextDueDate}', '下次到期 ${rule.nextDueDate}');
    final amount = rule.amountMinor == null
        ? tr('Varies', '金额不定')
        : formatMoneyWithSymbol(rule.amountMinor!);
    final theme = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('${rule.name} · $amount', style: theme.titleMedium),
                    const SizedBox(height: 4),
                    Text('$repeat · $next', style: theme.bodySmall),
                  ],
                ),
              ),
              PopupMenuButton<_Choice>(
                enabled: widget.run != null,
                tooltip: tr('Manage ${rule.name}', '管理${rule.name}'),
                // The glyph's own blank space would leave it short of the edge.
                child: Semantics(
                  button: true,
                  enabled: widget.run != null,
                  child: SizedBox.square(
                    dimension: 48,
                    child: Align(
                      alignment: AlignmentDirectional.centerEnd,
                      child: Transform.translate(
                        offset: const Offset(4, 0),
                        child: const Icon(Icons.more_horiz_rounded),
                      ),
                    ),
                  ),
                ),
                onSelected: (choice) {
                  switch (choice) {
                    case _Choice.edit:
                      widget.onEdit();
                    case _Choice.pause:
                      widget.run?.call(
                        (repo) => repo.setExpensePaused(rule, !paused),
                      );
                    case _Choice.delete:
                      widget.onDelete();
                  }
                },
                itemBuilder: (_) => [
                  PopupMenuItem(
                    value: _Choice.edit,
                    child: Text(tr('Edit', '编辑')),
                  ),
                  PopupMenuItem(
                    value: _Choice.pause,
                    child: Text(
                      paused ? tr('Resume', '恢复') : tr('Pause', '暂停'),
                    ),
                  ),
                  PopupMenuItem(
                    value: _Choice.delete,
                    child: Text(
                      tr('Delete', '删除'),
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
          if (rule.settled.isNotEmpty) ...[
            const SizedBox(height: 6),
            _period(context, rule.settled.first),
          ],
          if (rule.settled.length > 1)
            ExpansionTile(
              tilePadding: EdgeInsets.zero,
              shape: const Border(),
              visualDensity: VisualDensity.compact,
              trailing: Transform.translate(
                offset: const Offset(6, 0),
                child: AnimatedRotation(
                  turns: _earlier ? 0.5 : 0,
                  duration: const Duration(milliseconds: 200),
                  child: Icon(
                    Icons.expand_more_rounded,
                    color: context.ze.faint,
                  ),
                ),
              ),
              onExpansionChanged: (open) => setState(() => _earlier = open),
              title: Text(
                tr('Earlier periods', '更早的记录'),
                style: theme.bodyMedium,
              ),
              children: [
                for (final item in rule.settled.skip(1)) _period(context, item),
              ],
            ),
        ],
      ),
    );
  }
}
