import 'package:intl/intl.dart';
import 'package:timezone/timezone.dart' as tz;

import 'day_time.dart';
import 'l10n.dart';

final _currencyFormatters = <String, NumberFormat>{};
final _symbolCurrencyFormatters = <String, NumberFormat>{};
final _dateTimeFormat = DateFormat('yyyy-MM-dd HH:mm');
final _monthKeyFormat = DateFormat('yyyy-MM');
final _timeFormat = DateFormat('HH:mm');

String currencySymbol(String currency) => switch (currency) {
  'CNY' => '¥',
  'USD' => r'$',
  'EUR' => '€',
  'GBP' => '£',
  'JPY' => '¥',
  _ => '$currency ',
};

String formatMoney(int amountMinor, [String currency = 'CNY']) {
  final formatter = _currencyFormatters.putIfAbsent(
    currency,
    () => NumberFormat.currency(
      locale: 'en_US',
      name: currency,
      decimalDigits: 2,
    ),
  );
  return formatter.format(amountMinor / 100);
}

String formatSignedMoney(int amountMinor, String type, String currency) {
  final incoming = type == 'income' || type == 'refund';
  return '${incoming ? '+' : '-'} ${formatMoney(amountMinor, currency)}';
}

String formatMoneyWithSymbol(int amountMinor, [String currency = 'CNY']) {
  final formatter = _symbolCurrencyFormatters.putIfAbsent(
    currency,
    () => NumberFormat.currency(
      locale: 'en_US',
      symbol: currencySymbol(currency),
      decimalDigits: 2,
    ),
  );
  return formatter.format(amountMinor / 100);
}

String formatSignedMoneyWithSymbol(
  int amountMinor,
  String type,
  String currency,
) {
  if (type == 'transfer') {
    return formatMoneyWithSymbol(amountMinor.abs(), currency);
  }
  final incoming = type == 'income' || type == 'refund';
  return '${incoming ? '+' : '-'}${formatMoneyWithSymbol(amountMinor.abs(), currency)}';
}

/// The minor units in a typed amount, or null unless it is positive with at
/// most two decimals.
int? parseMinorUnits(String input) {
  final match = RegExp(
    r'^(\d{0,13})(?:\.(\d{0,2}))?$',
  ).firstMatch(input.trim());
  if (match == null) return null;
  final minor = int.parse('0${match[1]}${(match[2] ?? '').padRight(2, '0')}');
  return minor > 0 ? minor : null;
}

String? trimmedOrNull(String input) {
  final text = input.trim();
  return text.isEmpty ? null : text;
}

DateTime? _parseTime(String iso, tz.Location? zone) {
  final value = DateTime.tryParse(iso);
  if (value == null) return null;
  return zone == null ? value.toLocal() : tz.TZDateTime.from(value, zone);
}

String formatLedgerTime(DateTime instant, tz.Location zone) =>
    _dateTimeFormat.format(tz.TZDateTime.from(instant, zone));

String formatDateTime(String iso, {tz.Location? zone}) {
  final value = _parseTime(iso, zone);
  if (value == null) return iso;
  return _dateTimeFormat.format(value);
}

String monthKey([DateTime? value]) =>
    _monthKeyFormat.format(value ?? DateTime.now());

String formatTime(String iso, {tz.Location? zone}) {
  final value = _parseTime(iso, zone);
  return value == null ? iso : _timeFormat.format(value);
}

/// A moment the way chat apps say it: "09:12" today, then "昨天 07:30",
/// "12月7日 10:00", "2025年12月7日 10:00"; "Yesterday, 07:30", "Dec 7, 10:00".
String formatWhen(String iso, {DateTime? now, tz.Location? zone}) {
  final value = _parseTime(iso, zone);
  if (value == null) return iso;
  final current = now ?? (zone == null ? DateTime.now() : ledgerNow(zone));
  // In UTC, where every day is 24 hours long.
  final daysAgo = DateTime.utc(
    current.year,
    current.month,
    current.day,
  ).difference(DateTime.utc(value.year, value.month, value.day)).inDays;
  final day = switch (daysAgo) {
    0 => null,
    1 => tr('Yesterday', '昨天'),
    _ when value.year == current.year => formatShortDay(value),
    _ => DateFormat(isZh ? 'y年M月d日' : 'MMM d, y', intlLocale).format(value),
  };
  final time = _timeFormat.format(value);
  return day == null ? time : tr('$day, $time', '$day $time');
}

String formatShortDay(DateTime value) =>
    DateFormat(isZh ? 'M月d日' : 'MMM d', intlLocale).format(value);

String formatShortMonth(DateTime value) =>
    DateFormat(isZh ? 'M月' : 'MMM', intlLocale).format(value);

/// "Today", "Yesterday", or a short weekday date for list section headers.
/// Chinese: "今天 · 11月12日 周四", "11月12日 周四", "2025年11月12日 周四".
String formatDayLabel(DateTime day, {DateTime? now}) {
  final current = now ?? DateTime.now();
  final today = DateTime.utc(current.year, current.month, current.day);
  final normalized = DateTime.utc(day.year, day.month, day.day);
  final difference = today.difference(normalized).inDays;
  if (isZh) {
    final date = DateFormat('M月d日 EEE', 'zh_CN').format(day);
    if (difference == 0) return '今天 · $date';
    if (difference == 1) return '昨天 · $date';
    if (normalized.year != today.year) {
      return DateFormat('y年M月d日 EEE', 'zh_CN').format(day);
    }
    return date;
  }
  final weekday = DateFormat('EEE d', 'en_US').format(day);
  if (difference == 0) return 'Today · $weekday';
  if (difference == 1) return 'Yesterday · $weekday';
  if (normalized.year != today.year) {
    return DateFormat('EEE, MMM d, yyyy', 'en_US').format(day);
  }
  return DateFormat('EEE, MMM d', 'en_US').format(day);
}

/// "1 transaction", "2 transactions".
String plural(int count, String singular, [String? pluralForm]) =>
    '$count ${count == 1 ? singular : pluralForm ?? '${singular}s'}';

const _sourceLabels = {
  'manual': 'Manual',
  'screenshot': 'Screenshot',
  'alipay': 'Alipay',
  'wechat': 'WeChat',
  'cmb': 'China Merchants Bank',
  'taobao': 'Taobao',
  'pinduoduo': 'Pinduoduo',
  'jd': 'JD.com',
  'pupu': 'Pupu',
  'xianyu': 'Xianyu',
  'generic': 'Statement import',
  'other': 'Other',
};

const _sourceLabelsZh = {
  'manual': '手动记账',
  'screenshot': '截图',
  'alipay': '支付宝',
  'wechat': '微信',
  'cmb': '招商银行',
  'taobao': '淘宝',
  'pinduoduo': '拼多多',
  'jd': '京东',
  'pupu': '朴朴',
  'xianyu': '闲鱼',
  'generic': '账单导入',
  'other': '其他',
};

String sourceLabel(String? source) =>
    (isZh ? _sourceLabelsZh : _sourceLabels)[source] ??
    source ??
    tr('Other', '其他');
