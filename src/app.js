// UI, map and GPS wiring. Maths lives in pace.js / geo.js.
import { haversine, snapToRoute, pointAt, sliceLine } from './geo.js';
import { buildSchedule, idealRangeAt, deltaFor, idealDistAt, nextPointIndex, requiredSpeedKmh, adviceFor, clockToElapsed, zoneAt, nextZone } from './pace.js';
import { fetchRoute, straightRoute, instructionText, instructionIcon } from './route.js';
import { makeOdo, toRoadbook, toRoute, factorAt } from './odo.js';
import { parseCoords, searchPlaces, searchPlacesOnce } from './places.js';
import { fitImage, MAX_FILES, roadbookPoints, roadbookZones, entryLabel } from './roadbook.js';
import { readRoadbook, MODEL } from './claude.js';

const $ = s => document.querySelector(s);
const KEY = 'regularity-pace.v1';
const KINDS = { start: 'Start', cp: 'Checkpoint', change: 'Speed change', via: 'Via (route only)', finish: 'Finish' };
const SMALL = k => k === 'via' || k === 'change';
const TIMED = k => k === 'cp' || k === 'finish';

const S = {
  // points[i].km = roadbook km (optional). byKm = placed from that km (position follows the calibration);
  // otherwise a point with a km is a calibration reference. odoRefs = live "Sync km" taps {km, g, lat, lng, t, label}.
  plan: { name: 'My rally', startTime: null, tolerance: 1, points: [], zones: [], odoRefs: [] },
  settings: { voice: false, lang: 'es', mapStyle: 'hybrid', sim: false, simSpeed: 40, clockOffset: 0, recentPlaces: [] },
  route: null, sched: null, schedErr: '',
  odo: null, odoWarn: [], syncAt: null, pick: null, // odo maps route metres (g) <-> roadbook metres (r), see odo.js
  log: [], track: [], run: 0, passed: new Set(), zoneBadge: null,
  fix: null, along: null, hint: null, off: 0, speed: null,
  running: false, watchId: null, simTimer: null, simAlong: 0, wake: null,
  follow: true, addMode: false, openSheet: null,
  said: { pace: 0, cp: new Set(), turn: new Set(), zone: new Set(), limit: 0 },
};
// Official rally time = phone time + offset (set with the clock sync button).
const now = () => Date.now() + (+S.settings.clockOffset || 0);

// ---------- helpers
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const fmtClock = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const fmtKm = m => (m / 1000).toFixed(2);
const fmtDur = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`; };
const fmtDist = m => m < 1000 ? `${Math.max(0, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`;
const fmtDelta = s => `${s > 0 ? '+' : s < 0 ? '−' : '±'}${Math.abs(s).toFixed(1)} s`;
const sig = () => JSON.stringify(S.plan.points.map(p => [(+p.lat).toFixed(6), (+p.lng).toFixed(6)]));
const routeValid = () => S.route && S.route.sig === sig();
// Roadbook km of a point, or null. Distances on the route (g, metres) <-> roadbook metres (r).
const kmOf = p => (p?.km === '' || p?.km == null || !Number.isFinite(+p.km) ? null : +p.km);
const parseKm = v => { const s = String(v ?? '').trim().replace(',', '.'); const n = parseFloat(s); return s === '' || !(n >= 0) ? null : +n.toFixed(3); };
const rbOf = g => toRoadbook(S.odo, g);
const geoOf = r => toRoute(S.odo, r);
let toastT;
function toast(msg, ms = 2200) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms); }

function save() {
  try { localStorage.setItem(KEY, JSON.stringify({ plan: S.plan, settings: S.settings, route: S.route, log: S.log, run: S.run, track: S.track })); } catch { /* storage full or blocked */ }
}
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!d) return;
    Object.assign(S.plan, d.plan || {});
    Object.assign(S.settings, d.settings || {});
    S.log = d.log || []; S.run = d.run || 0; S.track = d.track || [];
    S.plan.zones ||= [];
    S.plan.odoRefs ||= [];
    S.settings.recentPlaces ||= [];
    S.route = d.route || null;
  } catch { /* ignore corrupt storage */ }
}

// ---------- map
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([4.65, -74.08], 12);
// Satellite imagery: Esri World Imagery (free with attribution). Labels/roads are overlaid for "hybrid".
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
const esriAttr = 'Imagery © Esri, Maxar, Earthstar Geographics';
const CARTO_ATTR = '© OpenStreetMap contributors © CARTO';
const layer = {
  sat: () => L.tileLayer(`${ESRI}World_Imagery/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 20, maxNativeZoom: 19, attribution: esriAttr }),
  roads: () => L.tileLayer(`${ESRI}Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 20, maxNativeZoom: 19, opacity: 0.9 }),
  labels: () => L.tileLayer(`${ESRI}Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 20, maxNativeZoom: 19 }),
  street: () => L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', { maxZoom: 20, subdomains: 'abcd', attribution: CARTO_ATTR }),
  night: () => L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', { maxZoom: 20, subdomains: 'abcd', attribution: CARTO_ATTR }),
};
const MAP_STYLES = {
  hybrid: { label: 'Satellite + roads', layers: ['sat', 'roads', 'labels'] },
  sat: { label: 'Satellite', layers: ['sat'] },
  street: { label: 'Street map', layers: ['street'] },
  night: { label: 'Night map', layers: ['night'] },
};
const tileCache = {};
let activeTiles = [];
const routeCasing = L.polyline([], { color: '#0b3d91', weight: 11, opacity: 0.9 }).addTo(map);
const routeLine = L.polyline([], { color: '#3d9bff', weight: 7, opacity: 1 }).addTo(map);
const doneLine = L.polyline([], { color: '#8a94a6', weight: 7, opacity: 1 }).addTo(map);
const pointsLayer = L.layerGroup().addTo(map);
const zonesLayer = L.layerGroup().addTo(map);
const accCircle = L.circle([0, 0], { radius: 0, color: '#3d9bff', weight: 1, fillOpacity: 0.08 });
const meIcon = L.divIcon({ className: 'me', iconSize: [30, 30], html: '<svg viewBox="0 0 30 30"><circle cx="15" cy="15" r="13" fill="#1a73e8" stroke="#fff" stroke-width="3"/><path id="meArrow" d="M15 6 L21 21 L15 17.5 L9 21 Z" fill="#fff"/></svg>' });
const me = L.marker([0, 0], { icon: meIcon, zIndexOffset: 1000, interactive: false });
const ghost = L.marker([0, 0], { icon: L.divIcon({ className: 'ghost-car', iconSize: [18, 18] }), interactive: false, title: 'Ideal car' });

function setTiles() {
  activeTiles.forEach(l => map.removeLayer(l));
  const style = MAP_STYLES[S.settings.mapStyle] ? S.settings.mapStyle : 'hybrid';
  activeTiles = MAP_STYLES[style].layers.map(k => (tileCache[k] ||= layer[k]()).addTo(map));
  document.body.classList.toggle('night', style === 'night');
  const el = document.querySelector('#oMap'); if (el) el.value = style;
}
function cycleMap() {
  const keys = Object.keys(MAP_STYLES);
  S.settings.mapStyle = keys[(keys.indexOf(S.settings.mapStyle) + 1) % keys.length];
  setTiles(); save(); toast(MAP_STYLES[S.settings.mapStyle].label, 1200);
}

function pinLabel(i) {
  const p = S.plan.points[i];
  if (p.kind === 'start') return 'S';
  if (p.kind === 'finish') return 'F';
  if (SMALL(p.kind)) return p.kind === 'change' ? '»' : '·';
  return String(S.plan.points.slice(0, i + 1).filter(q => q.kind === 'cp').length);
}

function drawPoints() {
  pointsLayer.clearLayers();
  const editing = S.openSheet === 'plan';
  S.plan.points.forEach((p, i) => {
    const size = SMALL(p.kind) ? 18 : 28;
    const m = L.marker([p.lat, p.lng], {
      draggable: editing,
      icon: L.divIcon({ className: '', iconSize: [size, size], html: `<div class="mk ${p.kind}" style="width:${size}px;height:${size}px">${p.kind === 'via' ? '' : esc(pinLabel(i))}</div>` }),
      title: p.name,
    });
    // A dragged point is pinned to the map; if it has a roadbook km it becomes a calibration reference.
    m.on('dragend', () => { const ll = m.getLatLng(); p.lat = +ll.lat.toFixed(6); p.lng = +ll.lng.toFixed(6); p.byKm = false; changed(); });
    m.bindTooltip(esc(p.name || KINDS[p.kind]), { direction: 'top', offset: [0, -size / 2] });
    pointsLayer.addLayer(m);
  });
}

function drawRoute(fit) {
  const coords = routeValid() ? S.route.coords : S.plan.points.map(p => [p.lat, p.lng]);
  routeCasing.setLatLngs(coords); routeLine.setLatLngs(coords);
  routeLine.setStyle({ dashArray: routeValid() && S.route.source === 'osrm' ? null : '8 10' });
  doneLine.setLatLngs([]);
  drawZones();
  if (fit && coords.length > 1) map.fitBounds(L.latLngBounds(coords), { padding: [40, 40], paddingBottomRight: [0, 200] });
}

function drawZones() {
  zonesLayer.clearLayers();
  if (!routeValid()) return;
  for (const z of S.plan.zones) {
    const seg = sliceLine(S.route, geoOf(z.fromKm * 1000), geoOf(z.toKm * 1000));
    if (seg.length > 1) zonesLayer.addLayer(L.polyline(seg, { color: '#ff2d55', weight: 9, opacity: 0.9, dashArray: '2 10', lineCap: 'round' }).bindTooltip(`${esc(z.name || 'Speed control')} · max ${esc(z.maxKmh)} km/h`));
  }
}

// ---------- odometer calibration (maths in odo.js)
/** Calibration references: points placed on the map that have a roadbook km, plus live Sync km taps. */
function odoRefList(syncs = S.plan.odoRefs) {
  const pa = S.route.pointAlong, out = [];
  S.plan.points.forEach((p, i) => { const km = kmOf(p); if (i > 0 && !p.byKm && km != null) out.push({ g: pa[i], r: km * 1000, label: p.name, src: 'point', i }); });
  syncs.forEach((x, j) => out.push({ g: x.g, r: x.km * 1000, label: x.label, src: 'sync', j, cand: x.cand }));
  return out;
}

