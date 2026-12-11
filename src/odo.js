// Odometer calibration: route-map metres  <->  roadbook metres. Pure functions, tested with `node --test`.
//
// Why: GPS is snapped onto the map route (OSRM geometry), but the organisers measured the roadbook with
// their own car's odometer. The two never agree exactly (often 1–3 %), and at 40 km/h every 1 % over
// 10 km is 9 seconds. The schedule must use ROADBOOK distances, because that is what the ideal times
// were computed from.
//
// Model
// -----
// g = metres along the route geometry (what snapToRoute gives)
// r = metres on the organisers' odometer (roadbook km × 1000)
// A reference {g, r} says "this spot on the route is roadbook km r/1000". It comes from a point placed on
// the map with a known roadbook km, or from a live "Sync km" tap while driving.
// The mapping is piecewise linear through the start (0, 0) and the accepted references. Past the last
// reference it continues with the overall factor (least-squares slope), but only once the references
// span at least EXTRAPOLATE_MIN_M; before that, a sync only corrects the offset (factor 1), so one early
// tap with a few metres of error can't skew the whole stage.

export const EXTRAPOLATE_MIN_M = 3000;

/**
 * refs: [{ g, r, ...anything }] in metres. Returns { anchors, rejected, ext }.
 * A reference is rejected (with a reason) when it is not after the previous accepted one,
 * is closer than minGap metres to it, or implies a section factor more than maxDev away from 1 (a typo).
 */
export function makeOdo(refs = [], { minGap = 100, maxDev = 0.2 } = {}) {
  const sorted = refs
    .filter(a => a && Number.isFinite(a.g) && Number.isFinite(a.r))
    .map(a => ({ ...a }))
    .sort((a, b) => a.g - b.g || a.r - b.r);
  const anchors = [{ g: 0, r: 0 }];
  const rejected = [];
  for (const a of sorted) {
    const last = anchors[anchors.length - 1];
    const dg = a.g - last.g, dr = a.r - last.r;
    let reason = '';
    if (a.g <= 0 || a.r <= 0) reason = 'must be after the start';
    else if (dg < minGap) reason = `too close to ${last.label ? `"${last.label}"` : 'the previous reference'}`;
    else if (dr <= 0) reason = `roadbook km is not after ${last.label ? `"${last.label}"` : 'the previous reference'}`;
    else if (Math.abs(dr / dg - 1) > maxDev) reason = `means a ${Math.round(Math.abs(dr / dg - 1) * 100)} % difference from the map; check the km`;
    if (reason) rejected.push({ ...a, reason });
    else anchors.push(a);
  }
  return { anchors, rejected, ext: extFactor(anchors, maxDev) };
}

function extFactor(anchors, maxDev) {
  const last = anchors[anchors.length - 1];
  if (anchors.length < 2 || last.g < EXTRAPOLATE_MIN_M) return 1;
  const n = anchors.length;
  const mg = anchors.reduce((s, a) => s + a.g, 0) / n;
  const mr = anchors.reduce((s, a) => s + a.r, 0) / n;
  let sgr = 0, sgg = 0;
  for (const a of anchors) { sgr += (a.g - mg) * (a.r - mr); sgg += (a.g - mg) ** 2; }
  const b = sgg > 0 ? sgr / sgg : 1;
  return Math.min(1 + maxDev, Math.max(1 - maxDev, b));
}

/** Index k of the section [anchors[k], anchors[k+1]] holding x (by key), or the last index past the end. */
function section(anchors, x, key) {
  for (let k = 0; k < anchors.length - 1; k++) if (x <= anchors[k + 1][key]) return k;
  return anchors.length - 1;
}

/** Route-map metres → roadbook metres. A null odo is the identity. */
export function toRoadbook(odo, g) {
  if (!odo || g <= 0) return g;
  const A = odo.anchors, k = section(A, g, 'g');
  if (k === A.length - 1) return A[k].r + (g - A[k].g) * odo.ext;
  const a = A[k], b = A[k + 1];
  return a.r + (g - a.g) * (b.r - a.r) / (b.g - a.g);
}

/** Roadbook metres → route-map metres (inverse of toRoadbook). */
export function toRoute(odo, r) {
  if (!odo || r <= 0) return r;
  const A = odo.anchors, k = section(A, r, 'r');
  if (k === A.length - 1) return A[k].g + (r - A[k].r) / odo.ext;
  const a = A[k], b = A[k + 1];
  return a.g + (r - a.r) * (b.g - a.g) / (b.r - a.r);
}

/** Local factor dr/dg at route distance g: roadbook metres per map metre. */
export function factorAt(odo, g) {
  if (!odo) return 1;
  const A = odo.anchors, k = section(A, g, 'g');
  if (k === A.length - 1) return odo.ext;
  return (A[k + 1].r - A[k].r) / (A[k + 1].g - A[k].g);
}
