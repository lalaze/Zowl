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
    final today = tz.TZDateTime.now(ref.read(_ledgerZone));
    final date = await showDatePicker(
      context: context,
      initialDate: DateTime.parse(_date ?? widget.item.dueDate),
      firstDate: DateTime(1900),
      lastDate: DateTime(today.year, today.month, today.day),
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
            const SizedBox(height: 18),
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
            TextButton.icon(
              onPressed: run == null ? null : _pickDate,
              icon: const Icon(Icons.calendar_today_rounded, size: 17),
              label: Text(tr('Date · $date', '日期 · $date')),
            ),
            for (final match in item.matches)
              Container(
                decoration: BoxDecoration(
                  color: context.ze.well,
                  borderRadius: BorderRadius.circular(16),
                ),
                margin: const EdgeInsets.only(bottom: 10),
                padding: const EdgeInsets.fromLTRB(12, 10, 4, 10),
                child: Row(
                  children: [
                    Expanded(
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
                            DateFormat('yyyy-MM-dd HH:mm').format(
                              tz.TZDateTime.from(
                                DateTime.parse(match.transactionTime),
                                zone,
                              ),
                            ),
                            style: theme.bodySmall,
                          ),
                        ],
                      ),
                    ),
                    TextButton(
                      onPressed: run == null
                          ? null
                          : () => run((repo) => repo.linkExpense(item, match)),
                      child: Text(tr('This one', '就是这笔')),
                    ),
                  ],
                ),
              ),
            FilledButton(
              onPressed: run == null
                  ? null
                  : () {
                      if (!_form.currentState!.validate()) return;
                      final amount =
                          _amount?.trim() ?? _decimal(item.amountMinor);
                      run(
                        (repo) => repo.postExpense(
                          item,
                          amount: amount,
                          date: date,
                          categoryId: categoryId.isEmpty ? null : categoryId,
                        ),
                      );
                    },
              child: Text(
                item.matches.isEmpty
                    ? tr('Confirm and post', '确认入账')
                    : tr('Record separately', '另记一笔'),
              ),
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