/** Build S.odo from the references, then move points placed by roadbook km to where that km now falls. */
function applyOdo() {
  S.odo = null; S.odoWarn = [];
  if (!routeValid()) return;
  S.odo = makeOdo(odoRefList());
  const pts = S.plan.points, pa = S.route.pointAlong;
  let moved = false;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i], km = kmOf(p);
    if (!p.byKm || km == null) continue;
    let g = geoOf(km * 1000);
    // keep the route order: stay after the previous point and before the next point pinned to the map
    const lo = pa[i - 1] + 1;
    let hi = S.route.total - 1;
    for (let j = i + 1; j < pts.length; j++) if (!pts[j].byKm || j === pts.length - 1) { hi = pa[j] - 1; break; }
    if (g < lo || g > hi) { S.odoWarn.push(`"${p.name}" (km ${km}) doesn't fit between its neighbours. Check its km or the point order.`); g = Math.min(hi, Math.max(lo, g)); }
    if (Math.abs(g - pa[i]) > 0.05) {
      pa[i] = g;
      const pt = pointAt(S.route, g).point;
      p.lat = +pt[0].toFixed(6); p.lng = +pt[1].toFixed(6);
      moved = true;
    }
  }
  if (moved) S.route.sig = sig(); // same road geometry, the km points just slid along it
}

/** After re-routing, put the live sync taps back on the new geometry, in km order. */
function resnapSyncs() {
  let hint = null;
  for (const x of [...S.plan.odoRefs].sort((a, b) => a.km - b.km)) {
    const sn = snapToRoute(S.route, [x.lat, x.lng], hint, { maxOff: 100 });
    if (sn) { x.g = +sn.along.toFixed(1); hint = sn.seg; }
  }
}

/** Move a point placed by km to its place in the list after its km was edited. */
function moveByKm(i) {
  if (!routeValid()) return;
  const pts = S.plan.points, pa = S.route.pointAlong, r = kmOf(pts[i]) * 1000;
  const [p] = pts.splice(i, 1); pa.splice(i, 1);
  let at = pa.findIndex((g, k) => k > 0 && rbOf(g) > r);
  if (at < 1) at = pts.length - 1;
  pts.splice(at, 0, p); pa.splice(at, 0, geoOf(r));
  S.route.sig = sig();
}

// ---------- plan & schedule
function refreshSchedule() {
  S.sched = null; S.schedErr = '';
  applyOdo();
  if (!routeValid()) return;
  const st = S.plan.startTime;
  const needsStart = S.plan.points.some(p => p.arriveAt || p.leaveAt);
  if (needsStart && !st) { S.schedErr = 'Set the start time (hour zero) to use arrival / leave times'; return; }
  const pts = S.plan.points.map(p => ({ ...p, arriveSec: clockToElapsed(p.arriveAt, st), departSec: clockToElapsed(p.leaveAt, st) }));
  // The schedule runs on ROADBOOK distances: that is what the organisers' ideal times come from.
  try { S.sched = buildSchedule(pts, S.route.pointAlong.map(rbOf)); } catch (e) { S.schedErr = e.message; }
}

function changed({ redraw = true } = {}) {
  normaliseKinds();
  refreshSchedule();
  save();
  if (redraw) { drawPoints(); drawRoute(false); }
  renderPlan();
}

function normaliseKinds() {
  const pts = S.plan.points;
  if (!pts.length) return;
  pts[0].kind = 'start';
  if (pts.length > 1) pts[pts.length - 1].kind = 'finish';
  for (let i = 1; i < pts.length - 1; i++) if (pts[i].kind === 'start' || pts[i].kind === 'finish') pts[i].kind = 'cp';
}

function addPoint(lat, lng, name) {
  const pts = S.plan.points;
  const prev = pts[pts.length - 1];
  if (prev && prev.kind === 'finish') prev.kind = 'cp';
  pts.push({ name: name || (pts.length ? `Point ${pts.length + 1}` : 'Start'), lat: +(+lat).toFixed(6), lng: +(+lng).toFixed(6), speedKmh: prev ? prev.speedKmh : 40, holdSec: 0, arriveAt: '', leaveAt: '', note: '', kind: pts.length ? 'finish' : 'start', km: '', byKm: false });
  changed();
  toast(`Added ${pts[pts.length - 1].name}`);
}

/**
 * Insert a point on the existing route at a roadbook distance, without re-routing (works offline).
 * It stays "placed by km": when the calibration changes, it slides to where that roadbook km now falls.
 */
