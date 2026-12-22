part of 'sky.dart';

/// The far end of the valley, pale on the paper, where a page runs out. It
/// rests on the bottom of the screen when the page is short, and is only
/// reached by scrolling when it is long.
class SkyFooter extends StatelessWidget {
  const SkyFooter({super.key});

  /// Hills and the room above them, without the system or tab bar.
  static const _height = 92.0;

  @override
  Widget build(BuildContext context) => SliverFillRemaining(
    hasScrollBody: false,
    child: Align(
      alignment: Alignment.bottomCenter,
      child: RepaintBoundary(
        child: CustomPaint(
          painter: _FooterPainter(
            palette: SkyPalette.of(context),
            paper: context.ze.canvas,
            base: MediaQuery.paddingOf(context).bottom,
          ),
          child: SizedBox(
            width: double.infinity,
            height: _height + MediaQuery.paddingOf(context).bottom,
          ),
        ),
      ),
    ),
  );
}

class _FooterPainter extends CustomPainter {
  const _FooterPainter({
    required this.palette,
    required this.paper,
    required this.base,
  });

  final SkyPalette palette;
  final Color paper;

  /// Height at the bottom that a bar covers.
  final double base;

  static const _trees = [
    (_Tree.cypress, 58.0, .62),
    (_Tree.round, 76.0, .66),
    (_Tree.small, 232.0, .7),
    (_Tree.cypress, 247.0, .74),
  ];

  @override
  void paint(Canvas canvas, Size size) {
    final stretch = size.width / 360;
    final scale = SkyLayout.scaleFor(size.width);
    canvas.save();
    canvas.clipRect(Offset.zero & size);
    canvas.translate(0, size.height - base - 14 * scale);
    SkyPainter.paintHills(
      canvas,
      stretch,
      scale,
      palette,
      trees: _trees,
      house: 108,
    );
    canvas.restore();
    // Washed out towards the text above, so the page still ends in quiet.
    canvas.drawRect(
      Offset.zero & size,
      Paint()
        ..shader = LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [paper.withValues(alpha: .86), paper.withValues(alpha: .5)],
          stops: const [.2, 1],
        ).createShader(Offset.zero & size),
    );
  }

  @override
  bool shouldRepaint(_FooterPainter oldDelegate) =>
      oldDelegate.palette != palette ||
      oldDelegate.paper != paper ||
      oldDelegate.base != base;
}
