part of 'recurring_screen.dart';

String _decimal(int? minor) =>
    minor == null ? '' : (minor / 100).toStringAsFixed(2);

class _AmountField extends StatelessWidget {
  const _AmountField({
    super.key,
    required this.initial,
    required this.onChanged,
    this.optional = false,
  });
  final String initial;
  final ValueChanged<String> onChanged;
  final bool optional;

  @override
  Widget build(BuildContext context) => TextFormField(
    initialValue: initial,
    onChanged: onChanged,
    keyboardType: const TextInputType.numberWithOptions(decimal: true),
    decoration: InputDecoration(
      labelText: tr('Amount (CNY)', '金额（元）'),
      hintText: optional ? tr('Leave blank if it varies', '金额不固定可留空') : '0.00',
      floatingLabelBehavior: FloatingLabelBehavior.always,
      errorMaxLines: 3,
    ),
    validator: (input) {
      final value = input!.trim();
      if (optional && value.isEmpty) return null;
      if (!RegExp(r'^\d{1,13}(\.\d{1,2})?$').hasMatch(value) ||
          double.parse(value) <= 0) {
        return tr(
          'Enter a positive amount with up to two decimal places.',
          '请输入大于零的金额，最多两位小数。',
        );
      }
      return null;
    },
  );
}

class _CategoryField extends ConsumerWidget {
  const _CategoryField({required this.id, required this.onChanged});
  final String id;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final categories = watchCategoryLookup(ref);
    return DropdownButtonFormField<String>(
      key: ValueKey(id),
      initialValue: id,
      isExpanded: true,
      decoration: InputDecoration(labelText: tr('Category', '分类')),
      items: [
        DropdownMenuItem(value: '', child: Text(tr('Uncategorized', '未分类'))),
        if (id.isNotEmpty && !categories.containsKey(id))
          DropdownMenuItem(
            value: id,
            child: Text(tr('Current category', '当前分类')),
          ),
        for (final category in categories.values)
          if (category.kind == 'expense' ||
              category.kind == 'both' ||
              category.id == id)
            DropdownMenuItem(
              value: category.id,
              child: Text(category.name, overflow: TextOverflow.ellipsis),
            ),
      ],
      onChanged: (value) => onChanged(value!),
    );
  }
}

class _ExpenseEditor extends ConsumerStatefulWidget {
  const _ExpenseEditor({this.rule});
  final ExpenseRule? rule;

  @override
  ConsumerState<_ExpenseEditor> createState() => _ExpenseEditorState();
}

class _ExpenseEditorState extends ConsumerState<_ExpenseEditor> {
  final _form = GlobalKey<FormState>();
  late String _name = widget.rule?.name ?? '';
  late String _payee = widget.rule?.merchantName ?? '';
  late String _amount = _decimal(widget.rule?.amountMinor);
  late String _category = widget.rule?.categoryId ?? '';
  late bool _yearly = widget.rule?.monthOfYear != null;
  late int _month =
      widget.rule?.monthOfYear ??
      tz.TZDateTime.now(ref.read(_ledgerZone)).month;
  late int _day =
      widget.rule?.dayOfMonth ?? tz.TZDateTime.now(ref.read(_ledgerZone)).day;
  bool _busy = false;
  String? _error;

  Future<void> _save() async {
    if (_busy || !_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final amount = _amount.trim();
    final parts = amount.split('.');
    final minor = amount.isEmpty
        ? null
        : int.parse(parts.first) * 100 +
              (parts.length == 1 ? 0 : int.parse(parts.last.padRight(2, '0')));
    try {
      await ref
          .read(repositoryProvider)
          .saveExpenseRule(
            rule: widget.rule,
            name: _name.trim(),
            merchantName: _payee.trim().isEmpty ? null : _payee.trim(),
            amountMinor: minor,
            categoryId: _category.isEmpty ? null : _category,
            day: _day,
            month: _yearly ? _month : null,
          );
      if (!mounted) return;
      refreshLedger(ref);
      Navigator.pop(context);
    } on ApiException catch (error) {
      if (!mounted) return;
      if (error.statusCode == 409) {
        // This draft is based on a version that is gone. Saving it again would
        // fail again, or undo a change the user has not seen.
        refreshLedger(ref);
        context.showMessage(error.message);
        Navigator.pop(context);
        return;
      }
      setState(() => _error = error.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _number(
    String label,
    int value,
    int max,
    ValueChanged<int> onChanged,
  ) => DropdownButtonFormField<int>(
    initialValue: value,
    decoration: InputDecoration(labelText: label),
    items: [
      for (var i = 1; i <= max; i++)
        DropdownMenuItem(value: i, child: Text('$i')),
    ],
    onChanged: (v) => onChanged(v!),
  );

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context).textTheme;
    return PopScope(
      canPop: !_busy,
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          24,
          8,
          24,
          MediaQuery.viewInsetsOf(context).bottom +
              MediaQuery.paddingOf(context).bottom +
              24,
        ),
        child: Form(
          key: _form,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              ZeSectionHeader(
                title: widget.rule == null
                    ? tr('Add fixed expense', '新增固定支出')
                    : tr('Edit fixed expense', '编辑固定支出'),
              ),
              const SizedBox(height: 18),
              TextFormField(
                initialValue: _name,
                maxLength: 120,
                onChanged: (v) => _name = v,
                decoration: InputDecoration(
                  labelText: tr('Name', '名称'),
                  counterText: '',
                ),
                validator: (v) =>
                    v!.trim().isEmpty ? tr('Enter a name', '请输入名称') : null,
              ),
              const SizedBox(height: 16),
              _AmountField(
                initial: _amount,
                onChanged: (v) => _amount = v,
                optional: true,
              ),
              const SizedBox(height: 16),
              _CategoryField(id: _category, onChanged: (v) => _category = v),
              const SizedBox(height: 16),
              TextFormField(
                initialValue: _payee,
                maxLength: 120,
                onChanged: (v) => _payee = v,
                decoration: InputDecoration(
                  labelText: tr('Payee (optional)', '收款方（选填）'),
                  counterText: '',
                ),
              ),
              const SizedBox(height: 6),
              Text(
                tr(
                  'A single payment within 3 days of the due date links automatically if the amount and payee both match.',
                  '到期日前后 3 天内，同金额支出只有一笔且收款方一致时自动关联。',
                ),
                style: theme.bodySmall,
              ),
              const SizedBox(height: 18),
              ZeSegmented(
                segments: [
                  (false, tr('Monthly', '每月')),
                  (true, tr('Yearly', '每年')),
                ],
                selected: _yearly,
                onChanged: (value) => setState(() => _yearly = value),
              ),
              const SizedBox(height: 16),
              Row(
                children: [
                  if (_yearly) ...[
                    Expanded(
                      child: _number(
                        tr('Month', '月份'),
                        _month,
                        12,
                        (v) => _month = v,
                      ),
                    ),
                    const SizedBox(width: 12),
                  ],
                  Expanded(
                    key: const ValueKey('day'),
                    child: _number(tr('Day', '日期'), _day, 31, (v) => _day = v),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                tr(
                  'Shorter months use the last day of the month.',
                  '当月没有这一天时，按月末计算。',
                ),
                style: theme.bodySmall,
              ),
              if (_error != null)
                Text(
                  _error!,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              const SizedBox(height: 20),
              ZePrimaryButton(
                label: tr('Save', '保存'),
                loading: _busy,
                onPressed: _save,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
