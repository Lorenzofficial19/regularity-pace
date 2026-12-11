// UI, map and GPS wiring. Maths lives in pace.js / geo.js.
import { haversine, snapToRoute, pointAt, sliceLine } from './geo.js';
import { buildSchedule, idealRangeAt, deltaFor, idealDistAt, nextPointIndex, requiredSpeedKmh, adviceFor, clockToElapsed, zoneAt, nextZone } from './pace.js';
import { fetchRoute, straightRoute, instructionText, instructionIcon } from './route.js';

const $ = s => document.querySelector(s);
const KEY = 'regularity-pace.v1';
const KINDS = { start: 'Start', cp: 'Checkpoint', change: 'Speed change', via: 'Via (route only)', finish: 'Finish' };
const SMALL = k => k === 'via' || k === 'change';
const TIMED = k => k === 'cp' || k === 'finish';

const S = {
  plan: { name: 'My rally', startTime: null, tolerance: 1, points: [], zones: [] },
  settings: { voice: false, lang: 'es', mapStyle: 'hybrid', sim: false, simSpeed: 40, clockOffset: 0 },
  route: null, sched: null, schedErr: '',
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
    m.on('dragend', () => { const ll = m.getLatLng(); p.lat = +ll.lat.toFixed(6); p.lng = +ll.lng.toFixed(6); changed(); });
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
    const seg = sliceLine(S.route, z.fromKm * 1000, z.toKm * 1000);
    if (seg.length > 1) zonesLayer.addLayer(L.polyline(seg, { color: '#ff2d55', weight: 9, opacity: 0.9, dashArray: '2 10', lineCap: 'round' }).bindTooltip(`${esc(z.name || 'Speed control')} · max ${esc(z.maxKmh)} km/h`));
  }
}

// ---------- plan & schedule
function refreshSchedule() {
  S.sched = null; S.schedErr = '';
  if (!routeValid()) return;
  const st = S.plan.startTime;
  const needsStart = S.plan.points.some(p => p.arriveAt || p.leaveAt);
  if (needsStart && !st) { S.schedErr = 'Set the start time (hour zero) to use arrival / leave times'; return; }
  const pts = S.plan.points.map(p => ({ ...p, arriveSec: clockToElapsed(p.arriveAt, st), departSec: clockToElapsed(p.leaveAt, st) }));
  try { S.sched = buildSchedule(pts, S.route.pointAlong); } catch (e) { S.schedErr = e.message; }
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
  pts.push({ name: name || (pts.length ? `Point ${pts.length + 1}` : 'Start'), lat: +(+lat).toFixed(6), lng: +(+lng).toFixed(6), speedKmh: prev ? prev.speedKmh : 40, holdSec: 0, arriveAt: '', leaveAt: '', note: '', kind: pts.length ? 'finish' : 'start' });
  changed();
  toast(`Added ${pts[pts.length - 1].name}`);
}

