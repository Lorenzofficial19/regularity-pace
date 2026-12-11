// Place search for adding points by typing ("like Maps or Waze"): suggestions as you type.
// - searchPlaces(): Photon (photon.komoot.io), a free OpenStreetMap geocoder built for search-as-you-type,
//   no API key. It has had outages, so every call has a timeout.
// - searchPlacesOnce(): Nominatim (nominatim.openstreetmap.org), used only for an explicit search
//   (Enter / "Search more"). Its usage policy forbids autocomplete and allows max 1 request per second.
// Pure helpers are exported for tests.

const PHOTON = 'https://photon.komoot.io/api/';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';

/** fetch() with a timeout that also follows the caller's abort signal. */
async function fetchJson(url, { signal, timeoutMs = 4000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  const onAbort = () => ctl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`search server answered ${res.status}`);
    return await res.json();
  } catch (e) {
    if (ctl.signal.aborted && !signal?.aborted) throw new Error('search server did not answer');
    throw e;
  } finally {
    clearTimeout(t);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Coordinates typed or pasted: "4.6946, -74.0306", "4.6946 -74.0306", or a Google Maps link.
 * Google place links carry the exact pin as !3d<lat>!4d<lng>; the @lat,lng part is only the view centre,
 * so the pin wins when both are present.
 */
export function parseCoords(text) {
  const s = String(text ?? '');
  const m = s.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) || s.match(/@?(-?\d{1,2}\.\d+)\s*[, ]\s*(-?\d{1,3}\.\d+)/);
  if (!m) return null;
  const lat = +m[1], lng = +m[2];
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return null;
  return { lat, lng };
}

/**
 * Search URL. `near` biases results towards an area: pass the MAP CENTRE, not the GPS fix.
 * It is rounded to 2 decimals (~1 km) so the search server never gets a precise position.
 */
export function photonUrl(q, near, { limit = 7, zoom } = {}) {
  const u = new URLSearchParams({ q, limit: String(limit) });
  if (near && Number.isFinite(near[0]) && Number.isFinite(near[1])) {
    u.set('lat', near[0].toFixed(2));
    u.set('lon', near[1].toFixed(2));
    if (zoom) u.set('zoom', String(Math.round(Math.min(14, Math.max(8, zoom)))));
  }
  return `${PHOTON}?${u}`;
}

/** Photon GeoJSON feature → { lat, lng, title, sub, type }. */
export function placeFromPhoton(f) {
  const p = f?.properties || {};
  const [lng, lat] = f?.geometry?.coordinates || [];
  const street = [p.street, p.housenumber].filter(Boolean).join(' ');
  const title = p.name || street || p.district || p.city || p.state || 'Unnamed place';
  const parts = [p.name ? street : '', p.district || p.locality, p.city, p.county !== p.city ? p.county : '', p.state, p.country];
  const sub = [...new Set(parts.filter(x => x && x !== title))].join(', ');
  return { lat: +lat, lng: +lng, title, sub, type: p.osm_value || p.type || '' };
}

/** Drop repeats (Photon returns each piece of a long street separately). */
export function dedupePlaces(list) {
  const seen = new Set();
  return list.filter(pl => {
    if (!Number.isFinite(pl.lat) || !Number.isFinite(pl.lng)) return false;
    const k = `${pl.title}|${pl.sub}`.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Nominatim search URL: results are preferred (not limited) inside a ~1° box around `near` (rounded to ~1 km). */
export function nominatimUrl(q, near, { limit = 7, lang = 'es' } = {}) {
  const u = new URLSearchParams({ q, format: 'jsonv2', limit: String(limit), addressdetails: '1', 'accept-language': lang });
  if (near && Number.isFinite(near[0]) && Number.isFinite(near[1])) {
    const la = +near[0].toFixed(2), lo = +near[1].toFixed(2);
    u.set('viewbox', [lo - 0.5, la + 0.5, lo + 0.5, la - 0.5].map(v => v.toFixed(2)).join(','));
  }
  return `${NOMINATIM}?${u}`;
}

/** Nominatim result → { lat, lng, title, sub, type }. */
export function placeFromNominatim(r) {
  const a = r?.address || {};
  const parts = String(r?.display_name || '').split(',').map(s => s.trim()).filter(Boolean);
  const street = [a.road, a.house_number].filter(Boolean).join(' ');
  const title = r?.name || street || parts[0] || 'Unnamed place';
  const area = [r?.name ? street : '', a.suburb || a.neighbourhood || a.city_district, a.city || a.town || a.village || a.municipality, a.state, a.country];
  const sub = [...new Set(area.filter(x => x && x !== title))].join(', ') || parts.slice(1).join(', ');
  return { lat: +r?.lat, lng: +r?.lon, title, sub, type: r?.type || '' };
}

/** As-you-type suggestions (Photon). */
export async function searchPlaces(q, near, { signal, zoom, limit, timeoutMs } = {}) {
  const data = await fetchJson(photonUrl(q, near, { zoom, limit }), { signal, timeoutMs });
  return dedupePlaces((data.features || []).map(placeFromPhoton));
}

/** One explicit search (Nominatim). Call it only on Enter / a button, at most once per second. */
export async function searchPlacesOnce(q, near, { signal, lang, timeoutMs = 8000 } = {}) {
  const data = await fetchJson(nominatimUrl(q, near, { lang }), { signal, timeoutMs });
  return dedupePlaces((Array.isArray(data) ? data : []).map(placeFromNominatim));
}
