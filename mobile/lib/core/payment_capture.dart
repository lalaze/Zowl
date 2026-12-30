import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import 'l10n.dart';

/// Every app the capture can read, in the order the settings list them.
/// `platform` is the name the native side uses.
List<({String platform, String label, String subtitle})>
get paymentCaptureSources => [
  (
    platform: 'alipay',
    label: tr('Alipay', '支付宝'),
    subtitle: tr('Payment success pages', '支付成功页'),
  ),
  (
    platform: 'wechat',
    label: tr('WeChat Pay', '微信支付'),
    subtitle: tr('Payment success pages', '支付成功页'),
  ),
  (
    platform: 'taobao',
    label: tr('Taobao', '淘宝'),
    subtitle: tr('Experimental · Cashier and result page', '实验性 · 收银台与支付结果页'),
  ),
  (
    platform: 'pinduoduo',
    label: tr('Pinduoduo', '拼多多'),
    subtitle: tr(
      'Experimental · Order panel and success notice',
      '实验性 · 下单面板与成功提示',
    ),
  ),
  (
    platform: 'jd',
    label: tr('JD.com', '京东'),
    subtitle: tr('Experimental · Order payment success page', '实验性 · 订单支付成功页'),
  ),
  (
    platform: 'pupu',
    label: tr('Pupu', '朴朴'),
    subtitle: tr(
      'Experimental · Checkout and payment-complete page',
      '实验性 · 结算页与支付完成页',
    ),
  ),
  (
    platform: 'xianyu',
    label: tr('Xianyu', '闲鱼'),
    subtitle: tr('Experimental · Cashier and result page', '实验性 · 收银台与支付结果页'),
  ),
  (
    platform: 'cmb',
    label: tr('China Merchants Bank', '招商银行'),
    subtitle: tr('Experimental · Successful outgoing transfers', '实验性 · 成功转出'),
  ),
];

class PaymentCaptureDiagnostic {
  const PaymentCaptureDiagnostic({
    required this.platform,
    required this.parserId,
    required this.parserVersion,
    required this.outcome,
    required this.count,
    this.reason,
  });

  final String platform;
  final String parserId;
  final int parserVersion;
  final String outcome;
  final String? reason;
  final int count;

  factory PaymentCaptureDiagnostic.fromMap(Map<dynamic, dynamic> map) =>
      PaymentCaptureDiagnostic(
        platform: map['platform']?.toString() ?? '',
        parserId: map['parserId']?.toString() ?? '',
        parserVersion: (map['parserVersion'] as num?)?.toInt() ?? 0,
        outcome: map['outcome']?.toString() ?? '',
        reason: map['reason']?.toString(),
        count: (map['count'] as num?)?.toInt() ?? 0,
      );
}

class PaymentCaptureStatus {
  const PaymentCaptureStatus({
    required this.supported,
    required this.enabled,
    this.enabledSources = const {},
    this.queuedCount = 0,
    this.authPaused = false,
    this.orderDetailsEnabled = false,
    this.accessibilityAccessGranted = false,
    this.accessibilityConnected = false,
    this.lastCaptureAt,
    this.syncError,
    this.diagnostics = const [],
  });

  const PaymentCaptureStatus.unsupported()
    : this(supported: false, enabled: false);

  final bool accessibilityAccessGranted;
  final bool accessibilityConnected;

  final bool supported;
  final bool enabled;

  /// The `platform` names from [paymentCaptureSources] that are switched on.
  final Set<String> enabledSources;

  /// Whether order-page text is uploaded so the server can list the goods.
  final bool orderDetailsEnabled;
  final int queuedCount;
  final bool authPaused;
  final int? lastCaptureAt;
  final String? syncError;
  final List<PaymentCaptureDiagnostic> diagnostics;

  factory PaymentCaptureStatus.fromMap(Map<dynamic, dynamic> map) =>
      PaymentCaptureStatus(
        accessibilityAccessGranted: map['accessibilityAccessGranted'] == true,
        accessibilityConnected: map['accessibilityConnected'] == true,
        supported: map['supported'] == true,
        enabled: map['enabled'] == true,
        enabledSources: {
          for (final source in paymentCaptureSources)
            if (map['${source.platform}Enabled'] == true) source.platform,
        },
        orderDetailsEnabled: map['orderDetailsEnabled'] == true,
        queuedCount: (map['queuedCount'] as num?)?.toInt() ?? 0,
        authPaused: map['authPaused'] == true,
        lastCaptureAt: (map['lastCaptureAt'] as num?)?.toInt(),
        syncError: map['syncError']?.toString(),
        diagnostics:
            (map['diagnostics'] as List<dynamic>?)
                ?.whereType<Map<dynamic, dynamic>>()
                .map(PaymentCaptureDiagnostic.fromMap)
                .where(
                  (entry) =>
                      entry.platform.isNotEmpty &&
                      entry.parserId.isNotEmpty &&
                      entry.parserVersion > 0 &&
                      entry.count > 0,
                )
                .toList(growable: false) ??
            const [],
      );
}