function insertAtKm(km, kind) {
  if (!routeValid()) { toast('Build the route first'); return; }
  const d = geoOf(km * 1000);
  if (!(km > 0 && d < S.route.total)) { toast(`Roadbook km must be between 0 and ${fmtKm(rbOf(S.route.total))}`); return; }
  const pa = S.route.pointAlong;
  const at = pa.findIndex(x => x > d);
  const prev = S.plan.points[at - 1];
  const { point } = pointAt(S.route, d);
  const label = { cp: 'CP', change: 'Speed change', via: 'Via' }[kind] || 'Point';
  S.plan.points.splice(at, 0, { name: `${label} km ${km}`, lat: +point[0].toFixed(6), lng: +point[1].toFixed(6), speedKmh: prev?.speedKmh ?? 40, holdSec: 0, arriveAt: '', leaveAt: '', note: '', kind, km, byKm: true });
  pa.splice(at, 0, d);
  S.route.sig = sig();
  changed();
  toast(`Added at km ${km}. Set its speed or time below.`);
  requestAnimationFrame(() => document.querySelector(`#pList li[data-i="${at}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
}

function renderZones() {
  $('#zList').innerHTML = S.plan.zones.map((z, i) => `<li class="zone" data-z="${i}">
    <input data-f="name" value="${esc(z.name)}" placeholder="Name" aria-label="Name">
    <label>From km<input data-f="fromKm" type="number" inputmode="decimal" step="0.01" value="${esc(z.fromKm)}"></label>
    <label>To km<input data-f="toKm" type="number" inputmode="decimal" step="0.01" value="${esc(z.toKm)}"></label>
    <label>Max km/h<input data-f="maxKmh" type="number" inputmode="decimal" value="${esc(z.maxKmh)}"></label>
    <button data-a="zdel" aria-label="Delete speed control">✕</button></li>`).join('') || '<li class="hint">No speed controls. Add one for every "control de velocidad" zone in the roadbook.</li>';
}

async function buildRoute(fit = true) {
  const pts = S.plan.points;
  if (pts.length < 2) { toast('Add at least a start and a finish'); return false; }
  const btn = $('#bRoute'); btn.disabled = true; btn.textContent = 'Routing…';
  // Route only through points pinned on the map. Points placed by roadbook km are dropped back onto the
  // road afterwards (applyOdo), so they can never pull the route into a detour.
  const pinned = pts.map((p, i) => i).filter(i => i === 0 || i === pts.length - 1 || !(pts[i].byKm && kmOf(pts[i]) != null));
  const way = pinned.map(i => pts[i]);
  try {
    S.route = await fetchRoute(way);
  } catch (e) {
    S.route = straightRoute(way);
    toast(`Road routing failed (${e.message}). Using straight lines — rebuild when online.`, 4000);
  }
  const pa = new Array(pts.length);
  pinned.forEach((i, k) => { pa[i] = S.route.pointAlong[k]; });
  for (let i = 1; i < pts.length; i++) if (pa[i] == null) pa[i] = pa[i - 1]; // placeholder, applyOdo places it
  S.route.pointAlong = pa;
  S.route.sig = sig();
  resnapSyncs();
  btn.disabled = false; btn.textContent = 'Build road route';
  refreshSchedule(); save(); drawPoints(); drawRoute(fit); renderPlan();
  return true;
}

function renderPlan() {
  const { plan } = S;
  $('#pName').value = plan.name || '';
  $('#pStart').value = plan.startTime ? fmtClock(plan.startTime) : '';
  $('#pTol').value = plan.tolerance;
  $('#pOffset').value = (S.settings.clockOffset / 1000).toFixed(1);
  renderZones();
  const last = plan.points.length - 1;
  const sc = S.sched;
  $('#pList').innerHTML = plan.points.map((p, i) => {
    let info = routeValid() ? `km ${fmtKm(rbOf(S.route.pointAlong[i]))}` : 'Build the route to see distances';
    if (sc) {
      const when = plan.startTime ? fmtClock(plan.startTime + sc.arrive[i] * 1000) : `+${fmtDur(sc.arrive[i])}`;
      info = `km ${fmtKm(sc.pointAlong[i])} · ideal ${when}${i < last ? ` · then ${sc.segSpeed[i].toFixed(1)} km/h` : ''}`;
    }
    const km = kmOf(p);
    const unused = S.odo?.rejected.some(x => x.src === 'point' && x.i === i);
    const tag = i === 0 ? '' : p.byKm && km != null ? 'placed by roadbook km' : km != null ? (unused ? 'reference NOT used, see calibration' : 'calibration reference') : '';
    if (tag) info += ` · ${tag}`;
    return `<li class="pt k-${p.kind}" data-i="${i}">
      <div class="pt-head"><span class="pin">${esc(pinLabel(i))}</span>
        <input data-f="name" value="${esc(p.name)}" aria-label="Name">
        <select data-f="kind" aria-label="Type">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}"${k === p.kind ? ' selected' : ''}>${v}</option>`).join('')}</select></div>
      <div class="pt-grid">
        <label>Roadbook km<input data-f="km" type="text" inputmode="decimal" autocomplete="off" value="${i === 0 ? '0' : esc(km ?? '')}"${i === 0 ? ' disabled' : ' placeholder="optional"'}></label>
        <label>Avg to next, km/h<input data-f="speedKmh" type="number" inputmode="decimal" step="0.1" min="0" value="${esc(i === last ? '' : p.speedKmh)}"${i === last ? ' disabled placeholder="—"' : ''}></label>
        <label>Hold, s<input data-f="holdSec" type="number" inputmode="numeric" min="0" value="${esc(p.holdSec || 0)}"></label>
        <label>Arrive at${i === 0 ? ' (start)' : ''}<input data-f="arriveAt" type="time" step="1" value="${esc(p.arriveAt || '')}"${i === 0 ? ' disabled' : ''}></label>
        <label>Leave at<input data-f="leaveAt" type="time" step="1" value="${esc(p.leaveAt || '')}"${i === last ? ' disabled' : ''}></label>
      </div>
      <input data-f="note" class="note" value="${esc(p.note || '')}" placeholder="Roadbook note (optional), e.g. after the bridge, right">
      <div class="pt-foot"><span>${esc(info)}</span><span><button data-a="up" aria-label="Move up">↑</button> <button data-a="down" aria-label="Move down">↓</button> <button data-a="del" aria-label="Delete">✕</button></span></div>
    </li>`;
  }).join('');

  let html = '';
  if (plan.points.length < 2) html = 'Add at least a start and a finish.';
  else if (!routeValid()) html = '<span class="warn">Points changed — build the route again.</span>';
  else {
    if (S.route.source !== 'osrm') html += '<div class="warn">Straight-line route (no road routing). Distances will be short.</div>';
    if (S.schedErr) html += `<div class="warn">${esc(S.schedErr)}</div>`;
    else if (sc) {
      const rbTotal = rbOf(S.route.total), calibrated = S.odo?.anchors.length > 1;
      html += `Route ${fmtDist(rbTotal)}${calibrated ? ` roadbook (map ${fmtDist(S.route.total)})` : ''} · ideal time ${fmtDur(sc.total)}${plan.startTime ? ` · finish ${fmtClock(plan.startTime + sc.total * 1000)}` : ' · set a start time'}`;
    }
    S.odoWarn.forEach(w => { html += `<div class="warn">${esc(w)}</div>`; });
    if (sc) sc.segSpeed.forEach((v, i) => { if (v > 110 || (v > 0 && v < 5)) html += `<div class="warn">Check "${esc(plan.points[i].name)}" → "${esc(plan.points[i + 1].name)}": that needs ${v.toFixed(1)} km/h. Is a time or km wrong?</div>`; });
  }
  $('#pSummary').innerHTML = html;
  renderOdo();
}

function renderOdo() {
  const sum = $('#odoSummary'), list = $('#odoList');
  if (!routeValid() || !S.odo) { sum.textContent = 'Build the route to calibrate.'; list.innerHTML = ''; return; }
  const A = S.odo.anchors, total = S.route.total;
  const f = rbOf(total) / total;
  const pct = x => `${x >= 1 ? '+' : '−'}${Math.abs((x - 1) * 100).toFixed(2)} %`;
  sum.innerHTML = A.length > 1
    ? `${A.length - 1} reference${A.length > 2 ? 's' : ''} in use. Over the whole route the roadbook is <b>${pct(f)}</b> vs the map (factor ${f.toFixed(4)}).${S.odo.ext === 1 && A[A.length - 1].g < total - 1 ? '<br><span class="warn">Past the last reference only the offset is corrected (references cover less than 3 km).</span>' : ''}`
    : 'No references yet, so map distances count as roadbook km (factor 1.0000).';
  const row = (a, k, bad) => {
    const prev = A[k - 1];
    const detail = bad ? `Not used: ${a.reason}` : `roadbook km ${fmtKm(a.r)} · map km ${fmtKm(a.g)} · section ×${((a.r - prev.r) / (a.g - prev.g)).toFixed(4)}`;
    const del = a.src === 'sync' ? `<button class="ghost" data-a="odel" data-j="${a.j}" aria-label="Delete this sync">✕</button>` : '';
    return `<li class="odoref${bad ? ' bad' : ''}"><div><b>${esc(a.label || 'Reference')}</b> <span class="tag">${a.src === 'sync' ? 'Sync km' : 'point'}</span><small>${esc(detail)}${bad && a.src === 'point' ? '. Fix the km on the point above.' : ''}</small></div>${del}</li>`;
  };
  list.innerHTML = A.slice(1).map((a, k) => row(a, k + 1, false)).join('') + S.odo.rejected.map(a => row(a, 0, true)).join('');
}

// ---------- GPS / simulation
function onFix(f) {
  if (!routeValid()) return;
  const p = [f.lat, f.lng];
  const sn = snapToRoute(S.route, p, S.hint);
  if (!sn) return;
  const prev = S.fix;
  let v = Number.isFinite(f.speed) && f.speed >= 0 ? f.speed : null;
  if (v == null && prev) { const dt = (f.t - prev.t) / 1000; if (dt > 0) v = haversine([prev.lat, prev.lng], p) / dt; }
  if (v != null) S.speed = S.speed == null ? v : S.speed * 0.35 + v * 0.65;
  if (prev && S.along != null) checkCrossings(rbOf(S.along), prev.t, rbOf(sn.along), f.t);

  S.fix = f; S.along = sn.along; S.hint = sn.seg; S.off = sn.off;
  if (S.sched && S.plan.startTime) {
    const el = (f.t - S.plan.startTime) / 1000, rb = rbOf(sn.along);
    // [run, t, roadbook m, delta s, km/h, lat, lng, acc m, route-map m]
    if (el >= 0) S.track.push([S.run, f.t, +rb.toFixed(1), +deltaFor(el, idealRangeAt(S.sched, rb)).toFixed(2), +((S.speed || 0) * 3.6).toFixed(1), +f.lat.toFixed(6), +f.lng.toFixed(6), Math.round(f.acc || 0), +sn.along.toFixed(1)]);
  }
  const heading = Number.isFinite(f.heading) ? f.heading : pointAt(S.route, sn.along).heading;
  me.setLatLng(p).addTo(map);
  const arrow = me.getElement()?.querySelector('svg');
  if (arrow) arrow.style.transform = `rotate(${heading}deg)`;
  accCircle.setLatLng(p).setRadius(f.acc || 0).addTo(map);
  doneLine.setLatLngs([...S.route.coords.slice(0, sn.seg + 1), sn.point]);
  if (S.follow) map.setView(p, Math.max(map.getZoom(), 16), { animate: true });
}

/** a0, a1: roadbook metres before / after this fix (schedule distances are roadbook metres). */
function checkCrossings(a0, t0, a1, t1) {
  if (!S.sched || !S.plan.startTime || a1 <= a0) return;
  S.plan.points.forEach((pt, i) => {
    const d = S.sched.pointAlong[i];
    if (!TIMED(pt.kind) || S.passed.has(i) || !(d > a0 && d <= a1 + 3)) return;
    const tx = t0 + (Math.min(d, a1) - a0) / (a1 - a0) * (t1 - t0);
    const delta = (tx - S.plan.startTime) / 1000 - S.sched.arrive[i];
    S.passed.add(i);
    S.log.push({ run: S.run, i, name: pt.name, ideal: S.plan.startTime + S.sched.arrive[i] * 1000, actual: tx, delta });
    save(); renderLog();
    toast(`${pt.name}: ${fmtDelta(delta)}`, 4000);
    say(`${pt.name}. ${spokenDelta(delta)}`);
  });
}

function startGps() {
  if (!('geolocation' in navigator)) { toast('This browser has no GPS access'); return false; }
  S.watchId = navigator.geolocation.watchPosition(
    pos => onFix({ lat: pos.coords.latitude, lng: pos.coords.longitude, speed: pos.coords.speed, heading: pos.coords.heading, acc: pos.coords.accuracy, t: (pos.timestamp || Date.now()) + (+S.settings.clockOffset || 0) }),
    err => toast(err.code === 1 ? 'Location permission denied. Allow it in the browser settings.' : `GPS: ${err.message}`, 4000),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  return true;
}

function startSim() {
  const t = now();
  if (!S.plan.startTime || S.plan.startTime > t || t - S.plan.startTime > (S.sched.total + 600) * 1000) {
    if (S.plan.points.some(p => p.arriveAt || p.leaveAt)) { toast('Practice: set a start time close to now (your plan uses clock times)', 4000); return false; }
    S.plan.startTime = Math.floor(t / 1000) * 1000; save(); refreshSchedule(); renderPlan();
    toast('Practice: start time set to now');
  }
  S.simAlong = 0;
  const step = () => {
    S.simAlong = Math.min(S.route.total, S.simAlong + S.settings.simSpeed / 3.6);
    const { point, heading } = pointAt(S.route, S.simAlong);
    const j = () => (Math.random() - 0.5) * 0.00003; // ~±2 m of GPS noise
    onFix({ lat: point[0] + j(), lng: point[1] + j(), speed: S.settings.simSpeed / 3.6, heading, acc: 5, t: now() });
  };
  step();
  S.simTimer = setInterval(step, 1000);
  return true;
}

async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator) S.wake = await navigator.wakeLock.request('screen');
    else if (!on && S.wake) { await S.wake.release(); S.wake = null; }
  } catch { /* not supported or denied */ }
}

async function toggleDrive() {
  if (S.running) return stopDrive();
  if (S.plan.points.length < 2) { openSheet('plan'); toast('Add at least a start and a finish'); return; }
  if (!routeValid() && !(await buildRoute(false))) return;
  if (!S.sched) { openSheet('plan'); toast(S.schedErr || 'Check the plan'); return; }
  S.run += 1; S.passed = new Set(); S.fix = null; S.along = null; S.hint = null; S.speed = null;
  S.said = { pace: 0, cp: new Set(), turn: new Set(), zone: new Set(), limit: 0 };
  S.track = [];
  const ok = S.settings.sim ? startSim() : startGps();
  if (!ok) return;
  S.running = true; S.follow = true;
  ghost.addTo(map);
  keepAwake(true);
  if (!S.settings.sim && !S.plan.startTime) toast('Set your start time in Plan to get a delta', 3500);
  $('#bGo').textContent = 'Stop'; $('#bGo').classList.add('stop');
  closeSheets();
}

function stopDrive() {
  if (S.watchId != null) navigator.geolocation.clearWatch(S.watchId);
  clearInterval(S.simTimer);
  S.watchId = null; S.simTimer = null; S.running = false;
  keepAwake(false);
  [me, accCircle, ghost].forEach(l => map.removeLayer(l));
  $('#bGo').textContent = 'Start'; $('#bGo').classList.remove('stop');
  $('#turn').hidden = true;
}

// ---------- voice
function say(text) {
  if (!S.settings.voice || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = S.settings.lang === 'es' ? 'es-CO' : 'en-US';
  u.rate = 1.05;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}
function spokenDelta(d) {
  const n = Math.abs(d).toFixed(1).replace('.0', '');
  if (S.settings.lang === 'es') return Math.abs(d) < 0.05 ? 'en tiempo' : `${n} segundos ${d > 0 ? 'tarde' : 'adelantado'}`;
  return Math.abs(d) < 0.05 ? 'on time' : `${n} seconds ${d > 0 ? 'late' : 'early'}`;
}

// ---------- the live loop (4x per second; extrapolates between 1 Hz GPS fixes)
/** Route-map metres now, moved on by speed × age of the last fix. */
function curAlong(tNow = now()) {
  if (S.along == null || !routeValid()) return null;
  const age = S.fix ? Math.min(3, Math.max(0, (tNow - S.fix.t) / 1000)) : 0;
  return Math.min(S.route.total, S.along + (S.speed || 0) * age);
}

function tick() {
  const tNow = now();
  $('#clock').textContent = fmtClock(tNow);
  const hud = $('#hud');
  const set = (delta, advice, level) => { $('#delta').textContent = delta; $('#advice').textContent = advice; hud.className = `hud ${level}`; };
  renderBadges();

  if (!routeValid() || !S.sched) { set('—', S.plan.points.length ? 'Build your route in Plan' : 'Open Plan to load your route', 'idle'); clearDash(); return; }
  const st = S.plan.startTime;
  const elapsed = st ? (tNow - st) / 1000 : null;
  $('#elapsed').textContent = elapsed == null ? 'No start time' : elapsed < 0 ? `Start in ${fmtDur(-elapsed)}` : `Rally time ${fmtDur(elapsed)}`;

  if (!S.running) { set('—', 'Ready. Press Start', 'idle'); clearDash(); return; }
  if (S.along == null) { set('—', S.settings.sim ? 'Starting…' : 'Waiting for GPS…', 'idle'); $('#sKm').textContent = '—'; return; }

  // g = route-map metres (geometry, turns, map); along = roadbook metres (schedule, zones, km readouts)
  const g = curAlong(tNow);
  const along = rbOf(g);
  $('#sKm').textContent = fmtKm(along);
  const next = nextPointIndex(S.sched, along);
  const seg = next === -1 ? S.plan.points.length - 2 : Math.max(0, next - 1);
  const target = S.sched.segSpeed[seg];

  $('#sSpeed').textContent = S.speed == null ? '0' : Math.round(S.speed * 3.6);
  $('#sTarget').textContent = target ? (Math.abs(target - Math.round(target)) < 0.05 ? Math.round(target) : target.toFixed(1)) : '—';
  const speedKmh = (S.speed || 0) * 3.6;

  // speed controls
  const zone = zoneAt(S.plan.zones, along), nz = zone ? null : nextZone(S.plan.zones, along);
  S.zoneBadge = zone ? ['bad', `SPEED CONTROL max ${zone.maxKmh}`] : nz && nz.dist < 600 ? ['warn', `Speed control in ${fmtDist(nz.dist)} · max ${nz.zone.maxKmh}`] : null;
  if (nz && nz.dist < 400 && !S.said.zone.has(nz.from)) { S.said.zone.add(nz.from); say(S.settings.lang === 'es' ? `Control de velocidad en ${Math.round(nz.dist / 10) * 10} metros, máximo ${nz.zone.maxKmh}` : `Speed control in ${Math.round(nz.dist / 10) * 10} meters, max ${nz.zone.maxKmh}`); }
  const over = zone && speedKmh > zone.maxKmh + 0.5;
  if (over && tNow - S.said.limit > 5000) { S.said.limit = tNow; say(S.settings.lang === 'es' ? `Exceso de velocidad. Máximo ${zone.maxKmh}` : `Over the limit. Max ${zone.maxKmh}`); }

  // roadbook note of the next point
  const nn = nextPointIndex(S.sched, along);
  const note = nn !== -1 ? S.plan.points[nn].note : '';
  $('#sNote').textContent = note ? `${fmtDist(S.sched.pointAlong[nn] - along)}: ${note}` : '';

  // next timed point
  const nt = S.plan.points.findIndex((p, i) => TIMED(p.kind) && S.sched.pointAlong[i] > along + 0.5);
  if (nt !== -1) {
    const dist = S.sched.pointAlong[nt] - along;
    $('#sNextName').textContent = S.plan.points[nt].name;
    $('#sNextInfo').textContent = `${fmtDist(dist)} · ideal ${st ? fmtClock(st + S.sched.arrive[nt] * 1000) : '+' + fmtDur(S.sched.arrive[nt])}${elapsed != null && elapsed >= 0 ? ` (in ${fmtDur(S.sched.arrive[nt] - elapsed)})` : ''}`;
    if (dist < 300 && !S.said.cp.has(nt)) { S.said.cp.add(nt); say(S.settings.lang === 'es' ? `${S.plan.points[nt].name} en ${Math.round(dist / 10) * 10} metros` : `${S.plan.points[nt].name} in ${Math.round(dist / 10) * 10} meters`); }
  } else { $('#sNextName').textContent = 'Finished'; $('#sNextInfo').textContent = ''; }

  renderTurn(g);

  if (elapsed == null) { set('—', 'Set your start time in Plan', 'idle'); $('#sReq').textContent = '—'; return; }
  if (elapsed < 0) { set(`−${fmtDur(-elapsed)}`, 'Countdown to start', 'idle'); $('#sReq').textContent = target ?? '—'; return; }

  if (next === -1 || g >= S.route.total - 5) {
    const fin = S.log.filter(r => r.run === S.run);
    set(fin.length ? fmtDelta(fin[fin.length - 1].delta) : '—', 'FINISH', 'idle');
    $('#sReq').textContent = '—';
    return;
  }

  const delta = deltaFor(elapsed, idealRangeAt(S.sched, along));
  const adv = adviceFor(delta, +S.plan.tolerance || 0);
  if (over) set(fmtDelta(delta), `OVER LIMIT ${zone.maxKmh}`, 'limit');
  else set(fmtDelta(delta), zone && adv.level === 'late' ? `SPEED UP · max ${zone.maxKmh}` : adv.text, adv.level);
  const ideal = idealDistAt(S.sched, elapsed);
  const gap = along - ideal;
  $('#gap').textContent = `${gap >= 0 ? 'Ahead' : 'Behind'} ${fmtDist(Math.abs(gap))}`;
  ghost.setLatLng(pointAt(S.route, geoOf(ideal)).point);

  // Required speed comes out in roadbook km/h; the speedometer reads real (map) km/h, so convert.
  const reqRb = requiredSpeedKmh(S.sched, next, along, elapsed);
  const req = reqRb == null || reqRb === Infinity ? reqRb : reqRb / factorAt(S.odo, g);
  const cap = zone ? zone.maxKmh : Infinity;
  $('#sReq').textContent = req == null ? '—' : req === Infinity || req > cap ? (cap < Infinity ? cap : 'MAX') : Math.round(req);

  if (adv.level !== 'ok' && !over && tNow - S.said.pace > 15000) {
    S.said.pace = tNow;
    const r = req && req !== Infinity ? Math.round(req) : null;
    say(`${spokenDelta(delta)}.${r ? (S.settings.lang === 'es' ? ` Ve a ${r}.` : ` Drive at ${r}.`) : ''}`);
  }
}

function renderTurn(along) {
  const steps = S.route.steps || [];
  const k = steps.findIndex(s => s.d > along + 3);
  const el = $('#turn');
  if (k === -1) { el.hidden = true; return; }
  const s = steps[k], dist = s.d - along;
  if (dist > 3000) { el.hidden = true; return; }
  el.hidden = false;
  $('#turnIcon').textContent = instructionIcon(s);
  $('#turnDist').textContent = fmtDist(dist);
  $('#turnText').textContent = instructionText(s, S.settings.lang);
  if (dist < 200 && !S.said.turn.has(k)) {
    S.said.turn.add(k);
    say(`${S.settings.lang === 'es' ? 'En' : 'In'} ${Math.round(dist / 10) * 10} ${S.settings.lang === 'es' ? 'metros' : 'meters'}, ${instructionText(s, S.settings.lang)}`);
  }
}

function clearDash() {
  ['#sSpeed', '#sReq', '#sKm'].forEach(s => { $(s).textContent = '—'; });
  $('#gap').textContent = '';
  const nt = S.plan.points.findIndex(p => TIMED(p.kind));
  $('#sNextName').textContent = nt === -1 ? '—' : S.plan.points[nt].name;
  $('#sNote').textContent = '';
  if (S.sched) $('#sTarget').textContent = Math.round(S.sched.segSpeed[0]);
  $('#sNextInfo').textContent = S.sched && nt !== -1 ? `${fmtDist(S.sched.pointAlong[nt])} from start` : '';
}

function renderBadges() {
  const b = [];
  if (S.running && S.settings.sim) b.push(['warn', 'PRACTICE']);
  if (S.running && S.fix && !S.settings.sim) {
    const a = Math.round(S.fix.acc || 0);
    b.push([a > 30 ? 'warn' : '', `GPS ±${a} m`]);
    if (now() - S.fix.t > 5000) b.push(['bad', 'GPS LOST']);
  }
  if (S.running && S.zoneBadge) b.push(S.zoneBadge);
  if (S.running && S.off > 60) b.push(['bad', `OFF ROUTE ${fmtDist(S.off)}`]);
  if (routeValid() && S.route.source !== 'osrm') b.push(['warn', 'STRAIGHT-LINE ROUTE']);
  const html = b.map(([c, t]) => `<span class="badge ${c}">${esc(t)}</span>`).join('');
  if ($('#badges').innerHTML !== html) $('#badges').innerHTML = html;
}

// ---------- times log
function renderLog() {
  const rows = S.log.slice().reverse();
  const tol = +S.plan.tolerance || 0;
  $('#logBody').innerHTML = rows.length ? rows.map(r => {
    const c = Math.abs(r.delta) <= tol ? 'ok' : r.delta > 0 ? 'late' : 'early';
    return `<tr><td>${esc(r.name)}<br><small class="sub">Run ${esc(r.run)}</small></td><td>${fmtClock(r.ideal)}</td><td>${fmtClock(r.actual)}.${Math.floor(r.actual % 1000 / 100)}</td><td class="${c}">${fmtDelta(r.delta)}</td></tr>`;
  }).join('') : '<tr><td colspan="4" class="sub">No checkpoint passed yet. Times appear here as you cross checkpoints.</td></tr>';
  const cur = S.log.filter(r => r.run === S.run);
  $('#logSummary').textContent = cur.length ? `Run ${S.run}: ${cur.length} checkpoint${cur.length > 1 ? 's' : ''}, total error ${cur.reduce((s, r) => s + Math.abs(r.delta), 0).toFixed(1)} s` : '';
}

function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ---------- import / export
function parseImport(text) {
  text = text.trim();
  if (!text) throw new Error('Nothing to import');
  if (text.startsWith('{') || text.startsWith('[')) {
    const d = JSON.parse(text);
    const plan = d.plan || (Array.isArray(d) ? { points: d } : d);
    if (!Array.isArray(plan.points)) throw new Error('JSON has no points');
    return plan;
  }
  const points = [];
  for (const line of text.split(/\r?\n/)) {
    const c = line.split(/[;,\t]/).map(s => s.trim());
    if (c.length < 3 || isNaN(parseFloat(c[1])) || isNaN(parseFloat(c[2]))) continue; // skips header lines
    points.push({ name: c[0] || `Point ${points.length + 1}`, lat: +c[1], lng: +c[2], speedKmh: +c[3] || 40, kind: KINDS[c[4]?.toLowerCase()] ? c[4].toLowerCase() : 'cp', holdSec: +c[5] || 0, arriveAt: c[6] || '', leaveAt: c[7] || '', note: c[8] || '', km: parseKm(c[9]) ?? '' });
  }
  if (points.length < 2) throw new Error('Need at least 2 valid lines');
  return { points };
}

function applyImport(plan) {
  const hms = v => { const m = String(v || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/); return m ? `${m[1].padStart(2, '0')}:${m[2]}:${m[3] || '00'}` : ''; };
  S.plan.points = plan.points.map(p => { const km = parseKm(p.km); return { name: String(p.name ?? ''), lat: +p.lat, lng: +p.lng, speedKmh: +p.speedKmh || 40, holdSec: +p.holdSec || 0, arriveAt: hms(p.arriveAt), leaveAt: hms(p.leaveAt), note: String(p.note ?? ''), kind: KINDS[p.kind] ? p.kind : 'cp', km: km ?? '', byKm: km != null && !!p.byKm }; });
  S.plan.zones = Array.isArray(plan.zones) ? plan.zones.map(z => ({ name: String(z.name ?? ''), fromKm: +z.fromKm || 0, toKm: +z.toKm || 0, maxKmh: +z.maxKmh || 0 })) : [];
  S.plan.odoRefs = Array.isArray(plan.odoRefs) ? plan.odoRefs.filter(x => parseKm(x?.km) != null && Number.isFinite(+x.lat) && Number.isFinite(+x.lng))
    .map(x => ({ km: parseKm(x.km), g: +x.g || 0, lat: +x.lat, lng: +x.lng, t: +x.t || 0, label: String(x.label ?? 'Sync km') })) : [];
  if (plan.name) S.plan.name = plan.name;
  if (plan.tolerance != null) S.plan.tolerance = +plan.tolerance;
  if (plan.startTime) S.plan.startTime = +plan.startTime;
  S.route = null;
  changed();
  drawRoute(true);
  buildRoute(true);
}

const SAMPLE = {
  name: 'Bogotá practice loop (sample)', tolerance: 1,
  points: [
    { name: 'Start Usaquén', lat: 4.6946, lng: -74.0306, speedKmh: 30, kind: 'start' },
    { name: 'CP1 Calle 100', lat: 4.6870, lng: -74.0452, speedKmh: 35, kind: 'cp', holdSec: 60 },
    { name: 'Via Calle 72', lat: 4.6573, lng: -74.0560, speedKmh: 35, kind: 'via' },
    { name: 'CP2 Parque 93', lat: 4.6767, lng: -74.0482, speedKmh: 25, kind: 'cp' },
    { name: 'Finish Unicentro', lat: 4.7019, lng: -74.0417, kind: 'finish' },
  ],
  zones: [{ name: 'School zone', fromKm: 0.8, toKm: 1.4, maxKmh: 25 }],
};

// ---------- sheets
function openSheet(name) {
  closeSheets(false);
  S.openSheet = name;
  $(`#${name}Sheet`).hidden = false;
  if (name === 'plan') renderPlan();
  if (name === 'log') renderLog();
  drawPoints();
}
function closeSheets(redraw = true) {
  document.querySelectorAll('.sheet').forEach(s => { s.hidden = true; });
  S.openSheet = null; S.addMode = false; $('#bAddTap').classList.remove('on');
  if (S.pick) { S.pick = null; renderPick(); }
  hideSug();
  if (redraw) drawPoints();
}

// ---------- place search: type → suggestions → pick → add as start / via / checkpoint / finish
// Suggestions: pasted coordinates or Google Maps links, your recent picks, and Photon (OpenStreetMap)
// places biased to the map area. The last row, "Search more", runs one Nominatim search: it is also the
// fallback when Photon is down. Only the typed text and the map centre (~1 km) go to the search servers.
const pickMarker = L.marker([0, 0], { icon: L.divIcon({ className: '', iconSize: [32, 32], html: '<div class="mk pickpin" style="width:32px;height:32px">+</div>' }), interactive: false, zIndexOffset: 900 });
let sugItems = [], sugActive = -1, sugTimer = null, sugAbort = null;
let photonDownUntil = 0, lastSubmit = 0;
const moreRow = (q, down) => ({ submit: true, q, title: `Search more for “${q}”`, sub: down ? 'Live suggestions are not answering. Tap or press Enter to search.' : 'Press Enter or tap', icon: '↵' });

const searchNear = () => { const c = map.getCenter(); return [c.lat, c.lng]; };
const placeKey = pl => `${pl.title}|${pl.sub}`.toLowerCase();
// distance shown next to each suggestion: from your GPS position if known, else from the map centre (computed here, never sent)
const distLabel = pl => fmtDist(haversine(S.fix ? [S.fix.lat, S.fix.lng] : searchNear(), [pl.lat, pl.lng]));

function hideSug() {
  clearTimeout(sugTimer); sugAbort?.abort();
  sugItems = []; sugActive = -1;
  const ul = $('#pSug'); ul.hidden = true; ul.innerHTML = '';
  $('#pSearch').setAttribute('aria-expanded', 'false'); $('#pSearch').removeAttribute('aria-activedescendant');
}

function renderSug(items, msg = '') {
  sugItems = items; sugActive = items.length ? 0 : -1;
  if (!items.length && !msg) { hideSug(); return; }
  const ul = $('#pSug');
  const li = (pl, k) => `<li role="option" id="sug${k}" data-k="${k}" aria-selected="false">
      <span class="ic" aria-hidden="true">${pl.icon}</span>
      <span class="tx"><span class="t">${esc(pl.title)}</span>${pl.sub ? `<span class="s">${esc(pl.sub)}</span>` : ''}</span>
      <span class="d">${pl.submit ? '' : esc(distLabel(pl))}</span></li>`;
  // places first, then the status message, then the "Search more" row
  ul.innerHTML = items.map((pl, k) => pl.submit ? '' : li(pl, k)).join('')
    + (msg ? `<li class="msg" role="presentation">${esc(msg)}</li>` : '')
    + items.map((pl, k) => pl.submit ? li(pl, k) : '').join('');
  ul.hidden = false;
  $('#pSearch').setAttribute('aria-expanded', 'true');
  markSug();
}

function markSug() {
  $('#pSug').querySelectorAll('li[data-k]').forEach(li => {
    const on = +li.dataset.k === sugActive;
    li.classList.toggle('on', on); li.setAttribute('aria-selected', String(on));
    if (on) li.scrollIntoView({ block: 'nearest' });
  });
  if (sugActive >= 0) $('#pSearch').setAttribute('aria-activedescendant', `sug${sugActive}`); else $('#pSearch').removeAttribute('aria-activedescendant');
}

function recentMatches(q) {
  const r = S.settings.recentPlaces || [];
  const n = q.toLowerCase();
  return (n ? r.filter(pl => `${pl.title} ${pl.sub}`.toLowerCase().includes(n)).slice(0, 3) : r.slice(0, 5)).map(pl => ({ ...pl, icon: '↺' }));
}

function onSearchInput() {
  const q = $('#pSearch').value.trim();
  clearTimeout(sugTimer); sugAbort?.abort();
  const c = parseCoords(q);
  if (c) { renderSug([{ ...c, title: `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}`, sub: 'Coordinates', icon: '⌖' }]); return; }
  const rec = recentMatches(q);
  if (q.length < 3) { renderSug(rec, q && !rec.length ? 'Keep typing…' : ''); return; }
  if (navigator.onLine === false) { renderSug(rec, 'Offline: paste coordinates or tap the map instead'); return; }
  const down = Date.now() < photonDownUntil;
  if (down) { renderSug([...rec, moreRow(q, true)]); return; }
  renderSug([...rec, moreRow(q)], 'Searching…');
  sugTimer = setTimeout(async () => {
    const ctl = sugAbort = new AbortController();
    try {
      const found = await searchPlaces(q, searchNear(), { signal: ctl.signal, zoom: map.getZoom() });
      if (ctl.signal.aborted) return;
      const seen = new Set(rec.map(placeKey));
      const all = [...rec, ...found.filter(pl => !seen.has(placeKey(pl))).map(pl => ({ ...pl, icon: '•' }))];
      renderSug([...all, moreRow(q)], all.length ? '' : 'No suggestions yet.');
    } catch {
      if (ctl.signal.aborted) return;
      photonDownUntil = Date.now() + 120000; // skip live suggestions for 2 minutes, use "Search more"
      renderSug([...rec, moreRow(q, true)]);
    }
  }, 250);
}

/** Explicit search on Nominatim (Enter / "Search more"). Their policy: no autocomplete, max 1 request/s. */
async function submitSearch(q) {
  clearTimeout(sugTimer); sugAbort?.abort();
  const ctl = sugAbort = new AbortController();
  renderSug([], 'Searching…');
  try {
    const found = await nominatim(q, ctl.signal);
    if (ctl.signal.aborted) return;
    renderSug(found.map(pl => ({ ...pl, icon: '•' })), found.length ? '' : `No places found for “${q}”. Try another name, or paste coordinates.`);
  } catch (e) {
    if (ctl.signal.aborted) return;
    renderSug([], `Search failed (${e.message}). Paste coordinates or a Google Maps link, or tap the map.`);
  }
}

/** One Nominatim search, at most one per 1.1 s across the whole app (their usage policy). */
async function nominatim(q, signal) {
  const wait = 1100 - (Date.now() - lastSubmit);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  lastSubmit = Date.now();
  return searchPlacesOnce(q, searchNear(), { signal, lang: S.settings.lang === 'en' ? 'en' : 'es' });
}

function pickPlace(pl) {
  if (!pl) return;
  if (pl.submit) { submitSearch(pl.q); return; }
  hideSug();
  $('#pSearch').value = pl.title;
  $('#pSearch').blur();
  S.pick = { lat: +(+pl.lat).toFixed(6), lng: +(+pl.lng).toFixed(6), title: String(pl.title).slice(0, 80), sub: String(pl.sub || ''), type: pl.type || '' };
  pickMarker.setLatLng([S.pick.lat, S.pick.lng]).addTo(map);
  map.setView([S.pick.lat, S.pick.lng], Math.max(map.getZoom(), 15));
  renderPick();
}

function renderPick() {
  const el = $('#pPick'), pl = S.pick;
  if (!pl) { el.hidden = true; el.innerHTML = ''; map.removeLayer(pickMarker); return; }
  const n = S.plan.points.length;
  const acts = n === 0 ? [['start', 'Set as start']]
    : n === 1 ? [['finish', 'Set as finish'], ['start', 'Replace start']]
    : [['via', 'Add as via'], ['cp', 'Add checkpoint'], ['finish', 'Replace finish'], ['start', 'Replace start']];
  el.innerHTML = `<div class="pick-head"><div><b>${esc(pl.title)}</b><small>${esc(pl.sub || `${pl.lat}, ${pl.lng}`)} · ${esc(distLabel(pl))} away</small></div>
      <button class="ghost" data-pick="cancel" aria-label="Cancel">✕</button></div>
    ${n ? '<label class="f">Roadbook km here (optional, calibrates distances)<input id="pPickKm" type="text" inputmode="decimal" autocomplete="off" placeholder="e.g. 12.45"></label>' : ''}
    <div class="acts">${acts.map(([k, t]) => `<button data-pick="${k}">${t}</button>`).join('')}</div>`;
  el.hidden = false;
}

/** Where a picked via / checkpoint goes in the list: by its roadbook km, else by where it sits on the route, else before the finish. */
function insertIndexFor(pl, km) {
  const last = S.plan.points.length - 1;
  if (!routeValid()) return last;
  let g = null;
  if (km != null) g = geoOf(km * 1000);
  else { const sn = snapToRoute(S.route, [pl.lat, pl.lng], null, { maxOff: 200 }); if (sn && sn.off < 200) g = sn.along; }
  if (g == null) return last;
  const at = S.route.pointAlong.findIndex(x => x > g);
  return at < 1 ? last : at;
}

function placePicked(kind) {
  const pl = S.pick; if (!pl) return;
  const pts = S.plan.points;
  const km = kind === 'start' ? null : parseKm($('#pPickKm')?.value);
  const base = { name: pl.title, lat: pl.lat, lng: pl.lng, km: km ?? '', byKm: false };
  let what;
  if (kind === 'start' && pts.length) { Object.assign(pts[0], base); what = 'start'; }
  else if (kind === 'finish' && pts.length >= 2) { Object.assign(pts[pts.length - 1], base); what = 'finish'; }
  else {
    const at = pts.length >= 2 ? insertIndexFor(pl, km) : pts.length;
    pts.splice(at, 0, { ...base, speedKmh: pts[at - 1]?.speedKmh ?? 40, holdSec: 0, arriveAt: '', leaveAt: '', note: '', kind: pts.length ? kind : 'start' });
    what = pts.length === 1 ? 'start' : KINDS[kind].toLowerCase();
  }
  S.settings.recentPlaces = [{ lat: pl.lat, lng: pl.lng, title: pl.title, sub: pl.sub, type: pl.type }, ...(S.settings.recentPlaces || []).filter(r => placeKey(r) !== placeKey(pl))].slice(0, 8);
  S.pick = null; $('#pSearch').value = ''; renderPick();
  changed();
  toast(`${pl.title}: ${what}`);
  if (pts.length >= 2) buildRoute(true); // like a maps app: the route follows the points you pick
}

$('#pSearch').addEventListener('input', onSearchInput);
$('#pSearch').addEventListener('focus', onSearchInput);
$('#pSearch').addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== $('#pSearch')) hideSug(); }, 150));
$('#pSearch').addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!sugItems.length) return;
    e.preventDefault();
    sugActive = (sugActive + (e.key === 'ArrowDown' ? 1 : -1) + sugItems.length) % sugItems.length;
    markSug();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    pickPlace(sugItems[sugActive]);
  } else if (e.key === 'Escape') hideSug();
});
$('#pSug').addEventListener('mousedown', e => e.preventDefault()); // keep focus in the box while tapping a suggestion
$('#pSug').addEventListener('click', e => { const li = e.target.closest('li[data-k]'); if (li) pickPlace(sugItems[+li.dataset.k]); });
$('#pPick').addEventListener('click', e => {
  const k = e.target.closest('[data-pick]')?.dataset.pick; if (!k) return;
  if (k === 'cancel') { S.pick = null; $('#pSearch').value = ''; renderPick(); return; }
  placePicked(k);
});

