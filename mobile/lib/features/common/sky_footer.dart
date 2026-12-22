part of 'sky.dart';

/// The far end of the valley, pale on the paper, where a page runs out. It
/// rests on the bottom of the screen when the page is short, and is only
/// reached by scrolling when it is long.
class SkyFooter extends StatelessWidget {
  const SkyFooter({super.key});

  /// Hills and the room above them, without the system or tab bar.
  static const _height = 122.0;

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
    (_Tree.cypress, 60.0, .66),
    (_Tree.round, 79.0, .7),
    (_Tree.cypress, 292.0, .78),
    (_Tree.small, 311.0, .8),
  ];
  static const _house = 134.0;

  @override
  void paint(Canvas canvas, Size size) {
    final stretch = size.width / 360;
    final scale = SkyLayout.scaleFor(size.width);
    canvas.clipRect(Offset.zero & size);
    canvas.save();
    canvas.translate(0, size.height - base - 38 * scale);
    SkyPainter.paintHills(
      canvas,
      stretch,
      scale,
      palette,
      trees: _trees,
      house: _house,
    );
    canvas.restore();
    // Pale, as something far off, and still flat.
    canvas.drawRect(
      Offset.zero & size,
      Paint()..color = paper.withValues(alpha: .58),
    );
    // The lamp in its window is the one thing that carries.
    if (palette.lamp) {
      canvas.translate(0, size.height - base - 38 * scale);
      canvas.scale(stretch, scale);
      SkyPainter.paintLamp(canvas, _house);
    }
  }

  @override
  bool shouldRepaint(_FooterPainter oldDelegate) =>
      oldDelegate.palette != palette ||
      oldDelegate.paper != paper ||
      oldDelegate.base != base;
}
