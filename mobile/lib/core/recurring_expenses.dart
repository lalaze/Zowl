import 'package:json_annotation/json_annotation.dart';

part 'recurring_expenses.g.dart';

@JsonEnum(fieldRename: FieldRename.snake)
enum Settlement { posted, linked, autoLinked, skipped, unknown }

@JsonSerializable(createToJson: false)
class RecurringExpenses {
  const RecurringExpenses({required this.rules, required this.pending});
  final List<ExpenseRule> rules;
  final List<PendingExpense> pending;
  factory RecurringExpenses.fromJson(Map<String, dynamic> json) =>
      _$RecurringExpensesFromJson(json);
}

@JsonSerializable(createToJson: false)
class ExpenseRule {
  const ExpenseRule({
    required this.id,
    required this.version,
    required this.name,
    required this.merchantName,
    required this.amountMinor,
    required this.categoryId,
    required this.dayOfMonth,
    required this.monthOfYear,
    required this.nextDueDate,
    required this.pausedAt,
    required this.settled,
  });
  final String id;
  final int version;
  final String name;
  final String? merchantName;
  final int? amountMinor;
  final String? categoryId;
  final int dayOfMonth;
  final int? monthOfYear;
  final String nextDueDate;
  final String? pausedAt;
  final List<SettledExpense> settled;
  factory ExpenseRule.fromJson(Map<String, dynamic> json) =>
      _$ExpenseRuleFromJson(json);
}

@JsonSerializable(createToJson: false)
class PendingExpense {
  const PendingExpense({
    required this.id,
    required this.version,
    required this.name,
    required this.merchantName,
    required this.amountMinor,
    required this.categoryId,
    required this.dueDate,
    required this.matches,
  });
  final String id;
  final int version;
  final String name;
  final String? merchantName;
  final int? amountMinor;
  final String? categoryId;
  final String dueDate;
  final List<ExpenseMatch> matches;
  factory PendingExpense.fromJson(Map<String, dynamic> json) =>
      _$PendingExpenseFromJson(json);
}

@JsonSerializable(createToJson: false)
class ExpenseMatch {
  const ExpenseMatch({
    required this.id,
    required this.merchantName,
    required this.description,
    required this.amountMinor,
    required this.transactionTime,
  });
  final String id;
  final String? merchantName;
  final String? description;
  final int amountMinor;
  final String transactionTime;
  factory ExpenseMatch.fromJson(Map<String, dynamic> json) =>
      _$ExpenseMatchFromJson(json);
}

@JsonSerializable(createToJson: false)
class SettledExpense {
  const SettledExpense({
    required this.id,
    required this.version,
    required this.dueDate,
    required this.status,
    required this.transactionVoided,
  });
  final String id;
  final int version;
  final String dueDate;
  @JsonKey(unknownEnumValue: Settlement.unknown)
  final Settlement status;
  final bool transactionVoided;
  factory SettledExpense.fromJson(Map<String, dynamic> json) =>
      _$SettledExpenseFromJson(json);
}
