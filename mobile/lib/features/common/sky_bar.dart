part of 'sky.dart';

/// Height of the bar at the top of a sky page, without the status bar.
const skyBarHeight = 56.0;

double skyBarExtent(BuildContext context) =>
    MediaQuery.paddingOf(context).top + skyBarHeight;

/// How far a page's landscape has slid under its pinned [SkyBar].
@immutable
class _Dock {
  const _Dock({this.edge = 0, this.hills = 0});

  /// 0 at rest, where the bar runs straight on into the sky below it; 1 once
  /// its lower edge has become the slope of the paper hill.
  final double edge;

  /// 1 once the page's own hills are gone and small ones stand in the bar.
  final double hills;

  @override
  bool operator ==(Object other) =>
      other is _Dock && other.edge == edge && other.hills == hills;

  @override
  int get hashCode => Object.hash(edge, hills);
}

/// Follows a vertical [CustomScrollView], so its pinned [SkyBar] can take over
/// the landscape as the [SkyLandscape] below scrolls away.
class SkyScrollScope extends StatefulWidget {
  const SkyScrollScope({super.key, required this.child});

  final Widget child;

  @override
  State<SkyScrollScope> createState() => _SkyScrollScopeState();
}

class _SkyScrollScopeState extends State<SkyScrollScope> {
  final _dock = ValueNotifier(const _Dock());
  final _scroll = ValueNotifier<double>(0);
  final _landscape = _Extent();

  /// Scrolling over which the bar's edge bends, and over which its hills rise.
  static const _bend = 24.0;
  static const _rise = 22.0;

  bool _follow(ScrollMetrics metrics, int depth) {
    if (depth != 0 || metrics.axis != Axis.vertical) return false;
    final offset = metrics.pixels;
    _scroll.value = math.max(0, offset);
    _dock.value = _Dock(
      edge: (offset / _bend).clamp(0, 1),
      hills: ((offset - _landscape.height + _rise) / _rise).clamp(0, 1),
    );
    return false;
  }

  @override
  void dispose() {
    _dock.dispose();
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) =>
      NotificationListener<ScrollNotification>(
        onNotification: (notice) => _follow(notice.metrics, notice.depth),
        // A page that gets shorter is moved back without a scroll.
        child: NotificationListener<ScrollMetricsNotification>(
          onNotification: (notice) => _follow(notice.metrics, notice.depth),
          child: _SkyDock(
            dock: _dock,
            scroll: _scroll,
            landscape: _landscape,
            child: widget.child,
          ),
        ),
      );
}

class _SkyDock extends InheritedWidget {
  const _SkyDock({
    required this.dock,
    required this.scroll,
    required this.landscape,
    required super.child,
  });

  final ValueListenable<_Dock> dock;

  /// Distance scrolled, never negative.
  final ValueListenable<double> scroll;
  final _Extent landscape;

  static _SkyDock? of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<_SkyDock>();

  @override
  bool updateShouldNotify(_SkyDock oldWidget) =>
      oldWidget.dock != dock || oldWidget.landscape != landscape;
}

/// How tall a page's landscape is, kept where a scroll notification can read
/// it at any time, during layout included.
class _Extent {
  double height = 0;
}

/// Wraps the landscape below a [SkyBar], so the bar knows when it has
/// scrolled away.
class SkyLandscape extends SingleChildRenderObjectWidget {
  const SkyLandscape({super.key, required Widget super.child});

  @override
  RenderObject createRenderObject(BuildContext context) =>
      _RenderLandscape(_SkyDock.of(context)?.landscape);

  @override
  void updateRenderObject(BuildContext context, RenderObject renderObject) =>
      (renderObject as _RenderLandscape).extent = _SkyDock.of(
        context,
      )?.landscape;
}

class _RenderLandscape extends RenderProxyBox {
  _RenderLandscape(this.extent);

  _Extent? extent;

  @override
  bool get isRepaintBoundary => true;

  @override
  void performLayout() {
    super.performLayout();
    extent?.height = size.height;
  }
}

/// Bar that stays at the top of a page: its title and actions on the sky.
class SkyBar extends StatelessWidget {
  const SkyBar({
    super.key,
    required this.title,
    required this.layout,
    this.actions = const [],
    this.leading,
  });

  final Widget title;
  final SkyLayout layout;
  final List<Widget> actions;
  final Widget? leading;

