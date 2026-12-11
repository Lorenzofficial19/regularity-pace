import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitImage, hms, cleanRoadbook, roadbookPoints, roadbookZones, answerText, ROADBOOK_SCHEMA, IMG_MAX_TOKENS } from '../src/roadbook.js';

const tokens = ({ w, h }) => Math.ceil(w / 28) * Math.ceil(h / 28);

test('fitImage keeps phone photos inside both image limits', () => {
  for (const [w, h] of [[4032, 3024], [3024, 4032], [1200, 900], [8000, 600], [1075, 1520]]) {
    const r = fitImage(w, h);
    assert.ok(tokens(r) <= IMG_MAX_TOKENS, `${w}x${h} → ${r.w}x${r.h} = ${tokens(r)} tokens`);
    assert.ok(Math.max(r.w, r.h) <= 2576);
    assert.ok(Math.abs(r.w / r.h - w / h) < 0.02, 'keeps the aspect ratio');
  }
  assert.deepEqual(fitImage(1200, 900), { w: 1200, h: 900 }, 'small images are not enlarged or shrunk');
  const big = fitImage(4032, 3024);
  assert.ok(tokens(big) > IMG_MAX_TOKENS * 0.95, 'and big ones use nearly the whole budget');
});

test('hms normalises clock times', () => {
  assert.equal(hms('8:30'), '08:30:00');
  assert.equal(hms('08:30:5'), '08:30:05');
  assert.equal(hms('8.30.00'), '08:30:00');
  assert.equal(hms('8h30'), '08:30:00');
  assert.equal(hms('25:00'), '');
  assert.equal(hms(''), '');
  assert.equal(hms(null), '');
});

test('schema follows the structured-output rules', () => {
  const walk = (s, path) => {
    if (s.type === 'object') {
      assert.equal(s.additionalProperties, false, `${path} must close additionalProperties`);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), `${path} lists every property as required`);
      for (const [k, v] of Object.entries(s.properties)) walk(v, `${path}.${k}`);
    }
    if (s.items) walk(s.items, `${path}[]`);
    for (const bad of ['minimum', 'maximum', 'minLength', 'maxLength', 'multipleOf']) assert.ok(!(bad in s), `${path} uses ${bad}`);
  };
  walk(ROADBOOK_SCHEMA, 'root');
});

const RAW = {
  title: 'Rally Sabana · Sección 1', start_time: '8:31', start_time_note: 'Auto 1 a las 08:20, cada minuto; auto 11.',
  start_place: 'Parque de Usaquén, Bogotá', finish_place: 'Centro Comercial Unicentro', region: 'Bogotá, Colombia',
  total_km: 18.26,
  entries: [
    { km: 5.2, kind: 'speed_change', name: '', avg_kmh: 35, arrive: '', leave: '', hold_s: null, note: '', unsure: false },
    { km: 0, kind: 'speed_change', name: 'Promedio', avg_kmh: 30, arrive: '', leave: '', hold_s: null, note: '', unsure: false },
    { km: 3.25, kind: 'checkpoint', name: 'PC 1', avg_kmh: null, arrive: '', leave: '', hold_s: null, note: 'Después del puente', unsure: true },
    { km: 3.25, kind: 'checkpoint', name: '', avg_kmh: null, arrive: '08:38:30', leave: '', hold_s: null, note: '', unsure: false },
    { km: 9.9, kind: 'neutralisation', name: 'Reagrupamiento', avg_kmh: 25, arrive: '', leave: '', hold_s: 300, note: '', unsure: false },
    { km: 7.1, kind: 'direction', name: '', avg_kmh: null, arrive: '', leave: '', hold_s: null, note: 'Glorieta, 2a salida', unsure: false },
    { km: 18.26, kind: 'checkpoint', name: 'Llegada', avg_kmh: null, arrive: '09:10:00', leave: '', hold_s: null, note: '', unsure: false },
    { km: 'x', kind: 'checkpoint', name: 'Ilegible', avg_kmh: null, arrive: '', leave: '', hold_s: null, note: '', unsure: true },
    { km: 12, kind: 'speed_change', name: '', avg_kmh: 0, arrive: '', leave: '', hold_s: null, note: '', unsure: false },
  ],
  zones: [{ name: 'Colegio', from_km: 1.4, to_km: 0.8, max_kmh: 25 }, { name: '?', from_km: null, to_km: 2, max_kmh: 30 }],
  warnings: ['La página 2 está cortada en el km 12.'],
};

