import 'package:flutter/material.dart';

/// Plays once when it first appears: [builder] gets 0 rising to 1. Shows the
/// end at once when the system asks for no animations.
class ZeGrow extends StatelessWidget {
  const ZeGrow({
    super.key,
    required this.builder,
    this.duration = const Duration(milliseconds: 620),
    this.curve = Curves.easeOutCubic,
  });

  final Widget Function(BuildContext context, double t) builder;
  final Duration duration;
  final Curve curve;

  @override
  Widget build(BuildContext context) => TweenAnimationBuilder<double>(
    tween: Tween(begin: 0, end: 1),
    duration: MediaQuery.disableAnimationsOf(context)
        ? Duration.zero
        : duration,
    curve: curve,
    builder: (context, t, _) => builder(context, t),
  );
}