// ---------- events
$('#bPlan').onclick = () => openSheet('plan');
$('#bLog').onclick = () => openSheet('log');
$('#bMore').onclick = () => openSheet('more');
$('#bGo').onclick = toggleDrive;
document.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => closeSheets(); });

$('#pName').onchange = e => { S.plan.name = e.target.value; save(); };
$('#pTol').onchange = e => { S.plan.tolerance = Math.max(0, +e.target.value || 0); save(); };
function setStartClock(v) {
  if (!v) { S.plan.startTime = null; return; }
  const [h, m, s] = v.split(':').map(Number);
  const d = new Date(); d.setHours(h, m, s || 0, 0);
  S.plan.startTime = d.getTime();
}
$('#pStart').onchange = e => { setStartClock(e.target.value); changed({ redraw: false }); };
$('#bStartNow').onclick = () => { S.plan.startTime = Math.floor(now() / 1000) * 1000; changed({ redraw: false }); toast(`Start time ${fmtClock(S.plan.startTime)}`); };

$('#bAddTap').onclick = e => { S.addMode = !S.addMode; e.target.classList.toggle('on', S.addMode); if (S.addMode) toast('Tap the map to drop points'); };
$('#bAddHere').onclick = () => navigator.geolocation?.getCurrentPosition(
  pos => { addPoint(pos.coords.latitude, pos.coords.longitude); map.setView([pos.coords.latitude, pos.coords.longitude], 16); },
  () => toast('Could not read your location'), { enableHighAccuracy: true, timeout: 10000 });
