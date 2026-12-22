import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api.dart';
import '../../core/l10n.dart';
import '../../core/providers.dart';
import '../../core/theme.dart';
import '../common/sky.dart';
import '../common/ze_labels.dart';
import '../common/ze_surfaces.dart';

enum _LoginFailureKind { credentials, network, other }

@immutable
class _LoginFailure {
  const _LoginFailure(this.kind, this.title, this.detail);

  final _LoginFailureKind kind;
  final String title;
  final String detail;

  factory _LoginFailure.from(Object error) => switch (error) {
    // Naming the wrong field would reveal whether the account exists.
    ApiException(code: 'INVALID_CREDENTIALS') => _LoginFailure(
      _LoginFailureKind.credentials,
      tr('Incorrect email or password', '邮箱或密码不正确'),
      tr(
        'Reached the server. Check your email and password',
        '已连上服务器，请检查邮箱和密码',
      ),
    ),
    ApiException(code: 'NETWORK_ERROR') => _LoginFailure(
      _LoginFailureKind.network,
      tr("Can't reach the server", '连不上服务器'),
      tr(
        "Your password wasn't checked. Check your connection and try again",
        '还没核对密码，请检查网络后重试',
      ),
    ),
    _ => _LoginFailure(
      _LoginFailureKind.other,
      tr('Sign-in failed', '登录失败'),
      error is ApiException ? error.message : tr('Try again later', '请稍后重试'),
    ),
  };

  IconData get icon => switch (kind) {
    _LoginFailureKind.credentials => Icons.password_rounded,
    _LoginFailureKind.network => Icons.wifi_off_rounded,
    _LoginFailureKind.other => Icons.error_outline_rounded,
  };
}

class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen> {
  final _formKey = GlobalKey<FormState>();
  final _email = TextEditingController(
    text: kDebugMode ? 'demo@zowl.local' : '',
  );
  final _password = TextEditingController(text: kDebugMode ? 'zowl-demo' : '');
  bool _obscure = true;
  bool _submitting = false;
  final _bannerKey = GlobalKey();
  _LoginFailure? _failure;
  int _attempt = 0;
  bool _flagCredentials = false;

