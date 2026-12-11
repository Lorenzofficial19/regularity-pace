import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockToElapsed, zoneAt, nextZone, buildSchedule, timeAt, idealRangeAt, deltaFor, idealDistAt, requiredSpeedKmh, nextPointIndex, adviceFor } from '../src/pace.js';
import { buildLine, snapToRoute, pointAt, haversine } from '../src/geo.js';

// 0 → 10 km at 36 km/h (1000 s), 60 s hold, → 15 km at 18 km/h (1000 s)
const points = [
  { name: 'Start', speedKmh: 36 },
  { name: 'CP1', speedKmh: 18, holdSec: 60 },
  { name: 'Finish' },
];
const along = [0, 10000, 15000];
const S = buildSchedule(points, along);

test('schedule arrival / departure times', () => {
  assert.deepEqual(S.arrive, [0, 1000, 2060]);
  assert.deepEqual(S.depart, [0, 1060, 2060]);
  assert.equal(S.total, 2060);
});

test('ideal time is linear inside a segment', () => {
  assert.equal(timeAt(S.knots, 5000), 500);
  assert.equal(timeAt(S.knots, 12500), 1060 + 500);
});

test('delta sign: positive = late, negative = early', () => {
  assert.equal(deltaFor(510, idealRangeAt(S, 5000)), 10);
  assert.equal(deltaFor(495, idealRangeAt(S, 5000)), -5);
});

test('waiting at a hold point is not counted as late', () => {
  assert.equal(deltaFor(1030, idealRangeAt(S, 10000)), 0);
  assert.equal(deltaFor(1030, idealRangeAt(S, 10010)), 0);
  assert.ok(deltaFor(1100, idealRangeAt(S, 10005)) > 0);
});

test('ideal car position', () => {
  assert.equal(idealDistAt(S, 500), 5000);
  assert.equal(idealDistAt(S, 1030), 10000);
  assert.equal(idealDistAt(S, 1560), 12500);
  assert.equal(idealDistAt(S, 99999), 15000);
});

test('required speed to hit next point on time', () => {
  // at 5 km after 600 s (100 s late): 5 km in 400 s = 45 km/h
  assert.equal(requiredSpeedKmh(S, 1, 5000, 600), 45);
  assert.equal(requiredSpeedKmh(S, 1, 5000, 1000), Infinity);
  assert.equal(nextPointIndex(S, 5000), 1);
  assert.equal(nextPointIndex(S, 15000), -1);
});

test('advice', () => {
  assert.equal(adviceFor(0.5, 1).level, 'ok');
  assert.equal(adviceFor(3, 1).text, 'SPEED UP');
  assert.equal(adviceFor(-3, 1).text, 'SLOW DOWN');
});

test('zero speed is rejected', () => {
  assert.throws(() => buildSchedule([{ name: 'A', speedKmh: 0 }, { name: 'B' }], [0, 100]));
});

test('snap to route and point at distance', () => {
  const line = buildLine([[4.60, -74.10], [4.60, -74.09], [4.61, -74.09]]);
  const seg1 = haversine([4.60, -74.10], [4.60, -74.09]);
  const s = snapToRoute(line, [4.6003, -74.095]);
  assert.equal(s.seg, 0);
  assert.ok(Math.abs(s.along - seg1 / 2) < 5);
  assert.ok(Math.abs(s.off - 33) < 3);
  const p = pointAt(line, seg1 + 10);
  assert.equal(p.seg, 1);
  assert.ok(Math.abs(p.heading) < 1 || Math.abs(p.heading - 360) < 1);
});

test('fixed arrival and departure times override speeds', () => {
  const pts = [
    { name: 'Start', speedKmh: 36, holdSec: 30 },        // leave at 30 s
    { name: 'CP1', arriveSec: 1230, departSec: 1300 },    // 10 km in 1200 s = 30 km/h, restart at 1300
    { name: 'Finish', arriveSec: 1900 },                  // 5 km in 600 s = 30 km/h
  ];
  const s = buildSchedule(pts, [0, 10000, 15000]);
  assert.deepEqual(s.arrive, [0, 1230, 1900]);
  assert.deepEqual(s.depart, [30, 1300, 1900]);
  assert.ok(Math.abs(s.segSpeed[0] - 30) < 1e-9);
  assert.ok(Math.abs(s.segSpeed[1] - 30) < 1e-9);
  assert.equal(deltaFor(10, idealRangeAt(s, 0)), 0);          // waiting at the start is fine
  assert.equal(deltaFor(1280, idealRangeAt(s, 10000)), 0);    // waiting at CP1 is fine
});

test('arrival time before departure is rejected', () => {
  assert.throws(() => buildSchedule([{ name: 'A', holdSec: 100 }, { name: 'B', arriveSec: 50 }], [0, 1000]), /after leaving/);
  assert.throws(() => buildSchedule([{ name: 'A' }, { name: 'B' }], [0, 1000]), /needs an average speed/);
});

test('clock time to elapsed seconds', () => {
  const start = new Date(2026, 11, 12, 8, 30, 0).getTime();
  assert.equal(clockToElapsed('08:42:15', start), 735);
  assert.equal(clockToElapsed('00:10:00', new Date(2026, 11, 12, 23, 50, 0).getTime()), 1200);
  assert.equal(clockToElapsed('', start), null);
});

test('speed control zones', () => {
  const zones = [{ name: 'School', fromKm: 2, toKm: 3, maxKmh: 30 }, { fromKm: 5, toKm: 5.5, maxKmh: 40 }];
  assert.equal(zoneAt(zones, 2500).maxKmh, 30);
  assert.equal(zoneAt(zones, 4000), null);
  const nz = nextZone(zones, 4000);
  assert.equal(nz.dist, 1000);
  assert.equal(nz.zone.maxKmh, 40);
});