test('cleanRoadbook sorts, merges duplicates and reports what it dropped', () => {
  const rb = cleanRoadbook(RAW);
  assert.equal(rb.startTime, '08:31:00');
  assert.equal(rb.totalKm, 18.26);
  assert.deepEqual(rb.entries.map(e => e.km), [0, 3.25, 5.2, 7.1, 9.9, 12, 18.26]);
  const pc = rb.entries[1];
  assert.equal(pc.name, 'PC 1');
  assert.equal(pc.arrive, '08:38:30', 'the duplicate PC 1 row lends its arrival time');
  assert.equal(pc.unsure, true);
  assert.equal(rb.entries.find(e => e.km === 12).avgKmh, null, 'a 0 km/h average is not usable');
  assert.deepEqual(rb.zones, [{ id: 0, name: 'Colegio', fromKm: 0.8, toKm: 1.4, maxKmh: 25 }], 'from/to swapped, unreadable zone dropped');
  assert.equal(rb.warnings[0], 'La página 2 está cortada en el km 12.');
  assert.ok(rb.warnings.some(w => w.includes('Ilegible')));
  assert.ok(rb.warnings.some(w => w.includes('Skipped a speed control')));
  assert.ok(rb.warnings.some(w => w.includes('km 12') && w.includes('not a usable speed')));
  assert.throws(() => cleanRoadbook('nope'));
});

test('roadbookPoints builds start, km points and finish with the running average', () => {
  const rb = cleanRoadbook(RAW);
  const { points, warnings } = roadbookPoints(rb);
  assert.deepEqual(warnings, []);
  assert.deepEqual(points.map(p => [p.kind, p.km, p.speedKmh, p.byKm]), [
    ['start', '', 30, false],
    ['cp', 3.25, 30, true],
    ['change', 5.2, 35, true],
    ['cp', 9.9, 25, true],
    ['change', 12, 25, true],
    ['finish', 18.26, 25, false],
  ]);
  assert.equal(points[0].name, 'Start Parque de Usaquén');
  assert.equal(points[1].arriveAt, '08:38:30');
  assert.equal(points[1].note, 'Después del puente');
  assert.equal(points[3].holdSec, 300);
  assert.equal(points[5].arriveAt, '09:10:00', 'the finish control folds into the finish');
  assert.equal(points[5].name, 'Finish Centro Comercial Unicentro');
  assert.equal(points[5].km, 18.26, 'finish km is a calibration reference');
});

test('roadbookPoints adds directions only when asked and falls back to a default average', () => {
  const rb = cleanRoadbook(RAW);
  const withDir = roadbookPoints(rb, { include: () => true }).points;
  const dir = withDir.find(p => p.kind === 'via');
  assert.deepEqual([dir.km, dir.note, dir.speedKmh, dir.byKm], [7.1, 'Glorieta, 2a salida', 35, true]);

  const noAvg = cleanRoadbook({ ...RAW, entries: [{ km: 4, kind: 'checkpoint', name: 'PC', avg_kmh: null, arrive: '', leave: '', hold_s: null, note: '', unsure: false }] });
  const r = roadbookPoints(noAvg);
  assert.equal(r.points[0].speedKmh, 40);
  assert.match(r.warnings[0], /No average found/);
});

test('roadbookZones and answerText', () => {
  assert.deepEqual(roadbookZones(cleanRoadbook(RAW)), [{ name: 'Colegio', fromKm: 0.8, toKm: 1.4, maxKmh: 25 }]);
  assert.equal(answerText([{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"a":' }, { type: 'text', text: '1}' }]), '{"a":1}');
  assert.equal(answerText([{ type: 'text', text: '{"partial' }, { type: 'fallback' }, { type: 'text', text: '{"b":2}' }]), '{"b":2}', 'text before a fallback block is the declined partial');
});
