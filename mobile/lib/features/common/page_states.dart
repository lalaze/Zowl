import 'package:flutter/material.dart';

import '../../core/l10n.dart';
import '../../core/theme.dart';
import 'brand_mark.dart';
import 'ze_labels.dart';
import 'ze_surfaces.dart';

class ErrorView extends StatelessWidget {
  const ErrorView({super.key, required this.error, required this.onRetry});
  final Object error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) => Center(
    child: Padding(
      padding: const EdgeInsets.all(32),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const ZeIconTile(
            icon: Icons.cloud_off_rounded,
            tone: ZeTone.neutral,
            size: 64,
          ),
          const SizedBox(height: 16),
          Text(
            error.toString(),
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.bodyMedium,
          ),
          const SizedBox(height: 16),
          FilledButton.tonal(
            onPressed: onRetry,
            style: FilledButton.styleFrom(
              minimumSize: const Size(120, 46),
              backgroundColor: context.ze.primarySoft,
              foregroundColor: context.ze.accentText,
            ),
            child: Text(tr('Retry', '重试')),
          ),
        ],
      ),
    ),
  );
}

/// Heads content that is still shown although its latest refresh failed.
class RefreshFailedCard extends StatefulWidget {
  const RefreshFailedCard({
    super.key,
    required this.error,
    required this.onRetry,
  });
  final Object error;

  /// The button stays off until this completes. It must not throw.
  final Future<void> Function() onRetry;

  @override
  State<RefreshFailedCard> createState() => _RefreshFailedCardState();
}

class _RefreshFailedCardState extends State<RefreshFailedCard> {
  bool _retrying = false;

  Future<void> _retry() async {
    setState(() => _retrying = true);
    await widget.onRetry();
    if (mounted) setState(() => _retrying = false);
  }

  @override
  Widget build(BuildContext context) {
    final error = widget.error;
    final t = context.ze;
    return ZeCard(
      tone: ZeTone.danger,
      margin: const EdgeInsets.only(bottom: 14),
      padding: const EdgeInsets.fromLTRB(14, 10, 8, 10),
      child: Row(
        children: [
          Icon(Icons.cloud_off_rounded, size: 18, color: t.danger),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              tr('Could not refresh: $error', '刷新失败：$error'),
              style: TextStyle(
                color: t.ink,
                fontSize: 13,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
          TextButton(
            onPressed: _retrying ? null : _retry,
            child: Text(tr('Retry', '重试')),
          ),
        ],
      ),
    );
  }
}

/// Empty state: the owl or an icon, a message, an optional hint and action.
class EmptyView extends StatelessWidget {
  const EmptyView({
    super.key,
    required this.message,
    this.subtitle,
    this.icon,
    this.action,
  });

  final String message;
  final String? subtitle;

  /// Stands in for the owl on a page whose header already has it.
  final IconData? icon;
  final Widget? action;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 28),
    child: Column(
      children: [
        if (icon case final icon?)
          ZeIconTile(icon: icon, size: 64)
        else
          const OwlMark(size: 72),
        const SizedBox(height: 14),
        Text(
          message,
          textAlign: TextAlign.center,
          style: Theme.of(
            context,
          ).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
        ),
        if (subtitle != null) ...[
          const SizedBox(height: 4),
          Text(
            subtitle!,
            textAlign: TextAlign.center,
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ],
        if (action != null) ...[const SizedBox(height: 16), action!],
      ],
    ),
  );
}
