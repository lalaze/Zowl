// GENERATED CODE - DO NOT MODIFY BY HAND

part of 'models.dart';

// **************************************************************************
// JsonSerializableGenerator
// **************************************************************************

SessionUser _$SessionUserFromJson(Map<String, dynamic> json) => SessionUser(
  id: json['id'] as String,
  email: json['email'] as String,
  displayName: json['displayName'] as String,
  avatarPreset: json['avatarPreset'] as String,
  timezone: json['timezone'] as String,
  role: json['role'] as String? ?? 'member',
);

AdminAccount _$AdminAccountFromJson(Map<String, dynamic> json) => AdminAccount(
  id: json['id'] as String,
  email: json['email'] as String,
  displayName: json['displayName'] as String,
  role: json['role'] as String,
  disabled: json['disabled'] as bool,
  createdAt: json['createdAt'] as String,
);

AdminAccountPage _$AdminAccountPageFromJson(Map<String, dynamic> json) =>
    AdminAccountPage(
      items: (json['items'] as List<dynamic>)
          .map((e) => AdminAccount.fromJson(e as Map<String, dynamic>))
          .toList(),
      pagination: Pagination.fromJson(
        json['pagination'] as Map<String, dynamic>,
      ),
    );

TokenSession _$TokenSessionFromJson(Map<String, dynamic> json) => TokenSession(
  tokenType: json['tokenType'] as String,
  accessToken: json['accessToken'] as String,
  expiresAt: json['expiresAt'] as String,
  user: SessionUser.fromJson(json['user'] as Map<String, dynamic>),
);

Category _$CategoryFromJson(Map<String, dynamic> json) => Category(
  id: json['id'] as String,
  name: json['name'] as String,
  kind: json['kind'] as String,
  icon: json['icon'] as String?,
  color: json['color'] as String?,
  sortOrder: (json['sortOrder'] as num?)?.toInt() ?? 0,
);

TransactionItem _$TransactionItemFromJson(Map<String, dynamic> json) =>
    TransactionItem(
      id: json['id'] as String,
      type: json['type'] as String,
      amountMinor: (json['amountMinor'] as num).toInt(),
      currency: json['currency'] as String,
      transactionTime: json['transactionTime'] as String,
      source: json['source'] as String,
      amount: json['amount'] as String?,
      merchantName: json['merchantName'] as String?,
      description: json['description'] as String?,
      categoryId: json['categoryId'] as String?,
      categoryName: json['categoryName'] as String?,
      categoryIcon: json['categoryIcon'] as String?,
      categoryColor: json['categoryColor'] as String?,
      paymentMethod: json['paymentMethod'] as String?,
      platformTransactionId: json['platformTransactionId'] as String?,
      currentRevisionId: json['currentRevisionId'] as String?,
      revisionNumber: (json['revisionNumber'] as num?)?.toInt() ?? 0,
      orderDetails: OrderDetails.parse(json['orderDetails']),
    );

Pagination _$PaginationFromJson(Map<String, dynamic> json) => Pagination(
  page: (json['page'] as num).toInt(),
  limit: (json['limit'] as num).toInt(),
  total: (json['total'] as num).toInt(),
  totalPages: (json['totalPages'] as num).toInt(),
);

TransactionCurrencyTotal _$TransactionCurrencyTotalFromJson(
  Map<String, dynamic> json,
) => TransactionCurrencyTotal(
  currency: json['currency'] as String,
  expenseMinor: (json['expenseMinor'] as num?)?.toInt() ?? 0,
  refundMinor: (json['refundMinor'] as num?)?.toInt() ?? 0,
  incomeMinor: (json['incomeMinor'] as num?)?.toInt() ?? 0,
  transferMinor: (json['transferMinor'] as num?)?.toInt() ?? 0,
);

