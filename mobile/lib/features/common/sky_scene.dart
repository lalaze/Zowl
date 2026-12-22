part of 'sky.dart';

/// Colours of one hour's landscape. The shapes are the same all day; only
/// these change.
@immutable
class SkyPalette {
  const SkyPalette({
    required this.sky,
    required this.sun,
    Color? halo,
    this.haloStrength = 1,
    required this.haze,
    required this.far,
    required this.farLit,
    required this.ridge,
    required this.near,
    required this.nearLit,
    required this.field,
    required this.furrow,
    required this.roundTree,
    required this.roundTreeLit,
    required this.cypress,
    required this.cypressLit,
    required this.smallTree,
    required this.smallTreeLit,
    required this.cloud,
    required this.cloudShade,
    required this.verge,
    required this.foreground,
    required this.muted,
    this.stars = 0,
    this.moon = false,
    this.rise = 0,
    this.mist = false,
    this.birds = false,
    this.lamp = false,
  }) : halo = halo ?? sun;

  /// From the top of the screen to the horizon.
  final List<Color> sky;
  final Color sun;

  /// The two flat rings of light around the sun or moon.
  final Color halo;
  final double haloStrength;

  /// Back to front: the palest hills, the wide hill at the back left, the
  /// ridge behind the field, the hill at the front left, and the field on the
  /// right with its furrows. The lit colours are the sides facing the sun.
  final Color haze;
  final Color far;
  final Color farLit;
  final Color ridge;
  final Color near;
  final Color nearLit;
  final Color field;
  final Color furrow;
  final Color roundTree;
  final Color roundTreeLit;
  final Color cypress;
  final Color cypressLit;
  final Color smallTree;
  final Color smallTreeLit;
  final Color cloud;
  final Color cloudShade;

  /// The grassy edge between the landscape and the paper hill.
  final Color verge;

  /// Text and icons on the sky.
  final Color foreground;
  final Color muted;

  /// How many of the sky's stars are out.
  final int stars;
  final bool moon;

  /// How high the sun stands behind the owl, in radii against midday.
  final double rise;

  /// What belongs to the hour: mist in the valley, birds over the hills, a
  /// house on the far hill with its lamp lit.
  final bool mist;
  final bool birds;
  final bool lamp;

  bool get onDark => foreground == Colors.white;

  /// Backing for controls on the sky, so they stay readable in front of the
  /// sun or a cloud.
  Color get frost => Colors.white.withValues(alpha: onDark ? .18 : .55);

  /// Error text on the sky.
  Color get danger =>
      onDark ? const Color(0xffffc2c9) : const Color(0xffa3122a);

  /// Status bar icons on this sky; the system bar below is the page's own.
  SystemUiOverlayStyle get overlay => SystemUiOverlayStyle(
    statusBarColor: Colors.transparent,
    statusBarIconBrightness: onDark ? Brightness.light : Brightness.dark,
    statusBarBrightness: onDark ? Brightness.dark : Brightness.light,
  );

  static SkyPalette of(BuildContext context) {
    final t = context.ze;
    return forTime(t.time, dark: t.dark);
  }

  static SkyPalette forTime(
    SceneTime time, {
    required bool dark,
  }) => switch (time) {
    SceneTime.dawn => dark ? _dawnDark : _dawn,
    SceneTime.day => dark ? _dayDark : _day,
    SceneTime.dusk => dark ? _duskDark : _dusk,
    // Night is dark already, so both themes share it but for the paper's edge.
    SceneTime.night => dark ? _nightDark : _night,
  };

  static const _ink = Color(0xff1e2230);

  static const _dawn = SkyPalette(
    sky: [
      Color(0xfffdc1b9),
      Color(0xfffbd2c2),
      Color(0xfffde5c9),
      Color(0xfffff0cf),
    ],
    sun: Color(0xfffc8452),
    haze: Color(0xffecc9c4),
    far: Color(0xffcdb3bd),
    farLit: Color(0xfff3cdb4),
    ridge: Color(0xff9aa083),
    near: Color(0xff84966a),
    nearLit: Color(0xffa9ad72),
    field: Color(0xffbab773),
    furrow: Color(0xffecd88f),
    roundTree: Color(0xff7f8a4e),
    roundTreeLit: Color(0xffa9a85c),
    cypress: Color(0xff5f6d58),
    cypressLit: Color(0xff7f8664),
    smallTree: Color(0xff97a057),
    smallTreeLit: Color(0xffbdb566),
    cloud: Color(0xfffff3e2),
    cloudShade: Color(0xfff8d9c8),
    verge: Color(0xffe6d3a6),
    foreground: _ink,
    muted: Color(0xff594639),
    rise: -.34,
    mist: true,
  );

