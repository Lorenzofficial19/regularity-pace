// Reading a roadbook (photos or PDF) with Claude: the request schema and prompt, and pure helpers that
// clean the answer and turn it into plan points. No DOM here, so it is covered by tests.

/** Image limits for Claude Opus 5.5 (high-resolution tier): 2576 px long edge and 4784 visual tokens, 1 token per 28×28 px. */
export const IMG_MAX_EDGE = 2576;
export const IMG_MAX_TOKENS = 4784;
export const MAX_FILES = 12;

/** Largest size that fits both limits, so Claude reads the image as sent instead of shrinking it again. */
export function fitImage(w, h, { maxEdge = IMG_MAX_EDGE, maxTokens = IMG_MAX_TOKENS } = {}) {
  if (!(w > 0 && h > 0)) return { w: 0, h: 0 };
  const tokens = (a, b) => Math.ceil(a / 28) * Math.ceil(b / 28);
  let s = Math.min(1, maxEdge / Math.max(w, h), Math.sqrt(maxTokens * 784 / (w * h)));
  let W = Math.max(1, Math.floor(w * s)), H = Math.max(1, Math.floor(h * s));
  while (tokens(W, H) > maxTokens) { s *= 0.98; W = Math.max(1, Math.floor(w * s)); H = Math.max(1, Math.floor(h * s)); }
  return { w: W, h: H };
}

const nullable = (type, description) => ({ anyOf: [{ type }, { type: 'null' }], description });
const str = description => ({ type: 'string', description });

/** JSON schema for structured outputs: every object closes with additionalProperties false, no numeric bounds. */
export const ROADBOOK_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'start_time', 'start_time_note', 'start_place', 'finish_place', 'region', 'total_km', 'entries', 'zones', 'warnings'],
  properties: {
    title: str('Event, stage or section name as printed; "" if none'),
    start_time: str('Hour zero of the timed section for this crew, "HH:MM:SS" 24 h; "" if it cannot be known'),
    start_time_note: str('One sentence on where start_time comes from, or why it is empty'),
    start_place: str('Start place or address as printed, good for a map search; "" if none'),
    finish_place: str('Finish place or address as printed; "" if none'),
    region: str('Town, department and country the route is in, e.g. "La Calera, Cundinamarca, Colombia"; "" if unknown'),
    total_km: nullable('number', 'Roadbook km of the finish of the timed section'),
    entries: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['km', 'kind', 'name', 'avg_kmh', 'arrive', 'leave', 'hold_s', 'note', 'unsure'],
        properties: {
          km: { type: 'number', description: 'Cumulative roadbook km from the start of the timed section' },
          kind: { type: 'string', enum: ['checkpoint', 'speed_change', 'neutralisation', 'direction'] },
          name: str('Short label as printed, e.g. "CH 2", "PC Peaje", "Cambio de promedio"; "" if none'),
          avg_kmh: nullable('number', 'Imposed average from this km onward, km/h'),
          arrive: str('Ideal arrival time "HH:MM:SS" if printed, else ""'),
          leave: str('Restart time "HH:MM:SS" if printed, else ""'),
          hold_s: nullable('number', 'Stop or neutralisation length in seconds'),
          note: str('Short instruction in the roadbook language, e.g. "Glorieta, 2a salida"; "" if none'),
          unsure: { type: 'boolean', description: 'true if any value of this entry was hard to read' },
        },
      },
    },
    zones: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'from_km', 'to_km', 'max_kmh'],
        properties: { name: { type: 'string' }, from_km: { type: 'number' }, to_km: { type: 'number' }, max_kmh: { type: 'number' } },
      },
    },
    warnings: { type: 'array', items: { type: 'string' }, description: 'Things the crew must check, one sentence each' },
  },
};

