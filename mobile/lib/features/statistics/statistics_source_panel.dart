part of 'statistics_screen.dart';

class _SourcePanel extends StatelessWidget {
  const _SourcePanel({
    required this.items,
    required this.currency,
    this.onSelect,
  });

  final List<DistributionItem> items;
  final String currency;
  final ValueChanged<DistributionItem>? onSelect;

  @override
  Widget build(BuildContext context) {
    final maxShare = items.fold<double>(
      0,
      (max, item) => math.max(max, item.sharePercent),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ZeSectionHeader(
          title: tr('Payment source', '支付来源'),
          subtitle: tr('How spending entered your ledger', '支出是从哪里记入账本的'),
        ),
        const SizedBox(height: 4),
        if (items.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 20),
            child: Text(tr('No spending data', '暂无支出数据')),
          ),
        for (final item in items)
          _ShareRow(
            visual: sourceVisual(item.source),
            title: sourceLabel(item.source),
            item: item,
            currency: currency,
            maxShare: maxShare == 0 ? 1 : maxShare,
            onTap: onSelect == null ? null : () => onSelect!(item),
          ),
      ],
    );
  }
}