map.on('click', e => { if (S.addMode && S.openSheet === 'plan') addPoint(e.latlng.lat, e.latlng.lng); });
map.on('dragstart', () => { if (S.running) { S.follow = false; $('#bCenter').hidden = false; } });
$('#bCenter').onclick = () => { S.follow = true; $('#bCenter').hidden = true; if (S.fix) map.setView([S.fix.lat, S.fix.lng], 16); };

$('#pList').addEventListener('change', e => {
  const li = e.target.closest('li'); const f = e.target.dataset.f;
  if (!li || !f) return;
  const i = +li.dataset.i, p = S.plan.points[i];
  if (f === 'km') {
    const km = parseKm(e.target.value);
    if (km == null && String(e.target.value).trim() !== '') { toast('Roadbook km must be a number, e.g. 12.45'); renderPlan(); return; }
    p.km = km ?? '';
    if (p.byKm) { if (km == null) p.byKm = false; else moveByKm(i); }
    changed();
    return;
  }
  p[f] = f === 'speedKmh' || f === 'holdSec' ? Math.max(0, parseFloat(String(e.target.value).replace(',', '.')) || 0) : e.target.value;
  changed({ redraw: f === 'kind' || f === 'name' });
});
$('#pList').addEventListener('click', e => {
  const a = e.target.dataset.a; if (!a) return;
  const i = +e.target.closest('li').dataset.i, pts = S.plan.points;
  if (a === 'del') pts.splice(i, 1);
  if (a === 'up' && i > 0) [pts[i - 1], pts[i]] = [pts[i], pts[i - 1]];
  if (a === 'down' && i < pts.length - 1) [pts[i + 1], pts[i]] = [pts[i], pts[i + 1]];
  changed();
});
$('#bRoute').onclick = () => buildRoute(true);
$('#bAddKm').onclick = () => { const km = parseFloat(String($('#pKm').value).replace(',', '.')); if (Number.isNaN(km)) { toast('Type the roadbook km first'); return; } insertAtKm(km, $('#pKmKind').value); $('#pKm').value = ''; };
$('#bSync').onclick = () => {
  const t = Date.now(), off = Math.round(t / 60000) * 60000 - t;
  S.settings.clockOffset = off; save(); renderPlan();
  toast(`Clock synced: official = phone ${off >= 0 ? '+' : '−'}${Math.abs(off / 1000).toFixed(1)} s`, 3500);
};
$('#pOffset').onchange = e => { S.settings.clockOffset = Math.round((parseFloat(e.target.value) || 0) * 1000); save(); };
$('#bAddZone').onclick = () => {
  const last = S.plan.zones[S.plan.zones.length - 1];
  const from = S.along != null ? +(rbOf(S.along) / 1000).toFixed(2) : last ? last.toKm : 0;
  S.plan.zones.push({ name: `Speed control ${S.plan.zones.length + 1}`, fromKm: from, toKm: +(from + 1).toFixed(2), maxKmh: 60 });
  save(); renderZones(); drawZones();
};
$('#zList').addEventListener('change', e => {
  const li = e.target.closest('li'); const f = e.target.dataset.f; if (!li || !f) return;
  const z = S.plan.zones[+li.dataset.z];
  z[f] = f === 'name' ? e.target.value : Math.max(0, parseFloat(String(e.target.value).replace(',', '.')) || 0);
  if (z.toKm < z.fromKm) [z.fromKm, z.toKm] = [z.toKm, z.fromKm];
  save(); renderZones(); drawZones();
});
$('#zList').addEventListener('click', e => { if (e.target.dataset.a !== 'zdel') return; S.plan.zones.splice(+e.target.closest('li').dataset.z, 1); save(); renderZones(); drawZones(); });
$('#bTrackCsv').onclick = () => download('track.csv', 'run,time,roadbook_km,delta_s,speed_kmh,lat,lng,gps_acc_m,map_km\n' + S.track.map(r => [r[0], new Date(r[1]).toISOString(), (r[2] / 1000).toFixed(3), r[3], r[4], r[5], r[6], r[7], r[8] == null ? '' : (r[8] / 1000).toFixed(3)].join(',')).join('\n'), 'text/csv');

