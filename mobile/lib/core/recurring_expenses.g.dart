// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'recurring_expenses.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

RecurringExpenses _$RecurringExpensesFromJson(Map<String, dynamic> json) =>
    RecurringExpenses(
      rules: (json['rules'] as List<dynamic>)
          .map((e) => ExpenseRule.fromJson(e as Map<String, dynamic>))
          .toList(),
      pending: (json['pending'] as List<dynamic>)
          .map((e) => PendingExpense.fromJson(e as Map<String, dynamic>))
          .toList(),
    );

ExpenseRule _$ExpenseRuleFromJson(Map<String, dynamic> json) => ExpenseRule(
  id: json['id'] as String,
  version: (json['version'] as num).toInt(),
  name: json['name'] as String,
  merchantName: json['merchantName'] as String?,
  amountMinor: (json['amountMinor'] as num?)?.toInt(),
  categoryId: json['categoryId'] as String?,
  dayOfMonth: (json['dayOfMonth'] as num).toInt(),
  monthOfYear: (json['monthOfYear'] as num?)?.toInt(),
  nextDueDate: json['nextDueDate'] as String,
  pausedAt: json['pausedAt'] as String?,
  settled: (json['settled'] as List<dynamic>)
      .map((e) => SettledExpense.fromJson(e as Map<String, dynamic>))
      .toList(),
);

PendingExpense _$PendingExpenseFromJson(Map<String, dynamic> json) =>
    PendingExpense(
      id: json['id'] as String,
      version: (json['version'] as num).toInt(),
      name: json['name'] as String,
      merchantName: json['merchantName'] as String?,
      amountMinor: (json['amountMinor'] as num?)?.toInt(),
      categoryId: json['categoryId'] as String?,
      dueDate: json['dueDate'] as String,
      matches: (json['matches'] as List<dynamic>)
          .map((e) => ExpenseMatch.fromJson(e as Map<String, dynamic>))
          .toList(),
    );

ExpenseMatch _$ExpenseMatchFromJson(Map<String, dynamic> json) => ExpenseMatch(
  id: json['id'] as String,
  merchantName: json['merchantName'] as String?,
  description: json['description'] as String?,
  amountMinor: (json['amountMinor'] as num).toInt(),
  transactionTime: json['transactionTime'] as String,
);

SettledExpense _$SettledExpenseFromJson(Map<String, dynamic> json) =>
    SettledExpense(
      id: json['id'] as String,
      version: (json['version'] as num).toInt(),
      dueDate: json['dueDate'] as String,
      status: $enumDecode(
        _$SettlementEnumMap,
        json['status'],
        unknownValue: Settlement.unknown,
      ),
      transactionVoided: json['transactionVoided'] as bool,
    );

const _$SettlementEnumMap = {
  Settlement.posted: 'posted',
  Settlement.linked: 'linked',
  Settlement.autoLinked: 'auto_linked',
  Settlement.skipped: 'skipped',
  Settlement.unknown: 'unknown',
};
