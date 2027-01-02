import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/l10n.dart';
import '../../core/providers.dart';
import '../common/owl_motion.dart';
import '../common/page_states.dart';

class SplashScreen extends ConsumerWidget {
  const SplashScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(authControllerProvider);
    if (!session.hasError || session.isLoading) {
      return const Scaffold(body: OwlLoading.splash());
    }
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            child: Column(
              children: [
                ErrorView(
                  error: session.error!,
                  onRetry: () => ref.invalidate(authControllerProvider),
                ),
                TextButton(
                  onPressed: () => context.go('/login'),
                  child: Text(tr('Sign in again', '重新登录')),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