// ---------- Sync km: tap the Roadbook km tile as you pass a roadbook landmark, then type its km
$('#bOdo').onclick = () => {
  const g = curAlong();
  if (g == null) { toast(S.running ? 'Waiting for GPS…' : 'Sync works while driving: press Start first'); return; }
  const [lat, lng] = pointAt(S.route, g).point;
  S.syncAt = { g, lat, lng, t: now() }; // position is taken NOW, at the tap, not when the km is typed
  const r = rbOf(g);
  $('#odoAt').textContent = `Marked at ${fmtClock(S.syncAt.t)}. The app had you at roadbook km ${fmtKm(r)}.`;
  $('#oKm').value = ''; $('#oKm').placeholder = fmtKm(r);
  const near = S.plan.points.map((p, i) => ({ p, i, km: kmOf(p) })).filter(x => x.i > 0 && x.km != null && Math.abs(x.km * 1000 - r) < 1500).slice(0, 4);
  $('#odoQuick').innerHTML = near.map(x => `<button class="ghost" data-km="${esc(x.km)}">${esc(x.p.name)} · km ${esc(x.km)}</button>`).join('');
  openSheet('odo');
  $('#oKm').focus();
};
$('#odoQuick').onclick = e => { const k = e.target.closest('[data-km]')?.dataset.km; if (k) $('#oKm').value = k; };
$('#oKm').onkeydown = e => { if (e.key === 'Enter') $('#bOdoSet').click(); };
$('#bOdoSet').onclick = () => {
  const a = S.syncAt;
  if (!a || !routeValid()) { closeSheets(); return; }
  const km = parseKm($('#oKm').value);
  if (!(km > 0)) { toast('Type the roadbook km of the landmark'); return; }
  // a new sync replaces one made at (almost) the same spot
  const keep = S.plan.odoRefs.filter(x => Math.abs(x.g - a.g) > 150);
  const ref = { km, g: +a.g.toFixed(1), lat: +a.lat.toFixed(6), lng: +a.lng.toFixed(6), t: a.t, label: `Sync ${fmtClock(a.t)}` };
  const bad = makeOdo(odoRefList([...keep, { ...ref, cand: true }])).rejected.find(x => x.cand);
  if (bad) { toast(`Not synced (km ${km}): ${bad.reason}`, 4500); return; }
  const shift = km * 1000 - rbOf(a.g);
  S.plan.odoRefs = [...keep, ref];
  S.syncAt = null;
  closeSheets(false);
  changed();
  toast(`Synced at km ${fmtKm(km * 1000)} (${shift >= 0 ? '+' : '−'}${fmtDist(Math.abs(shift))})`, 3000);
};
$('#odoList').addEventListener('click', e => {
  const b = e.target.closest('[data-a="odel"]'); if (!b) return;
  S.plan.odoRefs.splice(+b.dataset.j, 1);
  changed();
});