  @override
  Widget build(BuildContext context) {
    final palette = SkyPalette.of(context);
    return RepaintBoundary(
      child: AnnotatedRegion<SystemUiOverlayStyle>(
        value: palette.overlay,
        child: CustomPaint(
          painter: _SkyBarPainter(
            palette: palette,
            layout: layout,
            dock: _SkyDock.of(context)?.dock,
          ),
          child: SizedBox(
            height: skyBarExtent(context),
            child: Padding(
              padding: EdgeInsets.fromLTRB(
                leading == null ? 24 : 6,
                MediaQuery.paddingOf(context).top,
                // Actions are 38 px circles in 48 px targets, so the last one
                // ends on the 24 px page margin.
                19,
                0,
              ),
              child: _OnSky(
                palette: palette,
                child: Row(
                  children: [
                    ?leading,
                    Expanded(
                      // Large type already; let it grow only as far as the bar.
                      child: MediaQuery.withClampedTextScaling(
                        maxScaleFactor: 1.5,
                        child: title,
                      ),
                    ),
                    const SizedBox(width: 8),
                    ...actions,
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The bar's slice of the sky. As the page scrolls, its lower edge bends into
/// the paper hill's slope and a small run of hills rises behind it.
class _SkyBarPainter extends CustomPainter {
  _SkyBarPainter({required this.palette, required this.layout, this.dock})
    : super(repaint: dock);

  final SkyPalette palette;
  final SkyLayout layout;
  final ValueListenable<_Dock>? dock;

  /// Sky painted above the bar, for overscroll.
  static const _bleed = 600.0;

  /// The docked slope and hills, against the ones in the open landscape.
  static const _slope = .5;
  static const _hills = .25;

  @override
  void paint(Canvas canvas, Size size) {
    final dock = this.dock?.value ?? const _Dock();
    final sky = SkyPainter(
      palette: palette,
      layout: layout,
      landscape: false,
      bleed: _bleed,
    );
    if (dock.edge == 0) return sky.paintSky(canvas, size);

    final stretch = size.width / 360;
    final edge = Path();
    SkyPainter.traceSlope(edge, stretch, _slope * dock.edge, size.height);
    canvas.save();
    canvas.clipPath(
      edge
        ..lineTo(size.width, -_bleed)
        ..lineTo(0, -_bleed)
        ..close(),
    );
    sky.paintSky(canvas, Size(size.width, size.height + 20));
    if (dock.hills > 0) {
      canvas.translate(0, size.height + 6 + 16 * (1 - dock.hills));
      SkyPainter.paintHills(canvas, stretch, _hills, palette, trees: const []);
    }
    canvas.restore();
  }

  @override
  bool shouldRepaint(_SkyBarPainter oldDelegate) =>
      oldDelegate.palette != palette ||
      oldDelegate.layout != layout ||
      oldDelegate.dock != dock;
}

/// A [SkyBar] title that gives way to [docked] once the page has scrolled
/// [after] far, when what it repeats is out of sight.
class SkyTitleSwap extends StatelessWidget {
  const SkyTitleSwap({
    super.key,
    required this.title,
    required this.docked,
    required this.after,
  });

  final Widget title;
  final Widget docked;
  final double after;

  @override
  Widget build(BuildContext context) {
    final scroll = _SkyDock.of(context)?.scroll;
    if (scroll == null) return title;
    return ValueListenableBuilder(
      valueListenable: scroll,
      builder: (context, offset, _) => AnimatedSwitcher(
        duration: MediaQuery.disableAnimationsOf(context)
            ? Duration.zero
            : const Duration(milliseconds: 200),
        layoutBuilder: (current, previous) => Stack(
          alignment: Alignment.centerLeft,
          children: [...previous, ?current],
        ),
        transitionBuilder: (child, shown) => FadeTransition(
          opacity: shown,
          child: SlideTransition(
            position: Tween(
              begin: const Offset(0, .3),
              end: Offset.zero,
            ).animate(shown),
            child: child,
          ),
        ),
        child: KeyedSubtree(
          key: ValueKey(offset > after),
          child: offset > after ? docked : title,
        ),
      ),
    );
  }
}

/// Page title in a [SkyBar].
class SkyTitle extends StatelessWidget {
  const SkyTitle(this.text, {super.key, this.small = false});

  final String text;

  /// For pages opened from another one, beside their back button.
  final bool small;

  @override
  Widget build(BuildContext context) => Semantics(
    header: true,
    child: Text(
      text,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: Theme.of(context).textTheme.headlineMedium?.copyWith(
        color: SkyPalette.of(context).foreground,
        fontSize: small ? 18 : null,
        height: 1.15,
      ),
    ),
  );
}

/// Back button in a [SkyBar]; nothing when there is nowhere to go back to.
class SkyBackButton extends StatelessWidget {
  const SkyBackButton({super.key});

  @override
  Widget build(BuildContext context) => _canGoBack(context)
      ? SizedBox(
          width: 50,
          child: BackButton(
            style: IconButton.styleFrom(
              foregroundColor: SkyPalette.of(context).foreground,
              backgroundColor: Colors.transparent,
              fixedSize: const Size.square(44),
              iconSize: 24,
            ),
          ),
        )
      : const SizedBox(width: 18);

  static bool _canGoBack(BuildContext context) =>
      ModalRoute.of(context)?.impliesAppBarDismissal ?? false;
}
