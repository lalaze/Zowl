import 'package:flutter/material.dart';
import 'package:timezone/timezone.dart' as tz;

import '../../core/l10n.dart';
import '../../core/theme.dart';

extension ZeMessageContext on BuildContext {
  void showMessage(String message) {
    ScaffoldMessenger.of(this).showSnackBar(SnackBar(content: Text(message)));
  }
}

/// Asks for a date, then a time. Null when either picker is cancelled.
Future<DateTime?> pickDateTime(
  BuildContext context,
  DateTime initial, {
  required tz.Location zone,
  int firstYear = 2000,
  int daysAhead = 365,
}) async {
  final now = tz.TZDateTime.now(zone);
  final local = tz.TZDateTime.from(initial, zone);
  final date = await showDatePicker(
    context: context,
    initialDate: local,
    currentDate: now,
    firstDate: DateTime(firstYear),
    lastDate: DateTime(now.year, now.month, now.day + daysAhead),
  );
  if (date == null || !context.mounted) return null;
  final time = await showTimePicker(
    context: context,
    initialTime: TimeOfDay.fromDateTime(local),
  );
  if (time == null) return null;
  return tz.TZDateTime(
    zone,
    date.year,
    date.month,
    date.day,
    time.hour,
    time.minute,
  ).native;
}

/// Asks before an action. [content] stands above [message]; [destructive]
/// marks a confirmation that throws something away.
Future<bool> confirmDialog(
  BuildContext context, {
  required String title,
  String? message,
  Widget? content,
  String? cancelLabel,
  required String confirmLabel,
  bool destructive = false,
}) async =>
    await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        scrollable: true,
        title: Text(title),
        content: content == null && message == null
            ? null
            : Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                spacing: 14,
                children: [?content, if (message != null) Text(message)],
              ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text(cancelLabel ?? tr('Cancel', '取消')),
          ),
          FilledButton(
            style: destructive
                ? FilledButton.styleFrom(
                    backgroundColor: context.ze.danger,
                    foregroundColor: context.ze.card,
                  )
                : null,
            onPressed: () => Navigator.pop(context, true),
            child: Text(confirmLabel),
          ),
        ],
      ),
    ) ??
    false;

/// A payment inside a dialog: whose it is, then when, and how much at the end
/// of the line, so amounts under one another can be compared.
class DialogPayment extends StatelessWidget {
  const DialogPayment({
    super.key,
    this.label,
    required this.name,
    required this.time,
    required this.amount,
  });

  /// Tells two payments apart ("New", "Existing").
  final String? label;
  final String name;
  final String time;
  final String amount;

  @override
  Widget build(BuildContext context) {
    final t = context.ze;
    final theme = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (label != null) Text(label!, style: theme.labelMedium),
        Text(
          name,
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: theme.titleMedium,
        ),
        const SizedBox(height: 2),
        // Together on a line when they fit, else the amount goes below. Only an
        // amount wider than the whole dialog shrinks.
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 10,
          children: [
            Text(
              time,
              style: theme.bodySmall?.copyWith(fontFeatures: tabularFigures),
            ),
            FittedBox(
              fit: BoxFit.scaleDown,
              child: Text(
                amount,
                style: TextStyle(
                  color: t.ink,
                  fontSize: 17,
                  fontWeight: FontWeight.w800,
                  fontFeatures: tabularFigures,
                ),
              ),
            ),
          ],
        ),
      ],
    );
  }
}