  static const _day = SkyPalette(
    sky: [
      Color(0xff88ccf3),
      Color(0xffa0daf0),
      Color(0xffc4eeea),
      Color(0xffe6f5dc),
    ],
    sun: Color(0xfffdc75a),
    halo: Color(0xfffff3b8),
    haloStrength: 2.2,
    haze: Color(0xffb4dfe0),
    far: Color(0xff8fc9cf),
    farLit: Color(0xffc3e4cf),
    ridge: Color(0xff62a079),
    near: Color(0xff5f9862),
    nearLit: Color(0xff86b266),
    field: Color(0xffadc35e),
    furrow: Color(0xffdfdd78),
    roundTree: Color(0xff6b9548),
    roundTreeLit: Color(0xff94b454),
    cypress: Color(0xff38606a),
    cypressLit: Color(0xff4f7f78),
    smallTree: Color(0xff93b152),
    smallTreeLit: Color(0xffbccb63),
    cloud: Color(0xffffffff),
    cloudShade: Color(0xffd5ebf1),
    verge: Color(0xffdbe3a4),
    foreground: _ink,
    muted: Color(0xff31414f),
    birds: true,
  );

  static const _dusk = SkyPalette(
    sky: [
      Color(0xff2a1b42),
      Color(0xff582b5c),
      Color(0xffb85a70),
      Color(0xfff0936a),
    ],
    sun: Color(0xfff4942d),
    haze: Color(0xffa0506f),
    far: Color(0xff7a3f68),
    farLit: Color(0xffc9686a),
    ridge: Color(0xff5c2a4c),
    near: Color(0xff451d40),
    nearLit: Color(0xff743452),
    field: Color(0xff7c4152),
    furrow: Color(0xffdd9a50),
    roundTree: Color(0xff4c2747),
    roundTreeLit: Color(0xffc27a56),
    cypress: Color(0xff331c42),
    cypressLit: Color(0xff64324f),
    smallTree: Color(0xff5f2f4a),
    smallTreeLit: Color(0xffd08c5c),
    cloud: Color(0xffa65c78),
    cloudShade: Color(0xff834568),
    verge: Color(0xffd59a83),
    foreground: Colors.white,
    muted: Color(0xfff0dfe6),
    stars: 5,
    rise: -.2,
    lamp: true,
  );

  static const _night = SkyPalette(
    sky: [
      Color(0xff111634),
      Color(0xff1b2247),
      Color(0xff3d4a7a),
      Color(0xff5a6b9c),
    ],
    sun: Color(0xffffe7c0),
    haloStrength: .56,
    haze: Color(0xff4b5c8e),
    far: Color(0xff405587),
    farLit: Color(0xff7487b3),
    ridge: Color(0xff223c5e),
    near: Color(0xff17304c),
    nearLit: Color(0xff2b4b6e),
    field: Color(0xff2b4c6b),
    furrow: Color(0xff4f7196),
    roundTree: Color(0xff153650),
    roundTreeLit: Color(0xff2d5670),
    cypress: Color(0xff10253f),
    cypressLit: Color(0xff244463),
    smallTree: Color(0xff1a4058),
    smallTreeLit: Color(0xff386480),
    cloud: Color(0xff46568a),
    cloudShade: Color(0xff36457a),
    verge: Color(0xffaab6cd),
    foreground: Colors.white,
    muted: Color(0xffd5d8ee),
    stars: 12,
    moon: true,
    lamp: true,
  );

  static const _dawnDark = SkyPalette(
    sky: [
      Color(0xff4f293e),
      Color(0xff653946),
      Color(0xff8d504a),
      Color(0xffb4694f),
    ],
    sun: Color(0xfffd725b),
    haze: Color(0xff8c5760),
    far: Color(0xff75485e),
    farLit: Color(0xffb56c62),
    ridge: Color(0xff57503f),
    near: Color(0xff454a36),
    nearLit: Color(0xff6a6241),
    field: Color(0xff6d6240),
    furrow: Color(0xffad8a51),
    roundTree: Color(0xff4c5230),
    roundTreeLit: Color(0xff7d7040),
    cypress: Color(0xff383f33),
    cypressLit: Color(0xff5e5a40),
    smallTree: Color(0xff686238),
    smallTreeLit: Color(0xff96824a),
    cloud: Color(0xffa2666a),
    cloudShade: Color(0xff81505a),
    verge: Color(0xff332f2c),
    foreground: Colors.white,
    muted: Color(0xfff0dfd6),
    rise: -.34,
    mist: true,
  );