$('#bImport').onclick = () => { try { applyImport(parseImport($('#ioText').value)); toast('Imported'); } catch (e) { toast(e.message, 3500); } };
$('#bExport').onclick = () => { const t = JSON.stringify({ plan: S.plan }, null, 2); $('#ioText').value = t; download(`${(S.plan.name || 'rally').replace(/[^\w\- ]+/g, '')}.json`, t, 'application/json'); };
$('#bCopy').onclick = async () => { const t = JSON.stringify({ plan: S.plan }, null, 2); $('#ioText').value = t; try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Select the text and copy it'); } };
$('#bSample').onclick = () => { applyImport(SAMPLE); toast('Sample loaded'); };
$('#bClear').onclick = () => { if (S.running) stopDrive(); S.plan.points = []; S.plan.odoRefs = []; S.route = null; changed(); };

$('#bLogCsv').onclick = () => download('checkpoint-times.csv', 'run,point,ideal,actual,delta_s\n' + S.log.map(r => [r.run, `"${String(r.name).replace(/"/g, '""')}"`, new Date(r.ideal).toISOString(), new Date(r.actual).toISOString(), r.delta.toFixed(2)].join(',')).join('\n'), 'text/csv');
$('#bLogClear').onclick = () => { S.log = []; save(); renderLog(); };

// ---------- read a roadbook photo or PDF with Claude → review → plan
// Pages go to Claude (claude.js) with the crew's own API key, kept under its own localStorage key so it is
// never part of a plan export. Nothing in the plan changes until "Build the plan" on the review.
const KEY_CLAUDE = 'regularity-pace.claude-key';
const getKey = () => { try { return localStorage.getItem(KEY_CLAUDE) || ''; } catch { return ''; } };
function setKey(k) { try { if (k) localStorage.setItem(KEY_CLAUDE, k); else localStorage.removeItem(KEY_CLAUDE); } catch { /* storage blocked */ } renderKeyState(); }
const RB = { files: [], read: null, usage: null, on: new Set(), zon: new Set(), dirs: false, place: {}, startTime: '', totalKm: null, abort: null, timer: null };
const rbInclude = e => (e.kind === 'direction' ? RB.dirs : RB.on.has(e.id));
const currentEnd = w => { const pts = S.plan.points; return pts.length >= 2 ? (w === 'start' ? pts[0] : pts[pts.length - 1]) : null; };

function renderKeyState() {
  const k = getKey();
  $('#oKeyState').textContent = k ? `Key saved on this phone (ends …${k.slice(-4)}).` : 'No key saved.';
  $('#oKeyDel').hidden = !k;
  $('#rbKeyBox').hidden = !!k;
}
function rbShow(step) { for (const id of ['rbPick', 'rbBusy', 'rbReview']) $(`#${id}`).hidden = id !== step; }
function rbError(msg) { $('#rbErr').textContent = msg || ''; $('#rbErr').hidden = !msg; }

function renderRbFiles() {
  $('#rbThumbs').innerHTML = RB.files.map((f, i) => `<li>${f.url ? `<img src="${f.url}" alt="Page ${i + 1}">` : 'PDF'}<span class="n">${i + 1}</span><button data-x="${i}" aria-label="Remove page ${i + 1}">✕</button></li>`).join('');
  $('#rbRead').disabled = !RB.files.length;
}
function addRbFiles(list) {
  rbError('');
  for (const file of list) {
    if (RB.files.length >= MAX_FILES) { toast(`Up to ${MAX_FILES} files per read`); break; }
    const pdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!pdf && !file.type.startsWith('image/')) { toast(`${file.name} is not a photo or a PDF`); continue; }
    if (pdf && file.size > 20e6) { toast(`${file.name} is over 20 MB. Send its pages as photos instead.`, 4000); continue; }
    RB.files.push({ file, pdf, url: pdf ? '' : URL.createObjectURL(file) });
  }
  renderRbFiles();
}

const blobToBase64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
/** Photos are re-encoded as JPEG at the largest size Claude reads without shrinking them again (fitImage). */
async function pageFor({ file, pdf }) {
  if (pdf) return { media_type: 'application/pdf', data: await blobToBase64(file) };
  let img, url;
  try {
    if (self.createImageBitmap) img = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
    if (!img) { url = URL.createObjectURL(file); img = new Image(); img.src = url; await img.decode(); }
    const { w, h } = fitImage(img.naturalWidth || img.width, img.naturalHeight || img.height);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88));
    return { media_type: 'image/jpeg', data: await blobToBase64(blob) };
  } catch { throw new Error(`Could not open ${file.name || 'a photo'}. Try a JPEG or PNG.`); }
  finally { img?.close?.(); if (url) URL.revokeObjectURL(url); }
}

async function startRead() {
  rbError('');
  const typed = $('#rbKey').value.trim();
  if (typed) {
    if (!/^sk-ant-/.test(typed)) { rbError('That doesn’t look like a Claude API key (they start with sk-ant-).'); return; }
    setKey(typed); $('#rbKey').value = '';
  }
  const apiKey = getKey();
  if (!apiKey) { rbError('Add your Claude API key first.'); $('#rbKey').focus(); return; }
  if (!RB.files.length) { rbError('Add the roadbook photos or PDF first.'); return; }
  if (navigator.onLine === false) { rbError('Reading needs internet. Try again when you have signal.'); return; }
  const ctl = RB.abort = new AbortController();
  const t0 = Date.now();
  let status = 'Preparing the pages…';
  const show = () => { $('#rbStatus').textContent = `${status} ${Math.round((Date.now() - t0) / 1000)} s`; };
  rbShow('rbBusy'); show();
  clearInterval(RB.timer); RB.timer = setInterval(show, 1000);
  try {
    const pages = [];
    for (const f of RB.files) {
      pages.push(await pageFor(f));
      if (ctl.signal.aborted) throw Object.assign(new Error('Stopped'), { aborted: true });
    }
    const res = await readRoadbook({
      apiKey, pages, crewNotes: $('#rbNotes').value, signal: ctl.signal,
      onProgress: p => { status = p.phase === 'waiting' ? 'Sending to Claude…' : p.phase === 'thinking' ? 'Claude is reading the roadbook…' : `Writing the plan: ${p.entries} items…`; show(); },
    });
    const rb = RB.read = res.roadbook;
    RB.usage = res.usage;
    RB.on = new Set(rb.entries.filter(e => e.kind !== 'direction').map(e => e.id));
    RB.zon = new Set(rb.zones.map(z => z.id));
    RB.dirs = false;
    RB.startTime = rb.startTime || (S.plan.startTime ? fmtClock(S.plan.startTime) : '');
    RB.totalKm = rb.totalKm;
    const placeState = w => ({ q: [w === 'start' ? rb.startPlace : rb.finishPlace, rb.region].filter(Boolean).join(', '), results: [], busy: false, err: '', choice: currentEnd(w) ? 'keep' : 'none' });
    RB.place = { start: placeState('start'), finish: placeState('finish') };
    renderRbReview(); rbShow('rbReview');
    if (S.openSheet !== 'rb') toast('Roadbook read. Open Plan → Read roadbook to check it.', 4000);
    findPlace('start').then(() => findPlace('finish'));
  } catch (e) {
    rbShow('rbPick');
    if (!e.aborted) rbError(e.message);
  } finally { clearInterval(RB.timer); RB.abort = null; }
}

