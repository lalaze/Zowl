import 'package:flutter/material.dart';
import 'package:timezone/timezone.dart' as tz;

import '../../core/l10n.dart';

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

Future<bool> confirmDialog(
  BuildContext context, {
  required String title,
  String? message,
  Widget? content,
  String? cancelLabel,
  required String confirmLabel,
}) async =>
    await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        scrollable: message != null,
        title: Text(title),
        content: content ?? (message == null ? null : Text(message)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text(cancelLabel ?? tr('Cancel', '取消')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: Text(confirmLabel),
          ),
        ],
      ),
    ) ??
    false;
