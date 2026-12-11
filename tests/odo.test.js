import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeOdo, toRoadbook, toRoute, factorAt, EXTRAPOLATE_MIN_M } from '../src/odo.js';
import { buildSchedule, idealRangeAt, deltaFor } from '../src/pace.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('no references: identity', () => {
  const o = makeOdo([]);
  assert.equal(o.ext, 1);
  assert.equal(toRoadbook(o, 1234), 1234);
  assert.equal(toRoute(o, 1234), 1234);
  assert.equal(factorAt(o, 500), 1);
  assert.equal(toRoadbook(null, 77), 77); // null odo = identity too
});

test('one long reference sets a factor, inside and past it', () => {
  // roadbook says 10.20 km where the map route says 10.00 km
  const o = makeOdo([{ g: 10000, r: 10200 }]);
  close(toRoadbook(o, 5000), 5100);
  close(factorAt(o, 5000), 1.02);
  close(o.ext, 1.02);
  close(toRoadbook(o, 12000), 12240);  // carries the factor on
  close(toRoute(o, 12240), 12000);
});

test('a short first reference only shifts the offset ahead of it', () => {
  // one sync 1 km in: a few metres of tap error must not scale the whole stage
  const o = makeOdo([{ g: 1000, r: 1050 }]);
  assert.ok(1000 < EXTRAPOLATE_MIN_M);
  assert.equal(o.ext, 1);
  close(toRoadbook(o, 500), 525);
  close(toRoadbook(o, 2000), 2050);
});

test('piecewise between references, least-squares past the last one', () => {
  const o = makeOdo([{ g: 10000, r: 10150 }, { g: 5000, r: 5100 }]); // unsorted on purpose
  assert.equal(o.anchors.length, 3);
  close(toRoadbook(o, 7500), 7625);
  close(factorAt(o, 7500), 1.01);
  close(o.ext, 1.015);
  close(toRoadbook(o, 11000), 10150 + 1015);
});

test('toRoute inverts toRoadbook everywhere', () => {
  const o = makeOdo([{ g: 4000, r: 4100 }, { g: 9000, r: 9150 }]);
  for (let g = 0; g <= 20000; g += 137) close(toRoute(o, toRoadbook(o, g)), g, 1e-6);
});

test('bad references are rejected with a reason, the rest still count', () => {
  const o = makeOdo([
    { g: 5000, r: 5100, label: 'Bridge' },
    { g: 5050, r: 5150, label: 'Too close' },   // < 100 m after Bridge
    { g: 8000, r: 5000, label: 'Backwards' },   // roadbook km goes down
    { g: 9000, r: 13000, label: 'Typo' },       // 7.9 roadbook km over 4 map km: ~98 % off
    { g: 10000, r: 10150, label: 'Church' },
  ]);
  assert.deepEqual(o.anchors.map(a => a.label ?? 'start'), ['start', 'Bridge', 'Church']);
  assert.deepEqual(o.rejected.map(a => a.label), ['Too close', 'Backwards', 'Typo']);
  assert.match(o.rejected[0].reason, /too close to "Bridge"/);
  assert.match(o.rejected[1].reason, /not after "Bridge"/);
  assert.match(o.rejected[2].reason, /check the km/);
});

test('calibrated schedule: ideal time follows roadbook distance', () => {
  // Roadbook: CP at km 10.00, 36 km/h → ideal 1000 s. The map route is 2 % short, so the CP
  // really sits at map 9804 m. Without calibration the app would say "late" there.
  const o = makeOdo([{ g: 10000 / 1.02, r: 10000 }]);
  const pts = [{ name: 'Start', speedKmh: 36 }, { name: 'CP' }];
  const sched = buildSchedule(pts, [0, 10000]); // pointAlong in roadbook metres
  const atCpMap = toRoute(o, 10000);
  close(atCpMap, 9803.92, 0.01);
  close(deltaFor(1000, idealRangeAt(sched, toRoadbook(o, atCpMap))), 0);
  // uncalibrated it would read ~+20 s late at the same spot
  assert.ok(deltaFor(1000, idealRangeAt(sched, atCpMap)) > 19);
});