TransactionPage _$TransactionPageFromJson(
  Map<String, dynamic> json,
) => TransactionPage(
  items: (json['items'] as List<dynamic>)
      .map((e) => TransactionItem.fromJson(e as Map<String, dynamic>))
      .toList(),
  pagination: Pagination.fromJson(json['pagination'] as Map<String, dynamic>),
  totals: (json['totals'] as List<dynamic>?)
      ?.map((e) => TransactionCurrencyTotal.fromJson(e as Map<String, dynamic>))
      .toList(),
);

FlowSummary _$FlowSummaryFromJson(Map<String, dynamic> json) => FlowSummary(
  grossExpenseMinor: (json['grossExpenseMinor'] as num).toInt(),
  refundMinor: (json['refundMinor'] as num).toInt(),
  netExpenseMinor: (json['netExpenseMinor'] as num).toInt(),
  incomeMinor: (json['incomeMinor'] as num).toInt(),
  transferMinor: (json['transferMinor'] as num).toInt(),
  balanceMinor: (json['balanceMinor'] as num).toInt(),
  expenseCount: (json['expenseCount'] as num).toInt(),
  refundCount: (json['refundCount'] as num).toInt(),
  incomeCount: (json['incomeCount'] as num).toInt(),
  transferCount: (json['transferCount'] as num).toInt(),
  transactionCount: (json['transactionCount'] as num).toInt(),
);

DistributionItem _$DistributionItemFromJson(Map<String, dynamic> json) =>
    DistributionItem(
      amountMinor: (json['amountMinor'] as num).toInt(),
      transactionCount: (json['transactionCount'] as num).toInt(),
      sharePercent: (json['sharePercent'] as num).toDouble(),
      categoryId: json['categoryId'] as String?,
      name: json['name'] as String?,
      source: json['source'] as String?,
      color: json['color'] as String?,
      icon: json['icon'] as String?,
    );

TrendPoint _$TrendPointFromJson(Map<String, dynamic> json) => TrendPoint(
  label: json['label'] as String,
  netExpenseMinor: (json['netExpenseMinor'] as num).toInt(),
  incomeMinor: (json['incomeMinor'] as num).toInt(),
  date: json['date'] as String?,
  month: json['month'] as String?,
);

CurrencyBreakdown _$CurrencyBreakdownFromJson(Map<String, dynamic> json) =>
    CurrencyBreakdown(
      currency: json['currency'] as String,
      summary: FlowSummary.fromJson(json['summary'] as Map<String, dynamic>),
    );

MonthChange _$MonthChangeFromJson(Map<String, dynamic> json) => MonthChange(
  currentMinor: (json['currentMinor'] as num).toInt(),
  previousMinor: (json['previousMinor'] as num).toInt(),
  deltaMinor: (json['deltaMinor'] as num).toInt(),
  status: json['status'] as String,
  ratePercent: (json['ratePercent'] as num?)?.toDouble(),
);

MonthChanges _$MonthChangesFromJson(Map<String, dynamic> json) => MonthChanges(
  netExpense: json['netExpense'] == null
      ? null
      : MonthChange.fromJson(json['netExpense'] as Map<String, dynamic>),
  income: json['income'] == null
      ? null
      : MonthChange.fromJson(json['income'] as Map<String, dynamic>),
  balance: json['balance'] == null
      ? null
      : MonthChange.fromJson(json['balance'] as Map<String, dynamic>),
);

PeakExpense _$PeakExpenseFromJson(Map<String, dynamic> json) => PeakExpense(
  transactionId: json['transactionId'] as String,
  amountMinor: (json['amountMinor'] as num).toInt(),
  merchantName: json['merchantName'] as String?,
);

PeakSpendingDay _$PeakSpendingDayFromJson(Map<String, dynamic> json) =>
    PeakSpendingDay(
      date: json['date'] as String,
      netExpenseMinor: (json['netExpenseMinor'] as num).toInt(),
      expenseCount: (json['expenseCount'] as num).toInt(),
      topExpense: json['topExpense'] == null
          ? null
          : PeakExpense.fromJson(json['topExpense'] as Map<String, dynamic>),
    );

