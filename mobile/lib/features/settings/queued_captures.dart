import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/l10n.dart';
import '../../core/providers.dart';
import '../../core/theme.dart';

/// Asks about captured payments that signing out or turning capture off would
/// delete from this phone. True when none are left or the user goes on anyway.
Future<bool> settleQueuedCaptures(
  BuildContext context,
  WidgetRef ref, {
  required String proceedLabel,
}) async {
  final status = await ref.read(paymentCaptureBridgeProvider).getStatus();
  if (status.queuedCount == 0) return true;
  if (!context.mounted) return false;
  return await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (_) => _QueuedCapturesDialog(
          count: status.queuedCount,
          proceedLabel: proceedLabel,
        ),
      ) ??
      false;
}

class _QueuedCapturesDialog extends ConsumerStatefulWidget {
  const _QueuedCapturesDialog({
    required this.count,
    required this.proceedLabel,
  });

  final int count;
  final String proceedLabel;

  @override
  ConsumerState<_QueuedCapturesDialog> createState() =>
      _QueuedCapturesDialogState();
}

class _QueuedCapturesDialogState extends ConsumerState<_QueuedCapturesDialog> {
  static const _pollInterval = Duration(milliseconds: 500);
  static const _maxPolls = 60;

  late int _count = widget.count;
  bool _uploading = false;
  bool _unfinished = false;

  Future<int> _queued() async =>
      (await ref.read(paymentCaptureBridgeProvider).getStatus()).queuedCount;

  void _close(bool proceed) {
    // Cancelling leaves the dialog mounted while it fades out.
    if (mounted && ModalRoute.of(context)!.isCurrent) {
      Navigator.pop(context, proceed);
    }
  }

  Future<void> _upload() async {
    setState(() {
      _uploading = true;
      _unfinished = false;
    });
    final auth = ref.read(authControllerProvider.notifier);
    try {
      await auth.uploadCaptures();
      for (var polls = 0; polls < _maxPolls; polls++) {
        final left = await _queued();
        if (!mounted) return;
        if (left == 0) return _close(true);
        final progressed = left < _count;
        setState(() => _count = left);
        if (progressed) {
          // One request takes a limited batch, and the next would wait for a retry.
          polls = 0;
          await auth.uploadCaptures();
        } else {
          await Future<void>.delayed(_pollInterval);
          if (!mounted) return;
        }
      }
    } on Exception {
      // The queue is intact, so the choice goes back to the user.
    }
    if (mounted) {
      setState(() {
        _uploading = false;
        _unfinished = true;
      });
    }
  }

  Future<void> _proceed() async {
    final left = await _queued();
    if (!mounted) return;
    // A payment captured while the question was open has not been asked about.
    if (left > _count) return setState(() => _count = left);
    _close(true);
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    scrollable: true,
    title: Text(
      tr(
        _count == 1
            ? '1 payment record not uploaded yet'
            : '$_count payment records not uploaded yet',
        '还有 $_count 条付款记录没上传',
      ),
    ),
    content: Text(
      [
        tr(
          'They are only on this phone and are deleted if you go on. Upload them first to keep them.',
          '这些记录只存在这台手机上，继续操作就会被删除。先上传可以保留。',
        ),
        if (_unfinished)
          tr(
            'The upload did not finish. Check the connection and try again.',
            '上传没有完成，请检查网络后重试。',
          ),
      ].join('\n\n'),
    ),
    actions: [
      TextButton(
        onPressed: () => _close(false),
        child: Text(tr('Cancel', '取消')),
      ),
      TextButton(
        style: TextButton.styleFrom(foregroundColor: context.ze.danger),
        onPressed: _uploading ? null : _proceed,
        child: Text(widget.proceedLabel),
      ),
      FilledButton(
        onPressed: _uploading ? null : _upload,
        child: Text(
          _uploading ? tr('Uploading…', '正在上传…') : tr('Upload first', '先上传'),
        ),
      ),
    ],
  );
}