export const ROADBOOK_PROMPT = `You read regularity-rally roadbooks ("libro de ruta", "road book", "carnet de ruta") from photos or PDFs and turn them into data for an in-car co-driver app. In a regularity rally the crew must hold imposed average speeds between points and reach controls at exact ideal times, measured on the organisers' odometer. The crew will check your reading before using it, but a wrong number still costs them penalties, so accuracy matters more than completeness.

Distances: give every km as the cumulative ("total", "acumulado") km from the start of the timed regularity section, so the start is km 0. If only partial distances between boxes are printed, add them up. If the roadbook holds more than one timed section, use the one the crew names; otherwise the first, and say so in warnings.

What goes where:
- speed_change: each imposed average ("promedio", "media", "velocidad media impuesta") from a km onward. An average that applies from the start is an entry at km 0.
- checkpoint: controls the crew passes (CH, CP, PC, control horario, control de paso), with ideal arrival or leave times only when printed.
- neutralisation: stops, neutralizaciones and regroupings, with their length in seconds (hold_s) or restart time (leave).
- direction: the tulip instructions (turns, roundabouts, stops, landmarks), with the instruction in note.
- zones: speed-control zones (control de velocidad, velocidad máxima) with from and to km and the maximum.
- total_km: the km of the finish (llegada, fin de regularidad).
- start_time: hour zero for this crew. When the roadbook gives the first car's time and an interval and the crew tells you their car number, work it out and explain in start_time_note.
- start_place, finish_place, region: as printed, for a map search.

Copy numbers exactly as printed and never invent one: use null or "" when a value is not there. When a value is hard to read, give your best reading and set unsure to true. One entry per km and kind, sorted by km. Put anything the crew should double-check in warnings (cut-off or missing pages, partial distances that don't add up, a section that seems to be missing), one short sentence each, in the roadbook's language.`;

/** The user turn that follows the pages. */
export function roadbookUserText(nFiles, crewNotes) {
  const notes = String(crewNotes ?? '').trim();
  return `${nFiles === 1 ? 'This is the roadbook.' : `These are ${nFiles} roadbook pages, in order.`}${notes ? `\nNotes from the crew: ${notes}` : ''}`;
}

/** The answer's JSON text. After a refusal fallback, text before the last fallback block is a discarded partial. */
export function answerText(content = []) {
  let from = 0;
  content.forEach((b, i) => { if (b?.type === 'fallback') from = i + 1; });
  return content.slice(from).filter(b => b?.type === 'text').map(b => b.text).join('');
}