  static const _dayDark = SkyPalette(
    sky: [
      Color(0xff1c364f),
      Color(0xff264f65),
      Color(0xff38777e),
      Color(0xff5a9583),
    ],
    sun: Color(0xfff9a71d),
    haze: Color(0xff36737a),
    far: Color(0xff28616a),
    farLit: Color(0xff4c8a7c),
    ridge: Color(0xff1c5145),
    near: Color(0xff1b4634),
    nearLit: Color(0xff33643a),
    field: Color(0xff4a672f),
    furrow: Color(0xff8b9040),
    roundTree: Color(0xff2a5230),
    roundTreeLit: Color(0xff55783a),
    cypress: Color(0xff0f2d3a),
    cypressLit: Color(0xff2a5250),
    smallTree: Color(0xff526f34),
    smallTreeLit: Color(0xff86953f),
    cloud: Color(0xff5b838e),
    cloudShade: Color(0xff426b79),
    verge: Color(0xff22342f),
    foreground: Colors.white,
    muted: Color(0xffd6e4ec),
    birds: true,
  );

  static const _duskDark = SkyPalette(
    sky: [
      Color(0xff1e0e29),
      Color(0xff351637),
      Color(0xff772e4f),
      Color(0xffb0523f),
    ],
    sun: Color(0xfff9a437),
    haze: Color(0xff6b2b49),
    far: Color(0xff4d2142),
    farLit: Color(0xff97434c),
    ridge: Color(0xff3a1733),
    near: Color(0xff2d122d),
    nearLit: Color(0xff562540),
    field: Color(0xff532839),
    furrow: Color(0xffb8743f),
    roundTree: Color(0xff351a35),
    roundTreeLit: Color(0xff9c5a43),
    cypress: Color(0xff24122f),
    cypressLit: Color(0xff4b233d),
    smallTree: Color(0xff472238),
    smallTreeLit: Color(0xffab6646),
    cloud: Color(0xff743855),
    cloudShade: Color(0xff562645),
    verge: Color(0xff33202f),
    foreground: Colors.white,
    muted: Color(0xfff0dfe6),
    stars: 5,
    rise: -.2,
    lamp: true,
  );

  static const _nightDark = SkyPalette(
    sky: [
      Color(0xff111634),
      Color(0xff1b2247),
      Color(0xff3d4a7a),
      Color(0xff5a6b9c),
    ],
    sun: Color(0xffffe7c0),
    haloStrength: .56,
    haze: Color(0xff4b5c8e),
    far: Color(0xff405587),
    farLit: Color(0xff7487b3),
    ridge: Color(0xff223c5e),
    near: Color(0xff17304c),
    nearLit: Color(0xff2b4b6e),
    field: Color(0xff2b4c6b),
    furrow: Color(0xff4f7196),
    roundTree: Color(0xff153650),
    roundTreeLit: Color(0xff2d5670),
    cypress: Color(0xff10253f),
    cypressLit: Color(0xff244463),
    smallTree: Color(0xff1a4058),
    smallTreeLit: Color(0xff386480),
    cloud: Color(0xff46568a),
    cloudShade: Color(0xff36457a),
    verge: Color(0xff26324a),
    foreground: Colors.white,
    muted: Color(0xffd5d8ee),
    stars: 12,
    moon: true,
    lamp: true,
  );
}

enum _Tree { round, cypress, small }

/// The shape of a paper hill, left to right across a 360-unit width: height
/// of each point below the hill's crest.
enum _PaperHill { slope, gentle, dome }

/// Where things stand in a header. Horizontal positions are on a 360-unit
/// width; vertical ones count up from the header's bottom edge, so the
/// landscape holds together however tall the text above it grows.
@immutable
class SkyLayout {
  const SkyLayout._({
    required this.skyHeight,
    required this.horizon,
    required this.crest,
    required _PaperHill hill,
    required this.sun,
    required this.sunRadius,
    this.halo = const (1.25, 1.55),
    this.starFloor = double.infinity,
    this.hillScale = 1,
    this.pan = 0,
    this.trees = _grove,
    this.flock,
    this.house = 112,
    this.owl,
    this.owlSize = 0,
    this.clouds = const [],
  }) : _hill = hill;

  /// Height the sky's gradient runs over, from the top of the screen.
  final double skyHeight;
  final double horizon;

  /// Top of the paper hill that closes the header off.
  final double crest;
  final _PaperHill _hill;
  final Offset sun;
  final double sunRadius;

  /// Radius of the two rings of light, against the sun's.
  final (double, double) halo;