/** Search the start or finish name the roadbook gives (Nominatim, explicit search only). */
async function findPlace(w) {
  const st = RB.place[w];
  if (!st || st.busy) return;
  if (!st.q.trim()) { st.err = 'The roadbook gives no place name. Type one and press Search.'; renderRbPlace(w); return; }
  st.busy = true; st.err = ''; renderRbPlace(w);
  try {
    st.results = (await nominatim(st.q)).slice(0, 5);
    if (st.results.length) st.choice = '0';
    else st.err = 'Not found. Try a shorter name, a nearby landmark, or the town.';
  } catch (e) { st.err = `Search failed (${e.message}).`; }
  st.busy = false; renderRbPlace(w);
}
function renderRbPlace(w) {
  const el = $(`#rbPlace-${w}`); if (!el || !RB.place[w]) return;
  const st = RB.place[w], cur = currentEnd(w), label = w === 'start' ? 'Start' : 'Finish';
  const printed = w === 'start' ? RB.read.startPlace : RB.read.finishPlace;
  const opt = (v, text) => `<option value="${v}"${st.choice === v ? ' selected' : ''}>${text}</option>`;
  const opts = st.results.map((pl, i) => opt(String(i), `${esc(pl.title)}${pl.sub ? ` — ${esc(pl.sub)}` : ''} (${esc(distLabel(pl))} away)`));
  if (cur) opts.push(opt('keep', `Keep the current ${w}: ${esc(cur.name)}`));
  opts.push(opt('none', 'Not chosen yet'));
  el.innerHTML = `<b>${label}${printed ? `: “${esc(printed)}” in the roadbook` : ''}</b>
    <div class="row"><input data-q="${w}" value="${esc(st.q)}" aria-label="Search the ${w}" enterkeyhint="search" autocomplete="off"><button class="ghost" data-find="${w}"${st.busy ? ' disabled' : ''}>${st.busy ? 'Searching…' : 'Search'}</button></div>
    <select data-choice="${w}" aria-label="${label} place">${opts.join('')}</select>
    ${st.err ? `<p class="hint warn">${esc(st.err)}</p>` : ''}`;
}
function rbWarnings() {
  const { warnings } = roadbookPoints(RB.read, { include: rbInclude, totalKm: RB.totalKm });
  const all = [...RB.read.warnings, ...warnings];
  $('#rbWarn').innerHTML = all.map(w => `<li>${esc(w)}</li>`).join('');
  $('#rbWarn').hidden = !all.length;
}
function renderRbReview() {
  const rb = RB.read; if (!rb) return;
  const main = rb.entries.filter(e => e.kind !== 'direction'), dirs = rb.entries.filter(e => e.kind === 'direction');
  const n = (k, one, many) => { const c = main.filter(e => e.kind === k).length; return `${c} ${c === 1 ? one : many}`; };
  const pl = (c, one, many) => `${c} ${c === 1 ? one : many}`;
  const detail = e => [e.avgKmh ? `average ${e.avgKmh} km/h` : '', e.arrive ? `arrive ${e.arrive}` : '', e.leave ? `leave ${e.leave}` : '', e.holdS ? `stop ${e.holdS} s` : ''].filter(Boolean).join(' · ');
  const item = e => `<li><label><input type="checkbox" data-e="${e.id}"${RB.on.has(e.id) ? ' checked' : ''}><span class="km">km ${esc(e.km)}</span>
    <span class="tx"><span class="tag">${esc(entryLabel(e))}</span> ${esc(e.name)}${detail(e) ? `<small>${esc(detail(e))}</small>` : ''}${e.note ? `<small>${esc(e.note)}</small>` : ''}${e.unsure ? '<small class="chk">⚠ Hard to read: check it</small>' : ''}</span></label></li>`;
  const zone = z => `<li><label><input type="checkbox" data-z="${z.id}"${RB.zon.has(z.id) ? ' checked' : ''}><span class="km">km ${esc(z.fromKm)}</span><span class="tx">to km ${esc(z.toKm)} · max ${esc(z.maxKmh)} km/h<small>${esc(z.name)}</small></span></label></li>`;
  const u = RB.usage || {};
  $('#rbReview').innerHTML = `
    <div class="summary rbsum"><b>${esc(rb.title || 'Roadbook')}</b><br>${n('checkpoint', 'control', 'controls')} · ${n('speed_change', 'average change', 'average changes')} · ${n('neutralisation', 'stop', 'stops')} · ${pl(rb.zones.length, 'speed control', 'speed controls')}${dirs.length ? ` · ${pl(dirs.length, 'direction', 'directions')}` : ''}${rb.totalKm != null ? ` · finish at km ${esc(rb.totalKm)}` : ''}</div>
    <ul id="rbWarn" class="rbwarn" hidden></ul>
    <label class="f">Start time (hour zero)<input id="rbStart" type="time" step="1" value="${esc(RB.startTime)}"></label>
    ${rb.startTimeNote ? `<p class="hint">${esc(rb.startTimeNote)}</p>` : ''}
    <div id="rbPlace-start" class="rbplace"></div>
    <div id="rbPlace-finish" class="rbplace"></div>
    <label class="f">Roadbook km at the finish<input id="rbTotal" type="text" inputmode="decimal" value="${esc(RB.totalKm ?? '')}" placeholder="e.g. 48.30" autocomplete="off"></label>
    <h3>Points (${main.length})</h3>
    <p class="hint">Untick anything misread. You can correct values afterwards in the plan.</p>
    <ol class="rblist">${main.map(item).join('') || '<li class="hint">No controls or averages found.</li>'}</ol>
    ${dirs.length ? `<label class="tog"><input type="checkbox" id="rbDirs"${RB.dirs ? ' checked' : ''}> Add the ${dirs.length} directions as roadbook notes</label>` : ''}
    <h3>Speed controls (${rb.zones.length})</h3>
    <ol class="rblist">${rb.zones.map(zone).join('') || '<li class="hint">None found.</li>'}</ol>
    <p class="hint">Building the plan replaces the points and speed controls you have now. The route is drawn by road from the start to the finish, and every point is placed by its roadbook km.</p>
    <div class="row"><button id="rbBack" class="ghost">Read again</button><button id="rbApply" class="primary grow">Build the plan</button></div>
    <p class="hint">Read by ${esc(MODEL)} · ${esc(u.input_tokens ?? '?')} tokens in, ${esc(u.output_tokens ?? '?')} out.</p>`;
  renderRbPlace('start'); renderRbPlace('finish'); rbWarnings();
}

async function applyRb() {
  const rb = RB.read; if (!rb) return;
  const at = w => {
    const st = RB.place[w];
    if (st.choice === 'keep') { const p = currentEnd(w); return p && { lat: +p.lat, lng: +p.lng }; }
    const pl = st.choice === 'none' ? null : st.results[+st.choice];
    return pl && { lat: pl.lat, lng: pl.lng };
  };
  const a = at('start'), b = at('finish');
  if (!a || !b) { toast(`Choose the ${!a ? 'start' : 'finish'} place first. Search with another name if it wasn’t found.`, 4000); $(`#rbPlace-${!a ? 'start' : 'finish'}`).scrollIntoView({ block: 'center', behavior: 'smooth' }); return; }
  const { points } = roadbookPoints(rb, { include: rbInclude, totalKm: RB.totalKm });
  // start and finish are pinned to the map; the rest sit on the start until the route places them by km
  points.forEach((p, i) => { const c = i === points.length - 1 ? b : a; p.lat = +(+c.lat).toFixed(6); p.lng = +(+c.lng).toFixed(6); });
  if (S.running) stopDrive();
  S.plan.points = points;
  S.plan.zones = roadbookZones(rb, z => RB.zon.has(z.id));
  S.plan.odoRefs = [];
  if (rb.title) S.plan.name = rb.title;
  if (RB.startTime) setStartClock(RB.startTime);
  S.route = null;
  const btn = $('#rbApply'); btn.disabled = true; btn.textContent = 'Building the route…';
  changed();
  await buildRoute(true);
  for (const f of RB.files) if (f.url) URL.revokeObjectURL(f.url);
  Object.assign(RB, { files: [], read: null, usage: null });
  renderRbFiles(); rbShow('rbPick');
  openSheet('plan');
  // a finish km far from the road distance usually means the road route takes other roads than the roadbook
  const off = S.odo?.rejected.find(x => x.src === 'point' && x.i === S.plan.points.length - 1);
  if (off && routeValid()) toast(`The road route is ${fmtDist(S.route.total)} but the roadbook says km ${off.r / 1000} at the finish. The route probably takes other roads: add Via points where the roadbook goes, or check the finish place.`, 9000);
  else toast(`Plan built: ${points.length} points from the roadbook. Check each one before driving.`, 4500);
}

$('#bRoadbook').onclick = () => { openSheet('rb'); renderKeyState(); renderRbFiles(); if (!RB.abort) rbShow(RB.read ? 'rbReview' : 'rbPick'); };
$('#rbCam').onchange = e => { addRbFiles(e.target.files); e.target.value = ''; };
$('#rbFiles').onchange = e => { addRbFiles(e.target.files); e.target.value = ''; };
$('#rbThumbs').onclick = e => {
  const x = e.target.closest('[data-x]'); if (!x) return;
  const [f] = RB.files.splice(+x.dataset.x, 1);
  if (f?.url) URL.revokeObjectURL(f.url);
  renderRbFiles();
};
$('#rbRead').onclick = startRead;
$('#rbStop').onclick = () => RB.abort?.abort();
$('#rbReview').addEventListener('change', e => {
  const t = e.target;
  if (t.dataset.e != null) { if (t.checked) RB.on.add(+t.dataset.e); else RB.on.delete(+t.dataset.e); rbWarnings(); }
  else if (t.dataset.z != null) { if (t.checked) RB.zon.add(+t.dataset.z); else RB.zon.delete(+t.dataset.z); }
  else if (t.id === 'rbDirs') { RB.dirs = t.checked; }
  else if (t.dataset.choice) { RB.place[t.dataset.choice].choice = t.value; }
  else if (t.dataset.q) { RB.place[t.dataset.q].q = t.value; }
  else if (t.id === 'rbStart') { RB.startTime = t.value; }
  else if (t.id === 'rbTotal') {
    const km = parseKm(t.value);
    if (km == null && t.value.trim() !== '') { toast('Type the finish km as a number, e.g. 48.30'); t.value = RB.totalKm ?? ''; return; }
    RB.totalKm = km; rbWarnings();
  }
});
$('#rbReview').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.q) { e.preventDefault(); RB.place[e.target.dataset.q].q = e.target.value; findPlace(e.target.dataset.q); } });
$('#rbReview').addEventListener('click', e => {
  const f = e.target.closest('[data-find]');
  if (f) { const w = f.dataset.find; RB.place[w].q = $(`[data-q="${w}"]`).value; findPlace(w); return; }
  if (e.target.id === 'rbBack') { RB.read = null; rbShow('rbPick'); }
  if (e.target.id === 'rbApply') applyRb();
});
$('#oKeySave').onclick = () => {
  const k = $('#oKey').value.trim();
  if (!/^sk-ant-/.test(k)) { toast('Claude API keys start with sk-ant-'); return; }
  setKey(k); $('#oKey').value = ''; toast('Key saved on this phone');
};
$('#oKeyDel').onclick = () => { setKey(''); toast('Key removed from this phone'); };

const bindSetting = (id, key, prop = 'checked', after) => {
  const el = $(id); el[prop] = S.settings[key];
  el.oninput = () => { S.settings[key] = prop === 'checked' ? el.checked : el.type === 'range' ? +el.value : el.value; save(); after?.(); };
};
bindSetting('#oVoice', 'voice', 'checked', () => S.settings.voice && say(S.settings.lang === 'es' ? 'Copiloto activado' : 'Co-driver on'));
bindSetting('#oLang', 'lang', 'value');
bindSetting('#oMap', 'mapStyle', 'value', setTiles);
$('#bLayers').onclick = cycleMap;
bindSetting('#oSim', 'sim', 'checked', () => { if (S.running) { stopDrive(); toast('Press Start again'); } });
bindSetting('#oSimSpeed', 'simSpeed', 'value', () => { $('#oSimVal').textContent = S.settings.simSpeed; });
$('#oSimVal').textContent = S.settings.simSpeed;

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.running) keepAwake(true); });

// ---------- boot
load();
$('#oVoice').checked = S.settings.voice; $('#oLang').value = S.settings.lang; if (S.settings.night != null) { if (S.settings.night) S.settings.mapStyle = 'night'; delete S.settings.night; } // migrate old setting
$('#oSim').checked = S.settings.sim; $('#oSimSpeed').value = S.settings.simSpeed; $('#oSimVal').textContent = S.settings.simSpeed;
setTiles();
renderKeyState();
refreshSchedule();
drawPoints();
drawRoute(true);
renderPlan();
renderLog();
setInterval(tick, 250);
setInterval(() => { if (S.running) save(); }, 20000);
tick();
if (location.protocol === 'http:' && !/^(localhost|127\.)/.test(location.hostname)) toast('GPS needs HTTPS. Host this on GitHub Pages or Netlify.', 5000);

// Exposed for debugging in the browser console.
window.__pace = S;
