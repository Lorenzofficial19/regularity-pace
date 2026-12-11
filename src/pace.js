// Regularity (pace) maths. Pure functions, no DOM — tested with `node --test`.
//
// Model
// -----
// points[i].speedKmh  = average speed you must hold FROM point i TO point i+1
// points[i].holdSec   = neutralisation / waiting time at point i (0 = none)
// pointAlong[i]       = distance of point i along the route, in metres
//
// The schedule is a piecewise-linear "ideal time vs distance" curve (knots).
// A hold adds a vertical step: same distance, more time.
//
// Sign convention (used everywhere in the app):
//   delta > 0  → you are LATE   (behind the ideal car) → speed up
//   delta < 0  → you are EARLY  (ahead of the ideal car) → slow down

const num = v => (v == null || v === '' || Number.isNaN(+v) ? null : +v);

/**
 * points[i] may carry (all optional except what's needed to define each segment):
 *   speedKmh  – average from i to i+1
 *   holdSec   – waiting time at i
 *   arriveSec – fixed ideal arrival at i (seconds after hour zero). Overrides the previous segment's speed.
 *   departSec – fixed ideal departure from i (seconds after hour zero). Overrides holdSec.
 */
export function buildSchedule(points, pointAlong) {
  const n = points.length;
  if (n < 2) throw new Error('You need at least a start and a finish');
  const name = i => points[i].name || `Point ${i + 1}`;
  const knots = [], arrive = [], depart = [], segSpeed = [];
  for (let i = 0; i < n; i++) {
    const p = points[i];
    if (i === 0) arrive[0] = 0;
    else {
      const dd = pointAlong[i] - pointAlong[i - 1];
      const fixed = num(p.arriveSec);
      if (fixed != null) {
        if (fixed < depart[i - 1] || (fixed === depart[i - 1] && dd > 0)) throw new Error(`Arrival time at "${name(i)}" must be after leaving "${name(i - 1)}"`);
        arrive[i] = fixed;
      } else {
        const v = (Number(points[i - 1].speedKmh) || 0) / 3.6;
        if (!(v > 0)) throw new Error(`"${name(i - 1)}" needs an average speed, or "${name(i)}" needs an arrival time`);
        arrive[i] = depart[i - 1] + dd / v;
      }
      const dt = arrive[i] - depart[i - 1];
      segSpeed[i - 1] = dt > 0 ? dd / dt * 3.6 : 0;
    }
    knots.push({ d: pointAlong[i], t: arrive[i] });
    const leave = num(p.departSec);
    const dep = leave != null ? leave : arrive[i] + Math.max(0, Number(p.holdSec) || 0);
    if (dep < arrive[i]) throw new Error(`Leave time at "${name(i)}" is before its arrival time`);
    depart[i] = dep;
    if (dep > arrive[i]) knots.push({ d: pointAlong[i], t: dep });
  }
  const holds = depart.map((d, i) => d - arrive[i]);
  return { knots, arrive, depart, holds, segSpeed, total: arrive[n - 1], pointAlong: [...pointAlong] };
}

/** "HH:MM:SS" (official clock) → seconds after hour zero. Handles crossing midnight. */
export function clockToElapsed(hms, startMs) {
  if (!hms || startMs == null) return null;
  const [h, m, s] = String(hms).split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  const d = new Date(startMs); d.setHours(h, m, 0, 0);
  let e = (d.getTime() - startMs) / 1000 + (s || 0);
  if (e < -43200) e += 86400;
  return e;
}

/** Speed-control zone containing distance d (metres), or null. zones: [{fromKm,toKm,maxKmh}] */
export function zoneAt(zones = [], d) {
  return zones.find(z => d >= z.fromKm * 1000 && d <= z.toKm * 1000 && z.maxKmh > 0) || null;
}
/** Next zone starting ahead of d, with its distance. */
export function nextZone(zones = [], d) {
  let best = null;
  for (const z of zones) {
    const from = z.fromKm * 1000;
    if (from > d && z.maxKmh > 0 && (!best || from < best.from)) best = { zone: z, from, dist: from - d };
  }
  return best;
}

/** Ideal elapsed seconds at distance d (a hold counts as happening AFTER the point). */
export function timeAt(knots, d) {
  if (d <= knots[0].d) return knots[0].t;
  for (let i = 0; i < knots.length - 1; i++) {
    const a = knots[i], b = knots[i + 1];
    if (b.d === a.d) continue;
    if (d >= a.d && d <= b.d) return a.t + (b.t - a.t) * (d - a.d) / (b.d - a.d);
  }
  return knots[knots.length - 1].t;
}

/**
 * Ideal time window [lo, hi] at distance d. Normally lo === hi; within `tol` metres
 * of a hold point the window spans the hold, so waiting there doesn't read as "late".
 */
export function idealRangeAt(sched, d, tol = 30) {
  const t = timeAt(sched.knots, d);
  for (let i = 0; i < sched.holds.length; i++) {
    const h = sched.holds[i];
    if (h > 0 && Math.abs(d - sched.pointAlong[i]) <= tol) {
      return d <= sched.pointAlong[i] ? [t, t + h] : [t - h, t];
    }
  }
  return [t, t];
}

export function deltaFor(elapsed, [lo, hi]) {
  if (elapsed < lo) return elapsed - lo;
  if (elapsed > hi) return elapsed - hi;
  return 0;
}

/** Where the ideal car is after `t` seconds (metres along the route). */
export function idealDistAt(sched, t) {
  const k = sched.knots;
  if (t <= k[0].t) return k[0].d;
  for (let i = 0; i < k.length - 1; i++) {
    const a = k[i], b = k[i + 1];
    if (t >= a.t && t <= b.t) {
      if (b.t === a.t || b.d === a.d) return a.d;
      return a.d + (b.d - a.d) * (t - a.t) / (b.t - a.t);
    }
  }
  return k[k.length - 1].d;
}

/** Index of the first point strictly ahead of `along`, or -1 at the end. */
export function nextPointIndex(sched, along) {
  return sched.pointAlong.findIndex(d => d > along + 0.5);
}

/**
 * Average speed (km/h) needed from here to arrive at point `next` exactly on its ideal time.
 * Returns Infinity when the ideal time has already passed, null when not applicable.
 */
export function requiredSpeedKmh(sched, next, along, elapsed) {
  if (next < 1) return null;
  const remaining = sched.pointAlong[next] - along;
  if (remaining <= 0) return null;
  const from = Math.max(elapsed, sched.depart[next - 1]);
  const avail = sched.arrive[next] - from;
  if (avail <= 0.5) return Infinity;
  return remaining / avail * 3.6;
}

export function adviceFor(delta, tol) {
  if (delta == null || Number.isNaN(delta)) return { level: 'idle', text: '' };
  if (Math.abs(delta) <= tol) return { level: 'ok', text: 'ON PACE' };
  return delta > 0 ? { level: 'late', text: 'SPEED UP' } : { level: 'early', text: 'SLOW DOWN' };
}
