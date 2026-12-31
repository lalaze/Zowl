import 'package:flutter_test/flutter_test.dart';
import 'package:timezone/data/latest_all.dart' as zones;
import 'package:timezone/timezone.dart' as tz;
import 'package:zowl_mobile/core/day_time.dart';

void pinLedgerClock() {
  if (tz.timeZoneDatabase.locations.isEmpty) zones.initializeTimeZones();
  final previous = debugStoryClock;
  final evening = tz.TZDateTime(
    tz.getLocation('Asia/Shanghai'),
    2026,
    12,
    22,
    21,
  );
  debugStoryClock = () => evening;
  addTearDown(() => debugStoryClock = previous);
}