abstract class PaymentCaptureBridge {
  Stream<String> get routes;
  Future<PaymentCaptureStatus> getStatus();
  Future<void> openAccessibilitySettings();
  Future<void> requestNotificationPermission();
  Future<PaymentCaptureStatus> setEnabled(bool enabled);
  Future<PaymentCaptureStatus> setSourceEnabled(String platform, bool enabled);
  Future<PaymentCaptureStatus> setOrderDetailsEnabled(bool enabled);
  Future<void> configureSession(String apiBaseUrl, String token, String userId);
  Future<void> pauseSession();
  Future<void> clearSession();
  Future<void> flushNow();
  Future<PaymentCaptureStatus> resetDiagnostics();

  /// Opens the share sheet with the on-device capture log; false when there is none.
  Future<bool> exportCaptureLog();
  Future<String?> takePendingRoute();
}

class SystemPaymentCaptureBridge implements PaymentCaptureBridge {
  SystemPaymentCaptureBridge() {
    if (_supported) {
      _channel.setMethodCallHandler((call) async {
        if (call.method == 'captureRoute' && call.arguments is String) {
          _routes.add(call.arguments as String);
        }
      });
    }
  }

  static const _channel = MethodChannel('com.zowl.mobile/payment_capture');
  final _routes = StreamController<String>.broadcast();

  bool get _supported =>
      !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  Future<T> _invoke<T>(
    String method, {
    dynamic arguments,
    required T fallback,
  }) async {
    if (!_supported) return fallback;
    try {
      final value = await _channel.invokeMethod<T>(method, arguments);
      return value ?? fallback;
    } on MissingPluginException {
      // Unit/widget tests and older installed builds may not have the native
      // capture channel yet. Treat those environments as unsupported.
      return fallback;
    }
  }

  Future<PaymentCaptureStatus> _invokeStatus(
    String method, [
    dynamic arguments,
  ]) async {
    final value = await _invoke<Map<dynamic, dynamic>>(
      method,
      arguments: arguments,
      fallback: const {},
    );
    return value.isEmpty
        ? const PaymentCaptureStatus.unsupported()
        : PaymentCaptureStatus.fromMap(value);
  }

  @override
  Stream<String> get routes => _routes.stream;

  @override
  Future<PaymentCaptureStatus> getStatus() => _invokeStatus('getStatus');

  @override
  Future<void> openAccessibilitySettings() async {
    await _invoke<void>('openAccessibilitySettings', fallback: null);
  }

  @override
  Future<void> requestNotificationPermission() async {
    await _invoke<void>('requestNotificationPermission', fallback: null);
  }

  @override
  Future<PaymentCaptureStatus> setEnabled(bool enabled) =>
      _invokeStatus('setEnabled', {'enabled': enabled});

  @override
  Future<PaymentCaptureStatus> setSourceEnabled(
    String platform,
    bool enabled,
  ) => _invokeStatus('setSourceEnabled', {
    'platform': platform,
    'enabled': enabled,
  });

  @override
  Future<PaymentCaptureStatus> setOrderDetailsEnabled(bool enabled) =>
      _invokeStatus('setOrderDetailsEnabled', {'enabled': enabled});

  @override
  Future<void> configureSession(
    String apiBaseUrl,
    String token,
    String userId,
  ) async {
    await _invoke<void>(
      'configureSession',
      arguments: {'apiBaseUrl': apiBaseUrl, 'token': token, 'userId': userId},
      fallback: null,
    );
  }

  @override
  Future<void> pauseSession() async {
    await _invoke<void>('pauseSession', fallback: null);
  }

  @override
  Future<void> clearSession() async {
    await _invoke<void>('clearSession', fallback: null);
  }

  @override
  Future<void> flushNow() async {
    await _invoke<void>('flushNow', fallback: null);
  }

  @override
  Future<PaymentCaptureStatus> resetDiagnostics() =>
      _invokeStatus('resetDiagnostics');

  @override
  Future<bool> exportCaptureLog() =>
      _invoke<bool>('exportCaptureLog', fallback: false);

  @override
  Future<String?> takePendingRoute() async {
    return _invoke<String?>('takePendingRoute', fallback: null);
  }
}
