part of 'recurring_screen.dart';

class _PendingCard extends ConsumerStatefulWidget {
  const _PendingCard({super.key, required this.item, required this.run});
  final PendingExpense item;
  final ValueChanged<_Mutation>? run;

  @override
  ConsumerState<_PendingCard> createState() => _PendingCardState();
}

class _PendingCardState extends ConsumerState<_PendingCard> {
  final _form = GlobalKey<FormState>();
  String? _amount;
  String? _date;
  String? _category;

  Future<void> _pickDate() async {
    final now = tz.TZDateTime.now(ref.read(_ledgerZone));
    final today = DateTime(now.year, now.month, now.day);
    final chosen = DateTime.parse(_date ?? widget.item.dueDate);
    final date = await showDatePicker(
      context: context,
      // A phone clock behind the server's puts the due date after today.
      initialDate: chosen.isAfter(today) ? today : chosen,
      firstDate: DateTime(1900),
      currentDate: today,
      lastDate: today,
    );
    if (date != null && mounted) {
      setState(() => _date = DateFormat('yyyy-MM-dd').format(date));
    }
  }

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final run = widget.run;
    final date = _date ?? item.dueDate;
    final categoryId = _category ?? item.categoryId ?? '';
    final category = watchCategoryLookup(ref)[categoryId];
    final visual = category == null ? null : visualForCategory(category);
    final zone = ref.watch(_ledgerZone);
    final theme = Theme.of(context).textTheme;
    final post = run == null
        ? null
        : () {
            if (!_form.currentState!.validate()) return;
            final amount = _amount?.trim() ?? _decimal(item.amountMinor);
            run(
              (repo) => repo.postExpense(
                item,
                amount: amount,
                date: date,
                categoryId: categoryId.isEmpty ? null : categoryId,
              ),
            );
          };
    return ZeCard(
      margin: const EdgeInsets.only(bottom: 14),
      padding: const EdgeInsets.fromLTRB(16, 18, 16, 6),
      child: Form(
        key: _form,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                ZeIconTile(
                  icon: visual?.icon ?? Icons.event_repeat_rounded,
                  color: visual?.color,
                  tone: ZeTone.warn,
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(item.name, style: theme.titleMedium),
                      Text(
                        [
                          tr('Due ${item.dueDate}', '到期日 ${item.dueDate}'),
                          ?item.merchantName,
                        ].join(' · '),
                        style: theme.bodySmall,
                      ),
                    ],
                  ),
                ),
              ],
            ),
            if (item.matches.isNotEmpty) ...[
              const SizedBox(height: 14),
              Text(
                tr('This may already be in your ledger:', '账本里可能已经有这笔：'),
                style: theme.bodySmall,
              ),
              const SizedBox(height: 8),
              for (final match in item.matches)
                _MatchRow(
                  match: match,
                  zone: zone,
                  onLink: run == null
                      ? null
                      : () => run((repo) => repo.linkExpense(item, match)),
                ),
            ],
            const SizedBox(height: 14),
            _AmountField(
              key: ValueKey(item.amountMinor),
              initial: _amount ?? _decimal(item.amountMinor),
              onChanged: (value) => _amount = value,
            ),
            const SizedBox(height: 12),
            _CategoryField(
              id: categoryId,
              onChanged: (id) => setState(() => _category = id),
            ),
            const SizedBox(height: 12),
            Semantics(
              button: true,
              enabled: run != null,
              child: InkWell(
                onTap: run == null ? null : _pickDate,
                borderRadius: BorderRadius.circular(18),
                child: InputDecorator(
                  decoration: InputDecoration(labelText: tr('Date', '日期')),
                  child: Text(date, style: theme.bodyLarge),
                ),
              ),
            ),
            const SizedBox(height: 14),
            if (item.matches.isEmpty)
              FilledButton(
                onPressed: post,
                child: Text(tr('Confirm and post', '确认入账')),
              )
            else
              OutlinedButton(
                onPressed: post,
                child: Text(tr('Record separately', '另记一笔')),
              ),
            TextButton(
              onPressed: run == null
                  ? null
                  : () => run((repo) => repo.skipExpense(item)),
              child: Text(tr('Skip this time', '跳过本次')),
            ),
          ],
        ),
      ),
    );
  }
}

/// A payment already in the ledger that may be this expense. Linking it is the
/// answer that cannot book the payment twice, so it carries the filled button.
class _MatchRow extends StatelessWidget {
  const _MatchRow({
    required this.match,
    required this.zone,
    required this.onLink,
  });
  final ExpenseMatch match;
  final tz.Location zone;
  final VoidCallback? onLink;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context).textTheme;
    final time = tz.TZDateTime.from(
      DateTime.parse(match.transactionTime),
      zone,
    );
    return Container(
      decoration: BoxDecoration(
        color: context.ze.well,
        borderRadius: BorderRadius.circular(18),
      ),
      margin: const EdgeInsets.only(bottom: 8),
      padding: const EdgeInsets.fromLTRB(16, 12, 12, 12),
      // Large text drops the button below the payment instead of overflowing.
      child: Wrap(
        alignment: WrapAlignment.spaceBetween,
        crossAxisAlignment: WrapCrossAlignment.center,
        spacing: 8,
        runSpacing: 8,
        children: [
          ConstrainedBox(
            constraints: const BoxConstraints(minWidth: 120),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  match.merchantName ??
                      match.description ??
                      tr('Payment', '付款'),
                  style: theme.titleSmall,
                ),
                Text(
                  formatMoneyWithSymbol(match.amountMinor),
                  style: theme.titleMedium,
                ),
                Text(
                  DateFormat('yyyy-MM-dd HH:mm').format(time),
                  style: theme.bodySmall,
                ),
              ],
            ),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              minimumSize: const Size(64, 44),
              padding: const EdgeInsets.symmetric(horizontal: 14),
            ),
            onPressed: onLink,
            child: Text(tr('This one', '就是这笔')),
          ),
        ],
      ),
    );
  }
}
