// Pure geometry helpers. Coordinates are [lat, lng] in degrees, distances in metres.
// No DOM, no Leaflet — keep this file testable with `node --test`.

const R = 6371008.8;
const RAD = Math.PI / 180;
const M_PER_DEG = R * RAD;

export function haversine(a, b) {
  const dLat = (b[0] - a[0]) * RAD;
  const dLng = (b[1] - a[1]) * RAD;
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Initial bearing a→b in degrees (0 = north, clockwise). */
export function bearing(a, b) {
  const p1 = a[0] * RAD, p2 = b[0] * RAD, dl = (b[1] - a[1]) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** Build a polyline with cumulative distance. */
export function buildLine(coords) {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversine(coords[i - 1], coords[i]));
  return { coords, cum, total: cum[cum.length - 1] || 0 };
}

// Project point p onto segment a-b using a local equirectangular approximation (fine at segment scale).
function projectSeg(p, a, b) {
  const k = Math.cos(p[0] * RAD);
  const ax = (a[1] - p[1]) * k, ay = a[0] - p[0];
  const dx = (b[1] - a[1]) * k, dy = b[0] - a[0];
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const x = ax + t * dx, y = ay + t * dy;
  return { t, dist: Math.hypot(x, y) * M_PER_DEG };
}

/**
 * Snap a GPS point to the route.
 * `hint` is the last segment index: we search near it first so that roads the route
 * uses twice (out-and-back sections) don't make us jump to the wrong pass.
 * Returns { seg, along (m from start), off (m from line), point:[lat,lng] }.
 */
export function snapToRoute(line, p, hint = null, { back = 10, ahead = 400, maxOff = 60 } = {}) {
  const n = line.coords.length;
  if (n < 2) return null;
  const scan = (lo, hi) => {
    let best = null;
    for (let i = lo; i < hi; i++) {
      const r = projectSeg(p, line.coords[i], line.coords[i + 1]);
      if (!best || r.dist < best.dist) best = { seg: i, t: r.t, dist: r.dist };
    }
    return best;
  };
  let best = hint == null ? null : scan(Math.max(0, hint - back), Math.min(n - 1, hint + ahead));
  if (!best || best.dist > maxOff) {
    const g = scan(0, n - 1);
    // Only jump elsewhere if it is clearly better.
    if (!best || g.dist < best.dist - 20) best = g;
  }
  const { seg, t } = best;
  const a = line.coords[seg], b = line.coords[seg + 1];
  return {
    seg,
    along: line.cum[seg] + t * (line.cum[seg + 1] - line.cum[seg]),
    off: best.dist,
    point: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])],
  };
}

/** Point at distance d along the route, plus the heading of that segment. */
export function pointAt(line, d) {
  const { coords, cum, total } = line;
  if (coords.length === 1) return { point: coords[0], seg: 0, heading: 0 };
  d = Math.max(0, Math.min(total, d));
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid; else hi = mid;
  }
  const a = coords[lo], b = coords[hi];
  const segLen = cum[hi] - cum[lo];
  const t = segLen > 0 ? (d - cum[lo]) / segLen : 0;
  return { point: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], seg: lo, heading: bearing(a, b) };
}

/** Sub-polyline between distances d0 and d1 (metres). */
export function sliceLine(line, d0, d1) {
  if (d1 <= d0) return [];
  const a = pointAt(line, d0), b = pointAt(line, d1);
  return [a.point, ...line.coords.slice(a.seg + 1, b.seg + 1), b.point];
}
