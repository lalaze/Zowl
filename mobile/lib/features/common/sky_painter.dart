part of 'sky.dart';

/// What moves a landscape: the page appearing, once, and the page scrolling.
class SkyMotion {
  SkyMotion({required this.arrival, this.scroll})
    : listenable = Listenable.merge([arrival, ?scroll]);

  /// From 0 as the page appears to 1 with everything in its place.
  final Animation<double> arrival;
  final ValueListenable<double>? scroll;
  final Listenable listenable;

  /// [curve]'s progress over the part of the arrival from [start] to [end].
  double at(double start, double end, Curve curve) => curve.transform(
    ((arrival.value - start) / (end - start)).clamp(0.0, 1.0),
  );

  /// How far something sinks as the page scrolls, by its [rate]. What is far
  /// away keeps up with the reader for longest.
  double sink(double rate) => math.min(scroll?.value ?? 0, 140) * rate;
}

/// The sky, its sun or moon, the hills, and the paper hill in front.
class SkyPainter extends CustomPainter {
  SkyPainter({
    required this.palette,
    required this.layout,
    this.paper,
    this.top = 0,
    this.bleed = 1,
    this.landscape = true,
    this.motion,
  }) : super(repaint: motion?.listenable);

  final SkyPalette palette;
  final SkyLayout layout;

  /// Colour of the page below; null leaves the hills uncovered.
  final Color? paper;

  /// How far below the top of the screen this canvas starts. The bar and the
  /// header below it each paint their own slice of one sky.
  final double top;

  /// Sky painted above the canvas, so no seam or overscroll gap shows.
  final double bleed;

  /// False paints only the sky: the bar above a header, or a chart's backdrop.
  final bool landscape;

  /// Null for a landscape that stands still.
  final SkyMotion? motion;

  @override
  void paint(Canvas canvas, Size size) {
    final width = size.width;
    final stretch = width / 360;
    final scale = SkyLayout.scaleFor(width);
    double up(double value) => size.height - value * scale;
    final radius = layout.sunRadius * scale;
    // Without an owl in front, the sun is small and already low.
    final rise = layout.owl == null ? 0.0 : palette.rise * radius;
    final place = Offset(layout.sun.dx * stretch, up(layout.sun.dy) - rise);
    // A strip has little sky to move in.
    final reach = (layout.owl == null ? .35 : 1.0) * scale;
    final below = 1 - (motion?.at(0, .9, Curves.easeOutCubic) ?? 1);
    final sun = place.translate(
      0,
      30 * reach * below + (motion?.sink(.34) ?? 0) * reach / scale,
    );
    paintSky(
      canvas,
      size,
      clear: landscape
          ? Rect.fromCircle(center: place, radius: radius * 1.3)
          : null,
      floor: landscape
          ? up(layout.horizon + 62 * layout.hillScale)
          : double.infinity,
    );
    if (!landscape) return;

    canvas.save();
    canvas.clipRect(Rect.fromLTRB(0, -bleed, width, size.height));
    paintSun(
      canvas,
      sun,
      radius,
      palette,
      halo: _within(layout.halo, place.dy / radius),
      glow: motion?.at(.25, 1, Curves.easeOut) ?? 1,
    );
    canvas.restore();
    for (final (x, y, s) in layout.clouds) {
      final drift = 1 - (motion?.at(0, 1, Curves.easeOutQuart) ?? 1);
      paintCloud(
        canvas,
        Offset(
          x * stretch + (x < 180 ? -18 : 18) * drift,
          up(y) + (motion?.sink(.24) ?? 0),
        ),
        s * scale,
        palette,
      );
    }
    if (layout.flock case final flock? when palette.birds) {
      _paintBirds(
        canvas,
        Offset(
          flock.dx * stretch - 26 * below,
          up(flock.dy) + 10 * below + (motion?.sink(.12) ?? 0),
        ),
        scale,
        palette,
      );
    }

    canvas.save();
    canvas.clipRect(Offset.zero & size);
    canvas.translate(0, up(layout.horizon));
    paintHills(
      canvas,
      stretch,
      scale * layout.hillScale,
      palette,
      pan: layout.pan,
      trees: layout.trees,
      house: layout.owl == null ? null : layout.house,
      drop: motion == null
          ? null
          : (depth) =>
                (1 -
                        motion!.at(
                          .1 * depth,
                          .7 + .1 * depth,
                          Curves.easeOutCubic,
                        )) *
                    (14 - 8 * depth) *
                    reach +
                motion!.sink(.28 - .24 * depth) * layout.hillScale,
    );
    canvas.restore();

    if (paper case final paper?) {
      canvas.save();
      canvas.translate(0, up(layout.crest));
      canvas.scale(stretch, scale);
      _fillPaperHill(canvas, layout._hill, layout.crest + 1, palette, paper);
      canvas.restore();
      if (layout.owl case final owl?) {
        canvas.drawOval(
          Rect.fromCenter(
            center: Offset(owl.dx * stretch, up(owl.dy) + 1.5),
            width: layout.owlSize * scale * .54,
            height: layout.owlSize * scale * .044,
          ),
          Paint()..color = _shade(paper).withValues(alpha: .16),
        );
      }
    }
  }