  /// No stars further than this below the bar, where something else is drawn
  /// over the sky.
  final double starFloor;

  /// Height of the hills and trees against the full landscape's.
  final double hillScale;

  /// How far this page looks to the left of the others along the same valley.
  final double pan;

  /// Trees in the valley, left to right: kind, position and size.
  final List<(_Tree, double, double)> trees;

  /// Where birds fly by day, and where the house stands on the far hill;
  /// null where something else has that place.
  final Offset? flock;
  final double? house;

  static const _grove = [
    (_Tree.round, 189.6, .78),
    (_Tree.cypress, 206.0, .78),
    (_Tree.small, 220.0, .78),
  ];

  /// Where the owl's feet are.
  final Offset? owl;
  final double owlSize;
  final List<(double, double, double)> clouds;

  /// Home: the owl in front of a large sun.
  static const home = SkyLayout._(
    skyHeight: 332,
    horizon: 44,
    crest: 30,
    hill: _PaperHill.slope,
    sun: Offset(274, 114),
    sunRadius: 72,
    owl: Offset(274, 28),
    owlSize: 152,
    trees: [
      (_Tree.round, 191.3, .7),
      (_Tree.cypress, 206.0, .7),
      (_Tree.small, 218.6, .7),
    ],
    flock: Offset(316, 228),
    // The owl's bubble floats below this.
    starFloor: 133,
    house: 40,
    clouds: [(22, 114, .76), (318, 170, .74)],
  );

  /// Activity, and any page still loading.
  static const page = SkyLayout._(
    skyHeight: 270,
    horizon: 30,
    crest: 24,
    hill: _PaperHill.gentle,
    sun: Offset(290, 85),
    sunRadius: 46,
    owl: Offset(290, 20),
    owlSize: 104,
    // The outer ring just clears the bar above the shortest header.
    halo: (1.12, 1.23),
    clouds: [(52, 72, .8), (320, 113, .55)],
  );

  /// Me: further left along the valley, past two cypresses.
  static const me = SkyLayout._(
    skyHeight: 270,
    horizon: 30,
    crest: 24,
    hill: _PaperHill.gentle,
    sun: Offset(290, 85),
    sunRadius: 46,
    owl: Offset(290, 20),
    owlSize: 104,
    halo: (1.12, 1.23),
    pan: -40,
    trees: [
      (_Tree.cypress, 66, .74),
      (_Tree.cypress, 82, .56),
      (_Tree.round, 212, .92),
      (_Tree.small, 232, .8),
    ],
    flock: Offset(158, 74),
    house: 154,
    clouds: [(98, 86, .6), (320, 113, .55)],
  );

  /// The entry form and the detail page: further right, where the trees end.
  static const entry = SkyLayout._(
    skyHeight: 270,
    horizon: 30,
    crest: 24,
    hill: _PaperHill.gentle,
    sun: Offset(290, 85),
    sunRadius: 46,
    owl: Offset(290, 20),
    owlSize: 104,
    halo: (1.12, 1.23),
    pan: 34,
    trees: [
      (_Tree.small, 186, .7),
      (_Tree.cypress, 204, .92),
      (_Tree.cypress, 219, .66),
    ],
    flock: Offset(196, 104),
    house: 78,
    clouds: [(122, 84, .62), (320, 113, .55)],
  );

  /// Secondary pages: a sun setting behind a strip of hills.
  static const strip = SkyLayout._(
    skyHeight: 162,
    horizon: 24,
    crest: 24,
    hill: _PaperHill.gentle,
    hillScale: .64,
    sun: Offset(256, 46),
    sunRadius: 17,
    halo: (1.18, 1.34),
  );

  /// Insights: only the sky; the month's own hills stand in for the
  /// landscape.
  static const insights = SkyLayout._(
    skyHeight: 440,
    horizon: 30,
    crest: 24,
    hill: _PaperHill.gentle,
    sun: Offset.zero,
    sunRadius: 0,
    starFloor: 133,
  );

  static const login = SkyLayout._(
    skyHeight: 470,
    horizon: 62,
    crest: 38,
    hill: _PaperHill.dome,
    sun: Offset(180, 164),
    sunRadius: 106,
    owl: Offset(180, 34),
    owlSize: 208,
    halo: (1.08, 1.15),
    // The owl would stand in front of it.
    house: null,
    clouds: [(26, 132, 1), (290, 196, .9)],
  );

  /// Sizes grow a little on wide screens, positions stretch with the width.
  static double scaleFor(double width) => (width / 360).clamp(.85, 1.2);
}