/** Insert a point on the existing route at a roadbook distance, without re-routing (works offline). */
function insertAtKm(km, kind) {
  if (!routeValid()) { toast('Build the route first'); return; }
  const d = km * 1000;
  if (!(d > 0 && d < S.route.total)) { toast(`Distance must be between 0 and ${fmtKm(S.route.total)} km`); return; }
  const pa = S.route.pointAlong;
  const at = pa.findIndex(x => x > d);
  const prev = S.plan.points[at - 1];
  const { point } = pointAt(S.route, d);
  const label = { cp: 'CP', change: 'Speed change', via: 'Via' }[kind] || 'Point';
  S.plan.points.splice(at, 0, { name: `${label} km ${km}`, lat: +point[0].toFixed(6), lng: +point[1].toFixed(6), speedKmh: prev?.speedKmh ?? 40, holdSec: 0, arriveAt: '', leaveAt: '', note: '', kind });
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
  try {
    S.route = await fetchRoute(pts);
  } catch (e) {
    S.route = straightRoute(pts);
    toast(`Road routing failed (${e.message}). Using straight lines — rebuild when online.`, 4000);
  }
  S.route.sig = sig();
  btn.disabled = false; btn.textContent = 'Build road route';
  refreshSchedule(); save(); drawRoute(fit); renderPlan();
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
    let info = routeValid() ? `km ${fmtKm(S.route.pointAlong[i])}` : 'Build the route to see distances';
    if (sc) {
      const when = plan.startTime ? fmtClock(plan.startTime + sc.arrive[i] * 1000) : `+${fmtDur(sc.arrive[i])}`;
      info = `km ${fmtKm(sc.pointAlong[i])} · ideal ${when}${i < last ? ` · then ${sc.segSpeed[i].toFixed(1)} km/h` : ''}`;
    }
    return `<li class="pt k-${p.kind}" data-i="${i}">
      <div class="pt-head"><span class="pin">${esc(pinLabel(i))}</span>
        <input data-f="name" value="${esc(p.name)}" aria-label="Name">
        <select data-f="kind" aria-label="Type">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}"${k === p.kind ? ' selected' : ''}>${v}</option>`).join('')}</select></div>
      <div class="pt-grid">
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
    else if (sc) html += `Route ${fmtDist(S.route.total)} · ideal time ${fmtDur(sc.total)}${plan.startTime ? ` · finish ${fmtClock(plan.startTime + sc.total * 1000)}` : ' · set a start time'}`;
    if (sc) sc.segSpeed.forEach((v, i) => { if (v > 110 || (v > 0 && v < 5)) html += `<div class="warn">Check "${esc(plan.points[i].name)}" → "${esc(plan.points[i + 1].name)}": that needs ${v.toFixed(1)} km/h. Is a time or km wrong?</div>`; });
  }
  $('#pSummary').innerHTML = html;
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
  if (prev && S.along != null) checkCrossings(S.along, prev.t, sn.along, f.t);

  S.fix = f; S.along = sn.along; S.hint = sn.seg; S.off = sn.off;
  if (S.sched && S.plan.startTime) {
    const el = (f.t - S.plan.startTime) / 1000;
    if (el >= 0) S.track.push([S.run, f.t, +sn.along.toFixed(1), +deltaFor(el, idealRangeAt(S.sched, sn.along)).toFixed(2), +((S.speed || 0) * 3.6).toFixed(1), +f.lat.toFixed(6), +f.lng.toFixed(6), Math.round(f.acc || 0)]);
  }
  const heading = Number.isFinite(f.heading) ? f.heading : pointAt(S.route, sn.along).heading;
  me.setLatLng(p).addTo(map);
  const arrow = me.getElement()?.querySelector('svg');
  if (arrow) arrow.style.transform = `rotate(${heading}deg)`;
  accCircle.setLatLng(p).setRadius(f.acc || 0).addTo(map);
  doneLine.setLatLngs([...S.route.coords.slice(0, sn.seg + 1), sn.point]);
  if (S.follow) map.setView(p, Math.max(map.getZoom(), 16), { animate: true });
}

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
  if (S.along == null) { set('—', S.settings.sim ? 'Starting…' : 'Waiting for GPS…', 'idle'); return; }

  const age = S.fix ? Math.min(3, Math.max(0, (tNow - S.fix.t) / 1000)) : 0;
  const along = Math.min(S.route.total, S.along + (S.speed || 0) * age);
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

  renderTurn(along);

  if (elapsed == null) { set('—', 'Set your start time in Plan', 'idle'); $('#sReq').textContent = '—'; return; }
  if (elapsed < 0) { set(`−${fmtDur(-elapsed)}`, 'Countdown to start', 'idle'); $('#sReq').textContent = target ?? '—'; return; }

  if (next === -1 || along >= S.route.total - 5) {
    const fin = S.log.filter(r => r.run === S.run);
    set(fin.length ? fmtDelta(fin[fin.length - 1].delta) : '—', 'FINISH', 'idle');
    $('#sReq').textContent = '—';
    return;
  }

  const delta = deltaFor(elapsed, idealRangeAt(S.sched, along));
  const adv = adviceFor(delta, +S.plan.tolerance || 0);
  if (over) set(fmtDelta(delta), `OVER LIMIT ${zone.maxKmh}`, 'limit');
  else set(fmtDelta(delta), zone && adv.level === 'late' ? `SPEED UP · max ${zone.maxKmh}` : adv.text, adv.level);
  const gap = along - idealDistAt(S.sched, elapsed);
  $('#gap').textContent = `${gap >= 0 ? 'Ahead' : 'Behind'} ${fmtDist(Math.abs(gap))}`;
  ghost.setLatLng(pointAt(S.route, idealDistAt(S.sched, elapsed)).point);

  const req = requiredSpeedKmh(S.sched, next, along, elapsed);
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
  ['#sSpeed', '#sReq'].forEach(s => { $(s).textContent = '—'; });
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
    points.push({ name: c[0] || `Point ${points.length + 1}`, lat: +c[1], lng: +c[2], speedKmh: +c[3] || 40, kind: KINDS[c[4]?.toLowerCase()] ? c[4].toLowerCase() : 'cp', holdSec: +c[5] || 0, arriveAt: c[6] || '', leaveAt: c[7] || '', note: c[8] || '' });
  }
  if (points.length < 2) throw new Error('Need at least 2 valid lines');
  return { points };
}