  /// The rings of light, drawn in where the bar above would cut them flat.
  static (double, double) _within((double, double) halo, double room) {
    final outer = math.max(1.0, math.min(halo.$2, room - .02));
    return (1 + (outer - 1) * (halo.$1 - 1) / (halo.$2 - 1), outer);
  }

  static Color _shade(Color paper) =>
      paper.computeLuminance() > .5 ? const Color(0xff1e2230) : Colors.black;

  /// Paints the sky, with no star inside [clear] or below [floor].
  void paintSky(
    Canvas canvas,
    Size size, {
    Rect? clear,
    double floor = double.infinity,
  }) {
    final width = size.width;
    final rect = Rect.fromLTRB(0, -bleed, width, size.height);
    canvas.drawRect(
      rect,
      Paint()
        ..shader = LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: palette.sky,
          stops: const [0, .45, .8, 1],
        ).createShader(Rect.fromLTWH(0, -top, width, layout.skyHeight)),
    );
    final stretch = width / 360;
    canvas.save();
    canvas.clipRect(Offset.zero & size);
    // The bar has none: it closes over the sky as the page scrolls.
    for (final (x, y, r) in _stars.take(top == 0 ? 0 : palette.stars)) {
      final at = Offset(x * stretch, y);
      if (y > layout.starFloor ||
          at.dy > floor ||
          (clear?.contains(at) ?? false)) {
        continue;
      }
      final paint = Paint()
        ..color = palette.sun.withValues(alpha: r > 1.3 ? .85 : .5);
      r > 2
          ? canvas.drawPath(_star(at, r * 2.4), paint)
          : canvas.drawCircle(at, r, paint);
    }
    canvas.restore();
  }

  /// Clear of the text on the left and the controls on the right.
  static const _stars = [
    (252.0, 20.0, 2.2),
    (350.0, 60.0, 1.4),
    (196.0, 146.0, 1.5),
    (348.0, 9.0, 1.2),
    (150.0, 158.0, 1.2),
    (92.0, 144.0, 1.4),
    (222.0, 170.0, 1.8),
    (300.0, 58.0, 1.2),
    (276.0, 40.0, 1.0),
    (340.0, 104.0, 1.6),
    (178.0, 176.0, 1.0),
    (120.0, 170.0, 1.0),
  ];

  static Path _star(Offset at, double r) => Path()
    ..moveTo(at.dx, at.dy - r)
    ..quadraticBezierTo(at.dx, at.dy, at.dx + r, at.dy)
    ..quadraticBezierTo(at.dx, at.dy, at.dx, at.dy + r)
    ..quadraticBezierTo(at.dx, at.dy, at.dx - r, at.dy)
    ..quadraticBezierTo(at.dx, at.dy, at.dx, at.dy - r)
    ..close();

  /// The sun or moon in its two rings of light.
  static void paintSun(
    Canvas canvas,
    Offset center,
    double radius,
    SkyPalette palette, {
    (double, double) halo = const (1.25, 1.55),
    double glow = 1,
  }) {
    for (final (reach, alpha) in [(halo.$2, .12), (halo.$1, .18)]) {
      canvas.drawCircle(
        center,
        radius * (1 + (reach - 1) * glow),
        Paint()
          ..color = palette.halo.withValues(
            alpha: alpha * palette.haloStrength * glow,
          ),
      );
    }
    canvas.drawCircle(center, radius, Paint()..color = palette.sun);
    if (!palette.moon) return;
    // A crescent of shade along the right, and craters clear of the owl.
    canvas.save();
    canvas.translate(center.dx, center.dy);
    canvas.scale(radius);
    canvas.clipPath(
      Path()..addOval(Rect.fromCircle(center: Offset.zero, radius: 1)),
    );
    canvas.drawPath(
      Path()
        ..fillType = PathFillType.evenOdd
        ..addRect(const Rect.fromLTRB(-1.2, -1.2, 1.2, 1.2))
        ..addOval(
          Rect.fromCircle(center: const Offset(-.12, -.08), radius: .98),
        ),
      Paint()..color = const Color(0xfff6d9a6),
    );
    final crater = Paint()..color = const Color(0xffefcf9a);
    for (final (x, y, r) in const [
      (-.2, -.74, .13),
      (.12, -.86, .05),
      (.62, -.5, .1),
      (-.8, -.18, .09),
      (-.7, -.42, .045),
      (.78, -.12, .06),
    ]) {
      canvas.drawCircle(Offset(x, y), r, crater);
    }
    canvas.restore();
  }

  static void paintCloud(
    Canvas canvas,
    Offset at,
    double scale,
    SkyPalette palette,
  ) {
    canvas.save();
    canvas.translate(at.dx, at.dy);
    canvas.scale(scale);
    canvas.drawPath(
      Path()
        ..moveTo(0, 10)
        ..cubicTo(0, 5, 4, 2, 9, 2)
        ..lineTo(16, 2)
        ..cubicTo(22, -8, 40, -9, 47, -1)
        ..cubicTo(50, 2, 51, 6, 51, 10)
        ..cubicTo(51, 11, 50, 11.5, 49, 11.5)
        ..lineTo(2, 11.5)
        ..quadraticBezierTo(0, 11.5, 0, 10)
        ..close(),
      Paint()..color = palette.cloud,
    );
    canvas.drawPath(
      Path()
        ..moveTo(0, 10)
        ..quadraticBezierTo(1, 7.5, 5, 7.5)
        ..lineTo(34, 7.5)
        ..quadraticBezierTo(44, 7.5, 50.4, 5)
        ..quadraticBezierTo(51, 7.5, 51, 10)
        ..quadraticBezierTo(51, 11.5, 49, 11.5)
        ..lineTo(2, 11.5)
        ..quadraticBezierTo(0, 11.5, 0, 10)
        ..close(),
      Paint()..color = palette.cloudShade,
    );
    canvas.restore();
  }

  /// Hills around the origin's horizon line.
  static void paintHills(
    Canvas canvas,
    double stretch,
    double scale,
    SkyPalette palette, {
    double pan = 0,
    List<(_Tree, double, double)> trees = SkyLayout._grove,
    double? house,
    double Function(double depth)? drop,
  }) {
    void fill(Path path, Color color) =>
        canvas.drawPath(path, Paint()..color = color);
    // Looking along the valley moves what is near more than what is far.
    void layer(double depth, VoidCallback paint) {
      canvas.save();
      canvas.translate(0, drop?.call(depth) ?? 0);
      canvas.scale(stretch, scale);
      canvas.translate(pan * depth, 0);
      paint();
      canvas.restore();
    }

    void plant(bool Function(double x) here) {
      for (final (kind, x, size) in trees) {
        if (!here(x)) continue;
        _paintTree(
          canvas,
          Offset(
            x * stretch,
            scale * _rootOf(x) + (drop?.call(x < _nearHill ? 1 : .7) ?? 0),
          ),
          size * scale,
          palette,
          kind,
        );
      }
    }

    layer(.15, () {
      fill(
        Path()
          ..moveTo(-60, 10)
          ..cubicTo(40, -8, 110, -32, 170, -45)
          ..cubicTo(204, -52, 236, -47, 262, -37)
          ..cubicTo(300, -24, 336, -36, 420, -44)
          ..lineTo(420, 90)
          ..lineTo(-60, 90)
          ..close(),
        palette.haze,
      );
    });
    layer(.3, () {
      canvas.drawPath(
        Path()
          ..moveTo(-60, 22)
          ..cubicTo(10, -24, 80, -38, 138, -38)
          ..cubicTo(200, -38, 262, -18, 330, 4)
          ..lineTo(330, 90)
          ..lineTo(-60, 90)
          ..close(),
        // Fades into the haze lying in the valley.
        Paint()
          ..shader = LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [palette.far, palette.haze],
          ).createShader(const Rect.fromLTRB(0, -30, 360, 14)),
      );
      fill(
        Path()
          ..moveTo(128, -38)
          ..cubicTo(200, -39, 262, -18, 330, 4)
          ..cubicTo(262, -14, 200, -34.5, 128, -38)
          ..close(),
        palette.farLit,
      );
      if (house != null && palette.lamp) _paintHouse(canvas, house, palette);
    });
    if (palette.mist) layer(.36, () => _paintMist(canvas, palette));
    layer(.45, () {
      fill(
        Path()
          ..moveTo(238, 4)
          ..cubicTo(276, -26, 316, -38, 352, -36)
          ..lineTo(420, -28)
          ..lineTo(420, 80)
          ..lineTo(238, 80)
          ..close(),
        palette.ridge,
      );
      fill(
        Path()
          ..moveTo(238, 4)
          ..cubicTo(276, -26, 316, -38, 352, -36)
          ..cubicTo(316, -35, 280, -22, 238, 4)
          ..close(),
        palette.farLit.withValues(alpha: .55),
      );
    });
    plant((x) => x >= _nearHill);
    layer(.7, () {
      fill(
        Path()
          ..moveTo(96, 40)
          ..cubicTo(150, 6, 226, -6, 300, -6)
          ..cubicTo(330, -6, 350, -3, 420, 7)
          ..lineTo(420, 120)
          ..lineTo(96, 120)
          ..close(),
        palette.field,
      );
      fill(
        Path()
          ..moveTo(140, 62)
          ..cubicTo(200, 14, 276, -1, 420, 1)
          ..lineTo(420, 3.5)
          ..cubicTo(286, 3, 226, 22, 160, 66)
          ..close(),
        palette.furrow,
      );
      fill(
        Path()
          ..moveTo(196, 90)
          ..cubicTo(244, 34, 300, 10, 420, 3)
          ..lineTo(420, 6)
          ..cubicTo(312, 16, 262, 44, 220, 92)
          ..close(),
        palette.furrow,
      );
    });
    plant((x) => x < _nearHill);
    layer(1, () {
      fill(
        Path()
          ..moveTo(-60, 40)
          ..cubicTo(10, 2, 64, -5, 96, -3)
          ..cubicTo(160, 1, 210, 40, 262, 86)
          ..lineTo(262, 120)
          ..lineTo(-60, 120)
          ..close(),
        palette.near,
      );
      fill(
        Path()
          ..moveTo(60, -3.4)
          ..cubicTo(130, -7, 186, 20, 262, 86)
          ..cubicTo(190, 30, 132, 2, 60, -3.4)
          ..close(),
        palette.nearLit,
      );
    });
  }

  /// Trees left of this stand on the near hill, the others in the field.
  static const _nearHill = 150.0;

  /// Where a tree at [x] is rooted. The field climbs towards the right.
  static double _rootOf(double x) => switch (x) {
    < _nearHill => -1,
    < 250 => 1,
    _ => -7,
  };

  /// Two thin banks of mist lying in the valley, drawn out to a point.
  static void _paintMist(Canvas canvas, SkyPalette palette) {
    final paint = Paint()..color = palette.sky.last.withValues(alpha: .55);
    for (final (left, y, width) in const [
      (70.0, -12.0, 190.0),
      (-90.0, -5.0, 230.0),
    ]) {
      canvas.drawPath(
        Path()
          ..moveTo(left, y)
          ..quadraticBezierTo(left + width * .4, y - 11, left + width, y)
          ..quadraticBezierTo(left + width * .5, y + 5, left, y)
          ..close(),
        paint,
      );
    }
  }

  /// A house on the far hill at [x], its window lit.
  static void _paintHouse(Canvas canvas, double x, SkyPalette palette) {
    // The far hill's crest runs almost level where houses stand.
    canvas.save();
    canvas.translate(x, _farCrest(x));
    canvas.drawPath(
      Path()
        ..moveTo(-6.5, 5)
        ..lineTo(-6.5, -6)
        ..lineTo(-8.5, -6)
        ..lineTo(0, -13.5)
        ..lineTo(3.4, -10.5)
        ..lineTo(3.4, -13.5)
        ..lineTo(5.6, -13.5)
        ..lineTo(5.6, -8.5)
        ..lineTo(8.5, -6)
        ..lineTo(6.5, -6)
        ..lineTo(6.5, 5)
        ..close(),
      Paint()..color = palette.near,
    );
    canvas.restore();
    paintLamp(canvas, x);
  }

  static double _farCrest(double x) =>
      -33 + math.pow((x - 118).abs() / 78, 2) * 13.0;

  /// The lit window of the house at [x].
  static void paintLamp(Canvas canvas, double x) => canvas.drawRRect(
    RRect.fromRectAndRadius(
      Rect.fromLTWH(x - 2.2, _farCrest(x) - 5, 4.4, 5),
      const Radius.circular(1),
    ),
    Paint()..color = const Color(0xffffc65c),
  );

  /// Three birds gliding, each two strokes of a wing.
  static void _paintBirds(
    Canvas canvas,
    Offset at,
    double scale,
    SkyPalette palette,
  ) {
    final paint = Paint()
      ..color = palette.foreground.withValues(alpha: .6)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.5
      ..strokeCap = StrokeCap.round;
    canvas.save();
    canvas.translate(at.dx, at.dy);
    canvas.scale(scale);
    for (final (x, y, span) in const [
      (0.0, 0.0, 6.0),
      (15.0, -7.0, 5.0),
      (25.0, 2.0, 4.0),
    ]) {
      canvas.drawPath(
        Path()
          ..moveTo(x - span, y - span * .35)
          ..quadraticBezierTo(x - span * .4, y - span * .6, x, y)
          ..quadraticBezierTo(
            x + span * .4,
            y - span * .6,
            x + span,
            y - span * .35,
          ),
        paint,
      );
    }
    canvas.restore();
  }

  /// The grove of three, for scenes that place it as one.
  static void paintTrees(
    Canvas canvas,
    Offset at,
    double scale,
    SkyPalette palette,
  ) {
    for (final (kind, dx) in const [
      (_Tree.round, -21.0),
      (_Tree.cypress, 0.0),
      (_Tree.small, 18.0),
    ]) {
      _paintTree(canvas, at.translate(dx * scale, 0), scale, palette, kind);
    }
  }

  /// A tree rooted just below [at], for the ground to be painted over its
  /// foot. The sun stands to its right.
  static void _paintTree(
    Canvas canvas,
    Offset at,
    double scale,
    SkyPalette palette,
    _Tree kind,
  ) {
    void fill(Path path, Color color) =>
        canvas.drawPath(path, Paint()..color = color);
    void crown(Offset center, double radius, Color shade, Color lit) {
      canvas.drawCircle(center, radius, Paint()..color = shade);
      final x = center.dx + radius * .41;
      final reach = radius * .91;
      fill(
        Path()
          ..moveTo(x, center.dy - reach)
          ..arcToPoint(
            Offset(x, center.dy + reach),
            radius: Radius.circular(radius),
          )
          ..quadraticBezierTo(x - 2, center.dy, x, center.dy - reach)
          ..close(),
        lit,
      );
    }

    canvas.save();
    canvas.translate(at.dx, at.dy);
    canvas.scale(scale);
    canvas.drawLine(
      const Offset(0, 14),
      const Offset(0, -20),
      Paint()
        ..color = palette.cypress
        ..strokeWidth = 3.6,
    );
    switch (kind) {
      case _Tree.round:
        crown(
          const Offset(0, -27),
          14.5,
          palette.roundTree,
          palette.roundTreeLit,
        );
      case _Tree.small:
        crown(
          const Offset(0, -18),
          8.8,
          palette.smallTree,
          palette.smallTreeLit,
        );
      case _Tree.cypress:
        fill(
          Path()
            ..moveTo(0, -52)
            ..cubicTo(5, -44, 8.2, -33, 8.2, -25)
            ..cubicTo(8.2, -17, 4.5, -14, 0, -14)
            ..cubicTo(-4.5, -14, -8.2, -17, -8.2, -25)
            ..cubicTo(-8.2, -33, -5, -44, 0, -52)
            ..close(),
          palette.cypress,
        );
        fill(
          Path()
            ..moveTo(0, -52)
            ..cubicTo(5, -44, 8.2, -33, 8.2, -25)
            ..cubicTo(8.2, -17, 4.5, -14, 0, -14)
            ..quadraticBezierTo(4.4, -30, 0, -52)
            ..close(),
          palette.cypressLit,
        );
    }
    canvas.restore();
  }

  /// Fills a paper hill whose crest is at the origin, with a grassy verge
  /// behind its edge.
  static void _fillPaperHill(
    Canvas canvas,
    _PaperHill hill,
    double bottom,
    SkyPalette palette,
    Color paper,
  ) {
    // Short of the paper's bottom, or it would show there as a hairline.
    canvas.drawPath(_verge(hill, bottom - 1), Paint()..color = palette.verge);
    canvas.drawPath(_paperHill(hill, bottom), Paint()..color = paper);
  }

  /// The verge follows the paper hill, a little higher where it faces the sun.
  static Path _verge(_PaperHill hill, double bottom) {
    final path = Path();
    switch (hill) {
      case _PaperHill.slope:
        path
          ..moveTo(0, 20)
          ..cubicTo(70, 23, 150, 14, 214, 0)
          ..cubicTo(250, -8, 300, -7, 360, 14);
      case _PaperHill.gentle:
        path
          ..moveTo(0, 12)
          ..cubicTo(90, 15, 180, 8, 250, -2)
          ..cubicTo(290, -7, 330, -3, 360, 8);
      case _PaperHill.dome:
        path
          ..moveTo(0, 24)
          ..cubicTo(80, 2, 130, -5, 190, -5)
          ..cubicTo(262, -5, 312, 8, 360, 27);
    }
    return path
      ..lineTo(360, bottom)
      ..lineTo(0, bottom)
      ..close();
  }

  /// The gentle hill's line from left to right, its crest at height [y].
  static void traceSlope(Path path, double stretch, double scale, double y) {
    Offset at(double dx, double dy) => Offset(dx * stretch, y + dy * scale);
    void curve(Offset a, Offset b, Offset to) =>
        path.cubicTo(a.dx, a.dy, b.dx, b.dy, to.dx, to.dy);
    final start = at(0, 18);
    path.moveTo(start.dx, start.dy);
    curve(at(90, 22), at(180, 14), at(250, 3));
    curve(at(290, -2), at(330, 2), at(360, 12));
  }

  /// A hill whose crest is at the origin, filled down to [bottom].
  static Path _paperHill(_PaperHill hill, double bottom) {
    final path = Path();
    switch (hill) {
      case _PaperHill.slope:
        path
          ..moveTo(0, 26)
          ..cubicTo(70, 30, 150, 22, 214, 6)
          ..cubicTo(250, -3, 300, -3, 360, 18);
      case _PaperHill.gentle:
        traceSlope(path, 1, 1, 0);
      case _PaperHill.dome:
        path
          ..moveTo(0, 30)
          ..cubicTo(80, 8, 130, 0, 190, 0)
          ..cubicTo(260, 0, 310, 14, 360, 34);
    }
    return path
      ..lineTo(360, bottom)
      ..lineTo(0, bottom)
      ..close();
  }

  /// Paints the signature gentle paper hill along the bottom edge of a sky canvas.
  static void paintPaperHill(
    Canvas canvas,
    Size size,
    SkyPalette palette,
    Color paper, {
    double crest = 22,
  }) {
    final stretch = size.width / 360;
    final scale = SkyLayout.scaleFor(size.width);
    canvas.save();
    canvas.translate(0, size.height - crest * scale);
    canvas.scale(stretch, scale);
    _fillPaperHill(canvas, _PaperHill.gentle, crest + 2, palette, paper);
    canvas.restore();
  }

  @override
  bool shouldRepaint(SkyPainter oldDelegate) =>
      oldDelegate.palette != palette ||
      oldDelegate.layout != layout ||
      oldDelegate.paper != paper ||
      oldDelegate.top != top ||
      oldDelegate.landscape != landscape ||
      oldDelegate.motion != motion;
}
