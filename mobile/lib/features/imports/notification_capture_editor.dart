part of 'notification_capture_screen.dart';

class _EditCaptureSheet extends ConsumerStatefulWidget {
  const _EditCaptureSheet({required this.item, required this.categories});

  final NotificationCaptureItem item;
  final List<Category> categories;

  @override
  ConsumerState<_EditCaptureSheet> createState() => _EditCaptureSheetState();
}

class _EditCaptureSheetState extends ConsumerState<_EditCaptureSheet> {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _amount;
  late final TextEditingController _merchant;
  late final TextEditingController _description;
  late final TextEditingController _payment;
  late DateTime _time;
  String? _categoryId;
  bool _saving = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    final item = widget.item;
    _amount = TextEditingController(
      text: (item.amountMinor / 100).toStringAsFixed(2),
    );
    _merchant = TextEditingController(text: item.merchantName ?? '');
    _description = TextEditingController(text: item.description ?? '');
    _payment = TextEditingController(text: item.paymentMethod ?? '');
    _time = DateTime.parse(item.transactionTime).toUtc();
    _categoryId = item.categoryId;
  }

  @override
  void dispose() {
    _amount.dispose();
    _merchant.dispose();
    _description.dispose();
    _payment.dispose();
    super.dispose();
  }

  Future<void> _pickTime() async {
    final time = await pickDateTime(
      context,
      _time,
      zone: ref.read(ledgerZoneProvider),
      firstYear: 2020,
      daysAhead: 1,
    );
    if (time != null && mounted) setState(() => _time = time);
  }

  Future<void> _submit() async {
    if (_saving || !_formKey.currentState!.validate()) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      await ref
          .read(repositoryProvider)
          .updateNotificationCapture(widget.item.id, {
            'amountMinor': parseMinorUnits(_amount.text),
            'merchantName': trimmedOrNull(_merchant.text),
            'description': trimmedOrNull(_description.text),
            'categoryId': _categoryId,
            'transactionTime': _time.toUtc().toIso8601String(),
            'paymentMethod': trimmedOrNull(_payment.text),
            'version': widget.item.confirmationVersion,
          });
      if (mounted) {
        Navigator.pop(
          context,
          tr('Candidate updated and duplicates rechecked', '候选已更新并重新检查重复'),
        );
      }
    } on ApiException catch (error) {
      if (!mounted) return;
      if (error.statusCode == 409 || error.statusCode == 404) {
        Navigator.pop(context, error.message);
        return;
      }
      setState(() {
        _saving = false;
        _error = error.message;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _saving = false;
        _error = tr('Request failed. Try again later', '请求失败，请稍后重试');
      });
    }
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !_saving,
    child: AbsorbPointer(absorbing: _saving, child: _editor(context)),
  );

  Widget _editor(BuildContext context) {
    final expenseCategories = widget.categories
        .where(
          (category) => category.kind == 'expense' || category.kind == 'both',
        )
        .toList();
    final prefix = currencySymbol(widget.item.currency).trim();
    return SafeArea(
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          24,
          0,
          24,
          MediaQuery.viewInsetsOf(context).bottom + 24,
        ),
        child: Form(
          key: _formKey,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              ZeSectionHeader(
                title: tr('Edit payment candidate', '编辑支付候选'),
                subtitle: tr(
                  'Saving will reclassify and recheck duplicates',
                  '保存后会重新分类并检查重复',
                ),
              ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _amount,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                decoration: InputDecoration(
                  labelText: tr('Amount', '金额'),
                  prefixText: '$prefix ',
                ),
                validator: (value) => parseMinorUnits(value!) == null
                    ? tr('Enter a valid amount', '请输入有效金额')
                    : null,
              ),
              const SizedBox(height: 10),
              TextFormField(
                controller: _merchant,
                maxLength: 120,
                decoration: InputDecoration(
                  labelText: tr('Merchant (optional)', '商户（选填）'),
                  counterText: '',
                ),
              ),
              const SizedBox(height: 10),
              TextFormField(
                controller: _description,
                maxLength: 240,
                decoration: InputDecoration(
                  labelText: tr('Description', '描述'),
                  counterText: '',
                ),
              ),
              const SizedBox(height: 14),
              Text(
                tr('Category', '分类'),
                style: Theme.of(context).textTheme.titleSmall,
              ),
              const SizedBox(height: 8),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  ChoiceChip(
                    label: Text(tr('Automatic categorization', '自动分类')),
                    selected: _categoryId == null,
                    onSelected: (_) => setState(() => _categoryId = null),
                  ),
                  for (final category in expenseCategories)
                    () {
                      final visual = visualForCategory(category);
                      return ChoiceChip(
                        avatar: CircleAvatar(
                          backgroundColor: visual.color,
                          radius: 10,
                          child: Icon(
                            visual.icon,
                            size: 12,
                            color: Colors.white,
                          ),
                        ),
                        label: Text(category.name),
                        selected: _categoryId == category.id,
                        onSelected: (_) => setState(
                          () => _categoryId = _categoryId == category.id
                              ? null
                              : category.id,
                        ),
                      );
                    }(),
                ],
              ),
              const SizedBox(height: 14),
              TextFormField(
                controller: _payment,
                maxLength: 80,
                decoration: InputDecoration(
                  labelText: tr('Payment method', '支付方式'),
                  counterText: '',
                ),
              ),
              const SizedBox(height: 4),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const ZeIconTile(
                  icon: Icons.schedule_rounded,
                  tone: ZeTone.neutral,
                  size: 38,
                ),
                title: Text(tr('Transaction time', '交易时间')),
                subtitle: Text(
                  formatLedgerTime(_time, ref.watch(ledgerZoneProvider)),
                ),
                trailing: const ZeChevron(),
                onTap: _pickTime,
              ),
              const SizedBox(height: 12),
              if (_error != null)
                Text(_error!, style: TextStyle(color: context.ze.danger)),
              FilledButton(
                onPressed: _saving ? null : _submit,
                child: Text(tr('Save changes', '保存修改')),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
