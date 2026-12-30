import 'package:zowl_mobile/core/models.dart';

const testUserJson = <String, dynamic>{
  'id': 'user-1',
  'email': 'test@zowl.local',
  'displayName': 'Ze',
  'avatarPreset': 'piggy',
  'timezone': 'Asia/Shanghai',
};
final testUser = SessionUser.fromJson(testUserJson);

const foodCategory = Category(
  id: 'food',
  name: 'Food',
  kind: 'expense',
  color: '#f97316',
);

const salaryCategory = Category(
  id: 'salary',
  name: 'Salary',
  kind: 'income',
  color: '#16a34a',
);

const testTransactionJson = <String, dynamic>{
  'id': 'tx-1',
  'type': 'expense',
  'amountMinor': 3580,
  'amount': '35.80',
  'currency': 'CNY',
  'merchantName': 'Mountain Cafe',
  'description': 'Oat latte',
  'categoryId': 'food',
  'categoryName': 'Food',
  'categoryColor': '#f97316',
  'transactionTime': '2026-07-18T04:30:00.000Z',
  'source': 'manual',
  'paymentMethod': 'Alipay',
  'currentRevisionId': 'revision-1',
  'revisionNumber': 1,
};
final testTransaction = TransactionItem.fromJson(testTransactionJson);

const testSummaryJson = <String, dynamic>{
  'grossExpenseMinor': 248600,
  'refundMinor': 8600,
  'netExpenseMinor': 240000,
  'incomeMinor': 1280000,
  'transferMinor': 50000,
  'balanceMinor': 1040000,
  'expenseCount': 18,
  'refundCount': 1,
  'incomeCount': 1,
  'transferCount': 1,
  'transactionCount': 21,
};
final testSummary = FlowSummary.fromJson(testSummaryJson);

const testStatisticsJson = <String, dynamic>{
  'month': '2026-07',
  'currency': 'CNY',
  'summary': testSummaryJson,
  'excludedCurrencies': [
    {'currency': 'USD', 'summary': testSummaryJson},
  ],
  'categoryDistribution': [
    {
      'name': 'Food',
      'color': '#f97316',
      'amountMinor': 148600,
      'transactionCount': 12,
      'sharePercent': 61.9,
    },
  ],
  'sourceDistribution': [
    {
      'source': 'manual',
      'amountMinor': 240000,
      'transactionCount': 18,
      'sharePercent': 100,
    },
  ],
  'dailyTrend': [
    {'label': '1Day', 'netExpenseMinor': 3500, 'incomeMinor': 0},
  ],
  'monthlyTrend': [
    {'label': '7Month', 'netExpenseMinor': 240000, 'incomeMinor': 1280000},
  ],
  'recentTransactions': [testTransactionJson],
};
final testStatistics = StatisticsOverview.fromJson(testStatisticsJson);

const testProviderInfoJson = <String, dynamic>{
  'id': 'mock',
  'label': 'Local recognition',
  'sendsImagesToThirdParty': false,
  'disclosure': 'Images are processed only by the local test service',
  'retentionPolicy': 'Not retained',
};
final testProviderInfo = RecognitionProviderInfo.fromJson(testProviderInfoJson);

const testRecognitionJobJson = <String, dynamic>{
  'id': 'job-1',
  'status': 'reviewing',
  'createdAt': '2026-07-18T04:30:00.000Z',
  'providerId': 'mock',
  'totalCount': 1,
};

const testRecognitionItemJson = <String, dynamic>{
  'id': 'item-1',
  'fileId': 'file-1',
  'fileName': 'payment.png',
  'previewUrl': '',
  'status': 'recognized',
  'transactionTime': '2026-07-18T04:30:00.000Z',
  'type': 'expense',
  'amountMinor': 3580,
  'amount': '35.80',
  'currency': 'CNY',
  'merchantName': 'Mountain Cafe',
  'confidence': .92,
};
final testRecognitionItem = RecognitionItem.fromJson(testRecognitionItemJson);

const testRecognitionReviewJson = <String, dynamic>{
  'job': testRecognitionJobJson,
  'items': [testRecognitionItemJson],
};
final testRecognitionReview = RecognitionReview.fromJson(
  testRecognitionReviewJson,
);

const testNotificationCapture = NotificationCaptureItem(
  id: 'capture-1',
  platform: 'alipay',
  notificationPostedAt: '2026-07-18T04:30:00.000Z',
  amountMinor: 1880,
  currency: 'CNY',
  transactionTime: '2026-07-18T04:30:00.000Z',
  confidenceBasisPoints: 9500,
  merchantName: 'Mountain Cafe',
  description: 'Alipay payment notification',
  categoryId: 'food',
  paymentMethod: 'Alipay',
  duplicateStatus: 'possible_duplicate',
  duplicateAssessmentDigest: 'assessment-1',
  status: 'reviewing',
);

const testNotificationCapturePage = NotificationCapturePage(
  items: [testNotificationCapture],
  pagination: Pagination(page: 1, limit: 20, total: 1, totalPages: 1),
  pendingCount: 1,
);

// Order details are kept off the default fixtures above; these are the
// variants for a shopping-app payment whose goods the server recognised.
const testOrderDetails = OrderDetails(
  shopName: 'Harbor Home Store',
  items: [
    OrderItem(
      name: 'Thick bin bags',
      spec: '128 pcs 45x50cm',
      quantity: 2,
      priceMinor: 1880,
    ),
    OrderItem(name: 'Dish sponge'),
  ],
);

const testOrderTransaction = TransactionItem(
  id: 'tx-1',
  type: 'expense',
  amountMinor: 3580,
  amount: '35.80',
  currency: 'CNY',
  merchantName: 'Harbor Home Store',
  description: 'Bin bags and 1 more',
  categoryId: 'food',
  categoryName: 'Food',
  categoryColor: '#f97316',
  transactionTime: '2026-07-18T04:30:00.000Z',
  source: 'taobao',
  paymentMethod: 'Taobao',
  currentRevisionId: 'revision-1',
  revisionNumber: 1,
  orderDetails: testOrderDetails,
);

const testOrderCapture = NotificationCaptureItem(
  id: 'capture-order',
  platform: 'taobao',
  captureMethod: 'payment_page',
  notificationPostedAt: '2026-07-18T04:30:00.000Z',
  amountMinor: 3580,
  currency: 'CNY',
  transactionTime: '2026-07-18T04:30:00.000Z',
  confidenceBasisPoints: 9500,
  merchantName: 'Harbor Home Store',
  description: 'Bin bags and 1 more',
  categoryId: 'food',
  paymentMethod: 'Taobao',
  duplicateStatus: 'unique',
  status: 'reviewing',
  orderDetails: testOrderDetails,
);