  void _clearFieldErrors(String _) {
    if (_flagCredentials) setState(() => _flagCredentials = false);
  }

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    // The keyboard's done action reaches here even while the button is off.
    if (_submitting) return;
    // A field emptied during the last attempt must show its validator text,
    // and InputDecoration allows only one of `error` and `errorText`.
    if (_flagCredentials) setState(() => _flagCredentials = false);
    if (!_formKey.currentState!.validate()) return;
    setState(() {
      _submitting = true;
      _failure = null;
    });
    try {
      await ref
          .read(authControllerProvider.notifier)
          .login(_email.text.trim(), _password.text);
    } catch (error) {
      if (!mounted) return;
      final failure = _LoginFailure.from(error);
      setState(() {
        _failure = failure;
        _flagCredentials = failure.kind == _LoginFailureKind.credentials;
        _attempt++;
      });
      HapticFeedback.mediumImpact();
      WidgetsBinding.instance.addPostFrameCallback((_) {
        final banner = _bannerKey.currentContext;
        if (banner != null) Scrollable.ensureVisible(banner, alignment: .5);
      });
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = context.ze;
    final palette = SkyPalette.of(context);
    final fieldError = _flagCredentials ? const SizedBox.shrink() : null;
    return Scaffold(
      body: SingleChildScrollView(
        padding: const EdgeInsets.only(bottom: 32),
        child: Column(
          children: [
            SkyBar(
              layout: SkyLayout.login,
              title: const SkyTitle('Zowl', small: true),
              actions: [
                Padding(
                  padding: const EdgeInsets.only(right: 5),
                  child: InkWell(
                    borderRadius: BorderRadius.circular(99),
                    onTap: () => ref
                        .read(languageProvider.notifier)
                        .setLanguage(isZh ? AppLanguage.en : AppLanguage.zh),
                    child: SkyPill(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 12,
                        vertical: 7,
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        spacing: 5,
                        children: [
                          Icon(
                            Icons.translate_rounded,
                            size: 15,
                            color: palette.foreground,
                          ),
                          Text(isZh ? 'English' : '中文'),
                        ],
                      ),
                    ),
                  ),
                ),
              ],
            ),
            SkyHeader(
              layout: SkyLayout.login,
              busy: _submitting,
              padding: EdgeInsets.fromLTRB(
                24,
                0,
                24,
                // The sun reaches higher than the landscape's own share of a
                // wider screen; keep it below the words.
                504 * SkyLayout.scaleFor(MediaQuery.sizeOf(context).width) -
                    268,
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 4,
                children: [
                  Text(
                    tr('Welcome back', '欢迎回来'),
                    style: const TextStyle(
                      fontSize: 28,
                      height: 1.15,
                      fontWeight: FontWeight.w800,
                      letterSpacing: -.4,
                    ),
                  ),
                  Text(
                    tr(
                      'Keep track of everyday life, one transaction at a time.',
                      '一笔一笔，记下日常生活。',
                    ),
                    style: TextStyle(
                      color: palette.muted,
                      fontSize: 14,
                      height: 1.35,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 8, 24, 0),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 440),
                child: Form(
                  key: _formKey,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      ZeSectionHeader(
                        title: tr('Sign in to Zowl', '登录 Zowl'),
                        subtitle: tr(
                          'Your ledger, shared with the web app',
                          '账本与网页版同步',
                        ),
                      ),
                      const SizedBox(height: 16),
                      TextFormField(
                        controller: _email,
                        keyboardType: TextInputType.emailAddress,
                        autofillHints: const [AutofillHints.username],
                        onChanged: _clearFieldErrors,
                        decoration: InputDecoration(
                          error: fieldError,
                          labelText: tr('Email', '邮箱'),
                          prefixIcon: const Icon(Icons.mail_rounded),
                        ),
                        validator: (value) =>
                            value == null || !value.contains('@')
                            ? tr('Enter a valid email address', '请输入有效的邮箱地址')
                            : null,
                      ),
                      const SizedBox(height: 12),
                      TextFormField(
                        controller: _password,
                        obscureText: _obscure,
                        autofillHints: const [AutofillHints.password],
                        onChanged: _clearFieldErrors,
                        decoration: InputDecoration(
                          error: fieldError,
                          labelText: tr('Password', '密码'),
                          prefixIcon: const Icon(Icons.lock_rounded),
                          suffixIcon: IconButton(
                            tooltip: _obscure
                                ? tr('Show password', '显示密码')
                                : tr('Hide password', '隐藏密码'),
                            onPressed: () =>
                                setState(() => _obscure = !_obscure),
                            icon: Icon(
                              _obscure
                                  ? Icons.visibility_rounded
                                  : Icons.visibility_off_rounded,
                            ),
                          ),
                        ),
                        validator: (value) => value?.isNotEmpty == true
                            ? null
                            : tr('Enter your password', '请输入密码'),
                        onFieldSubmitted: (_) => _submit(),
                      ),
                      if (_failure case final failure?) ...[
                        const SizedBox(height: 12),
                        KeyedSubtree(
                          key: _bannerKey,
                          child: _FailureBanner(
                            key: ValueKey(_attempt),
                            failure: failure,
                          ),
                        ),
                      ],
                      const SizedBox(height: 16),
                      FilledButton.icon(
                        onPressed: _submitting ? null : _submit,
                        icon: _submitting
                            ? SizedBox.square(
                                dimension: 18,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: t.onPrimary,
                                ),
                              )
                            : const Icon(Icons.arrow_forward_rounded),
                        label: Text(
                          _submitting
                              ? tr('Signing in…', '正在登录…')
                              : tr('Open Zowl', '进入 Zowl'),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _FailureBanner extends StatelessWidget {
  const _FailureBanner({super.key, required this.failure});

  final _LoginFailure failure;

  @override
  Widget build(BuildContext context) {
    final t = context.ze;
    final banner = Semantics(
      liveRegion: true,
      container: true,
      child: ZeCard(
        tone: ZeTone.danger,
        radius: 14,
        padding: const EdgeInsets.all(12),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          spacing: 10,
          children: [
            Icon(failure.icon, size: 22, color: t.danger),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                spacing: 4,
                children: [
                  Text(
                    failure.title,
                    style: TextStyle(
                      color: t.danger,
                      fontWeight: FontWeight.w800,
                      fontSize: 15,
                    ),
                  ),
                  Text(
                    failure.detail,
                    style: TextStyle(
                      color: t.ink,
                      fontWeight: FontWeight.w600,
                      fontSize: 13,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
    if (MediaQuery.disableAnimationsOf(context)) return banner;
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: 1),
      duration: const Duration(milliseconds: 350),
      child: banner,
      builder: (context, progress, child) => Transform.translate(
        offset: Offset(
          6 * (1 - progress) * math.sin(6 * math.pi * progress),
          0,
        ),
        child: child,
      ),
    );
  }
}