StatisticsOverview _$StatisticsOverviewFromJson(Map<String, dynamic> json) =>
    StatisticsOverview(
      month: json['month'] as String,
      currency: json['currency'] as String,
      summary: FlowSummary.fromJson(json['summary'] as Map<String, dynamic>),
      recentTransactions: (json['recentTransactions'] as List<dynamic>)
          .map((e) => TransactionItem.fromJson(e as Map<String, dynamic>))
          .toList(),
      changes: json['changes'] == null
          ? null
          : MonthChanges.fromJson(json['changes'] as Map<String, dynamic>),
      peakSpendingDay: json['peakSpendingDay'] == null
          ? null
          : PeakSpendingDay.fromJson(
              json['peakSpendingDay'] as Map<String, dynamic>,
            ),
      excludedCurrencies:
          (json['excludedCurrencies'] as List<dynamic>?)
              ?.map(
                (e) => CurrencyBreakdown.fromJson(e as Map<String, dynamic>),
              )
              .toList() ??
          const [],
      categoryDistribution:
          (json['categoryDistribution'] as List<dynamic>?)
              ?.map((e) => DistributionItem.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      sourceDistribution:
          (json['sourceDistribution'] as List<dynamic>?)
              ?.map((e) => DistributionItem.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      dailyTrend:
          (json['dailyTrend'] as List<dynamic>?)
              ?.map((e) => TrendPoint.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
      monthlyTrend:
          (json['monthlyTrend'] as List<dynamic>?)
              ?.map((e) => TrendPoint.fromJson(e as Map<String, dynamic>))
              .toList() ??
          const [],
    );

RecognitionProviderInfo _$RecognitionProviderInfoFromJson(
  Map<String, dynamic> json,
) => RecognitionProviderInfo(
  id: json['id'] as String,
  label: json['label'] as String,
  sendsImagesToThirdParty: json['sendsImagesToThirdParty'] as bool,
  disclosure: json['disclosure'] as String,
  retentionPolicy: json['retentionPolicy'] as String,
);

RecognitionJob _$RecognitionJobFromJson(Map<String, dynamic> json) =>
    RecognitionJob(
      id: json['id'] as String,
      status: json['status'] as String,
      createdAt: json['createdAt'] as String,
      providerId: json['providerId'] as String?,
      totalCount: (json['totalCount'] as num?)?.toInt() ?? 0,
      importedCount: (json['importedCount'] as num?)?.toInt() ?? 0,
      skippedCount: (json['skippedCount'] as num?)?.toInt() ?? 0,
    );

RecognitionItem _$RecognitionItemFromJson(Map<String, dynamic> json) =>
    RecognitionItem(
      id: json['id'] as String,
      fileId: json['fileId'] as String,
      fileName: json['fileName'] as String,
      previewUrl: json['previewUrl'] as String,
      status: json['status'] as String,
      resultTransactionId: json['resultTransactionId'] as String?,
      transactionTime: json['transactionTime'] as String?,
      type: json['type'] as String?,
      amountMinor: (json['amountMinor'] as num?)?.toInt(),
      amount: json['amount'] as String?,
      currency: json['currency'] as String?,
      merchantName: json['merchantName'] as String?,
      categoryId: json['categoryId'] as String?,
      description: json['description'] as String?,
      paymentMethod: json['paymentMethod'] as String?,
      platformTransactionId: json['platformTransactionId'] as String?,
      transactionStatus: json['transactionStatus'] as String?,
      confidence: (json['confidence'] as num?)?.toDouble(),
      duplicateKind: json['duplicateKind'] as String?,
      decision: json['decision'] as String?,
      warnings: json['warnings'] as List<dynamic>? ?? const [],
      validationErrors: json['validationErrors'] as List<dynamic>? ?? const [],
    );

RecognitionReview _$RecognitionReviewFromJson(Map<String, dynamic> json) =>
    RecognitionReview(
      job: RecognitionJob.fromJson(json['job'] as Map<String, dynamic>),
      items: (json['items'] as List<dynamic>)
          .map((e) => RecognitionItem.fromJson(e as Map<String, dynamic>))
          .toList(),
    );