const KIND_LABEL = { checkpoint: 'CP', speed_change: 'Average', neutralisation: 'Stop', direction: 'Note' };
const num = (v, lo, hi) => { const n = typeof v === 'string' ? parseFloat(v.replace(',', '.')) : v; return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
const text = (v, max = 120) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** "8:30" / "08:30:5" / "8.30.00" → "08:30:00" / "08:30:05"; anything else → "". */
export function hms(v) {
  const m = String(v ?? '').trim().match(/^(\d{1,2})[:.h](\d{1,2})(?:[:.m](\d{1,2}))?s?$/i);
  if (!m) return '';
  const [h, mi, s] = [+m[1], +m[2], +(m[3] || 0)];
  if (h > 23 || mi > 59 || s > 59) return '';
  return [h, mi, s].map(x => String(x).padStart(2, '0')).join(':');
}

/** Validate and tidy Claude's answer. Bad numbers become null and are reported, entries are sorted and de-duplicated. */
export function cleanRoadbook(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('The answer was not a roadbook');
  const warnings = (Array.isArray(raw.warnings) ? raw.warnings : []).map(w => text(w, 300)).filter(Boolean);
  const totalKm = num(raw.total_km, 0.01, 2000);
  const seen = new Map();
  const entries = [];
  for (const e of Array.isArray(raw.entries) ? raw.entries : []) {
    const km = num(e?.km, 0, 2000);
    const kind = KIND_LABEL[e?.kind] ? e.kind : null;
    if (km == null || !kind) { warnings.push(`Skipped an entry without a readable km or type (${text(e?.name || e?.note || '?', 40)}).`); continue; }
    const avg = num(e.avg_kmh, 1, 200);
    if (e.avg_kmh != null && avg == null) warnings.push(`km ${km}: average "${text(e.avg_kmh, 10)}" is not a usable speed.`);
    const item = {
      km: +km.toFixed(3), kind, name: text(e.name, 60), avgKmh: avg, arrive: hms(e.arrive), leave: hms(e.leave),
      holdS: num(e.hold_s, 0, 86400), note: text(e.note, 160), unsure: !!e.unsure,
    };
    const key = `${item.km}|${kind}`;
    const prev = seen.get(key);
    if (prev) { for (const k of ['name', 'avgKmh', 'arrive', 'leave', 'holdS', 'note']) if (!prev[k] && item[k] != null && item[k] !== '') prev[k] = item[k]; prev.unsure ||= item.unsure; continue; }
    seen.set(key, item);
    entries.push(item);
  }
  entries.sort((a, b) => a.km - b.km);
  entries.forEach((e, i) => { e.id = i; });
  if (totalKm != null) for (const e of entries) if (e.km > totalKm + 0.005) warnings.push(`km ${e.km} (${e.name || KIND_LABEL[e.kind]}) is after the finish at km ${totalKm}.`);
  const zones = [];
  for (const z of Array.isArray(raw.zones) ? raw.zones : []) {
    let a = num(z?.from_km, 0, 2000), b = num(z?.to_km, 0, 2000);
    const max = num(z?.max_kmh, 1, 200);
    if (a == null || b == null || max == null) { warnings.push(`Skipped a speed control that could not be read (${text(z?.name || '?', 40)}).`); continue; }
    if (a > b) [a, b] = [b, a];
    zones.push({ id: zones.length, name: text(z.name, 60) || 'Speed control', fromKm: +a.toFixed(3), toKm: +b.toFixed(3), maxKmh: max });
  }
  return {
    title: text(raw.title, 80), startTime: hms(raw.start_time), startTimeNote: text(raw.start_time_note, 300),
    startPlace: text(raw.start_place, 160), finishPlace: text(raw.finish_place, 160), region: text(raw.region, 120),
    totalKm, entries, zones, warnings,
  };
}

export const entryLabel = e => KIND_LABEL[e.kind] || e.kind;
const KIND_OF = { checkpoint: 'cp', speed_change: 'change', neutralisation: 'cp', direction: 'via' };
const shortName = s => text(String(s ?? '').split(/[,(]/)[0], 40);

/**
 * Plan points from a cleaned roadbook, without coordinates (the app adds them). Start and finish are pinned
 * to the map; everything between is placed by roadbook km (byKm) and carries the running average forward.
 * Entries at km 0 fold into the start and entries at the finish km fold into the finish.
 */
export function roadbookPoints(rb, { include = e => e.kind !== 'direction', totalKm = rb.totalKm, defaultKmh = 40 } = {}) {
  const warnings = [];
  const base = { holdSec: 0, arriveAt: '', leaveAt: '', note: '', km: '', byKm: false };
  const start = { ...base, name: rb.startPlace ? `Start ${shortName(rb.startPlace)}` : 'Start', kind: 'start', speedKmh: null };
  const finish = { ...base, name: rb.finishPlace ? `Finish ${shortName(rb.finishPlace)}` : 'Finish', kind: 'finish', speedKmh: null, km: totalKm ?? '' };
  const mid = [];
  let running = null;
  const atEnd = km => totalKm != null && km >= totalKm - 0.005;
  const merge = (p, e) => {
    if (e.leave) p.leaveAt = e.leave;
    if (e.arrive && p.kind !== 'start') p.arriveAt = e.arrive;
    if (e.holdS) p.holdSec = e.holdS;
    if (e.note) p.note = p.note ? `${p.note} · ${e.note}` : e.note;
  };
  for (const e of rb.entries) {
    if (!include(e)) continue;
    if (e.km <= 0.0005) {
      if (e.avgKmh) running = start.speedKmh = e.avgKmh;
      merge(start, e);
      continue;
    }
    if (atEnd(e.km)) {
      if (e.km > totalKm + 0.005) { warnings.push(`${e.name || entryLabel(e)} at km ${e.km} is past the finish (km ${totalKm}); left out.`); continue; }
      merge(finish, e);
      continue;
    }
    if (e.avgKmh) running = e.avgKmh;
    const p = { ...base, name: e.name || `${entryLabel(e)} km ${e.km}`, kind: KIND_OF[e.kind], speedKmh: running, km: e.km, byKm: true };
    merge(p, e);
    mid.push(p);
  }
  if (start.speedKmh == null) {
    const first = mid.find(p => p.speedKmh != null)?.speedKmh;
    start.speedKmh = first ?? defaultKmh;
    warnings.push(first ? `No average printed at the start: using ${first} km/h, the first one in the roadbook.` : `No average found: using ${defaultKmh} km/h. Set the real averages before driving.`);
  }
  let run = start.speedKmh;
  for (const p of mid) { if (p.speedKmh == null) p.speedKmh = run; run = p.speedKmh; }
  finish.speedKmh = run;
  return { points: [start, ...mid, finish], warnings };
}

/** Speed controls in the plan's shape. */
export const roadbookZones = (rb, include = () => true) => rb.zones.filter(include).map(z => ({ name: z.name, fromKm: z.fromKm, toKm: z.toKm, maxKmh: z.maxKmh }));