function applyImport(plan) {
  const hms = v => { const m = String(v || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/); return m ? `${m[1].padStart(2, '0')}:${m[2]}:${m[3] || '00'}` : ''; };
  S.plan.points = plan.points.map(p => ({ name: String(p.name ?? ''), lat: +p.lat, lng: +p.lng, speedKmh: +p.speedKmh || 40, holdSec: +p.holdSec || 0, arriveAt: hms(p.arriveAt), leaveAt: hms(p.leaveAt), note: String(p.note ?? ''), kind: KINDS[p.kind] ? p.kind : 'cp' }));
  S.plan.zones = Array.isArray(plan.zones) ? plan.zones.map(z => ({ name: String(z.name ?? ''), fromKm: +z.fromKm || 0, toKm: +z.toKm || 0, maxKmh: +z.maxKmh || 0 })) : [];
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
  if (redraw) drawPoints();
}

// ---------- events
$('#bPlan').onclick = () => openSheet('plan');
$('#bLog').onclick = () => openSheet('log');
$('#bMore').onclick = () => openSheet('more');
$('#bGo').onclick = toggleDrive;
document.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => closeSheets(); });

$('#pName').onchange = e => { S.plan.name = e.target.value; save(); };
$('#pTol').onchange = e => { S.plan.tolerance = Math.max(0, +e.target.value || 0); save(); };
$('#pStart').onchange = e => {
  const v = e.target.value;
  if (!v) { S.plan.startTime = null; } else {
    const [h, m, s] = v.split(':').map(Number);
    const d = new Date(); d.setHours(h, m, s || 0, 0);
    S.plan.startTime = d.getTime();
  }
  changed({ redraw: false });
};
$('#bStartNow').onclick = () => { S.plan.startTime = Math.floor(now() / 1000) * 1000; changed({ redraw: false }); toast(`Start time ${fmtClock(S.plan.startTime)}`); };

$('#bAddTap').onclick = e => { S.addMode = !S.addMode; e.target.classList.toggle('on', S.addMode); if (S.addMode) toast('Tap the map to drop points'); };
$('#bAddHere').onclick = () => navigator.geolocation?.getCurrentPosition(
  pos => { addPoint(pos.coords.latitude, pos.coords.longitude); map.setView([pos.coords.latitude, pos.coords.longitude], 16); },
  () => toast('Could not read your location'), { enableHighAccuracy: true, timeout: 10000 });
$('#bAddCoord').onclick = () => {
  const v = $('#pCoord').value;
  const m = v.match(/@?(-?\d{1,2}\.\d+)\s*[, ]\s*(-?\d{1,3}\.\d+)/);
  if (!m) { toast('Could not find coordinates in that text'); return; }
  addPoint(+m[1], +m[2]); $('#pCoord').value = '';
  map.setView([+m[1], +m[2]], Math.max(map.getZoom(), 14));
};
map.on('click', e => { if (S.addMode && S.openSheet === 'plan') addPoint(e.latlng.lat, e.latlng.lng); });
map.on('dragstart', () => { if (S.running) { S.follow = false; $('#bCenter').hidden = false; } });
$('#bCenter').onclick = () => { S.follow = true; $('#bCenter').hidden = true; if (S.fix) map.setView([S.fix.lat, S.fix.lng], 16); };

$('#pList').addEventListener('change', e => {
  const li = e.target.closest('li'); const f = e.target.dataset.f;
  if (!li || !f) return;
  const p = S.plan.points[+li.dataset.i];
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
  const from = S.along != null ? +(S.along / 1000).toFixed(2) : last ? last.toKm : 0;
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
$('#bTrackCsv').onclick = () => download('track.csv', 'run,time,km,delta_s,speed_kmh,lat,lng,gps_acc_m\n' + S.track.map(r => [r[0], new Date(r[1]).toISOString(), (r[2] / 1000).toFixed(3), r[3], r[4], r[5], r[6], r[7]].join(',')).join('\n'), 'text/csv');

$('#bImport').onclick = () => { try { applyImport(parseImport($('#ioText').value)); toast('Imported'); } catch (e) { toast(e.message, 3500); } };
$('#bExport').onclick = () => { const t = JSON.stringify({ plan: S.plan }, null, 2); $('#ioText').value = t; download(`${(S.plan.name || 'rally').replace(/[^\w\- ]+/g, '')}.json`, t, 'application/json'); };
$('#bCopy').onclick = async () => { const t = JSON.stringify({ plan: S.plan }, null, 2); $('#ioText').value = t; try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Select the text and copy it'); } };
$('#bSample').onclick = () => { applyImport(SAMPLE); toast('Sample loaded'); };
$('#bClear').onclick = () => { if (S.running) stopDrive(); S.plan.points = []; S.route = null; changed(); };

$('#bLogCsv').onclick = () => download('checkpoint-times.csv', 'run,point,ideal,actual,delta_s\n' + S.log.map(r => [r.run, `"${String(r.name).replace(/"/g, '""')}"`, new Date(r.ideal).toISOString(), new Date(r.actual).toISOString(), r.delta.toFixed(2)].join(',')).join('\n'), 'text/csv');
$('#bLogClear').onclick = () => { S.log = []; save(); renderLog(); };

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
