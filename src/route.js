// Road routing through the public OSRM demo server (OpenStreetMap data, no API key).
// For race day on a heavy-use basis consider self-hosting OSRM or using a keyed provider.
import { buildLine } from './geo.js';

const OSRM = 'https://router.project-osrm.org/route/v1/driving/';

export async function fetchRoute(points, { signal } = {}) {
  const coordStr = points.map(p => `${(+p.lng).toFixed(6)},${(+p.lat).toFixed(6)}`).join(';');
  const url = `${OSRM}${coordStr}?overview=full&geometries=geojson&steps=true&continue_straight=true`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Routing server answered ${res.status}`);
  const data = await res.json();
  if (data.code !== 'Ok' || !data.routes?.length) throw new Error(data.message || 'No road route found');
  const r = data.routes[0];
  const line = buildLine(r.geometry.coordinates.map(([lng, lat]) => [lat, lng]));
  // Leg/step distances come from OSRM; rescale them onto our own geometry so everything agrees.
  const legSum = r.legs.reduce((s, l) => s + l.distance, 0) || 1;
  const scale = line.total / legSum;
  const pointAlong = [0];
  const steps = [];
  let acc = 0;
  const lastLeg = r.legs.length - 1;
  r.legs.forEach((leg, li) => {
    let s = acc;
    for (const st of leg.steps) {
      const m = st.maneuver;
      const skip = (m.type === 'depart' && li > 0) || (m.type === 'arrive' && li < lastLeg);
      if (!skip) steps.push({ d: s * scale, type: m.type, modifier: m.modifier || '', exit: m.exit || null, name: st.name || st.ref || '' });
      s += st.distance;
    }
    acc += leg.distance;
    pointAlong.push(acc * scale);
  });
  pointAlong[pointAlong.length - 1] = line.total;
  return { ...line, pointAlong, steps, source: 'osrm' };
}

/** Fallback when there is no network: straight lines between the points. */
export function straightRoute(points) {
  const line = buildLine(points.map(p => [+p.lat, +p.lng]));
  return { ...line, pointAlong: [...line.cum], steps: [], source: 'straight' };
}

const DIR = {
  en: { left: 'left', right: 'right', 'slight left': 'slight left', 'slight right': 'slight right', 'sharp left': 'sharp left', 'sharp right': 'sharp right', straight: 'straight', uturn: 'U-turn' },
  es: { left: 'a la izquierda', right: 'a la derecha', 'slight left': 'levemente a la izquierda', 'slight right': 'levemente a la derecha', 'sharp left': 'cerrado a la izquierda', 'sharp right': 'cerrado a la derecha', straight: 'derecho', uturn: 'en U' },
};

export function instructionText(step, lang = 'en') {
  const es = lang === 'es';
  const dir = DIR[es ? 'es' : 'en'][step.modifier] || '';
  const onto = step.name ? (es ? ` por ${step.name}` : ` onto ${step.name}`) : '';
  switch (step.type) {
    case 'arrive': return es ? 'Llegada' : 'Arrive';
    case 'depart': return (es ? 'Sal' : 'Head out') + onto;
    case 'roundabout': case 'rotary': case 'roundabout turn': case 'exit roundabout': case 'exit rotary':
      return step.exit ? (es ? `En la glorieta toma la salida ${step.exit}` : `At the roundabout take exit ${step.exit}`) + onto
        : (es ? 'Entra a la glorieta' : 'Enter the roundabout') + onto;
    case 'fork': return (es ? `Mantente ${dir}` : `Keep ${dir}`) + onto;
    case 'merge': return (es ? 'Incorpórate' : 'Merge') + onto;
    case 'continue': case 'new name':
      if (step.modifier === 'uturn') return es ? 'Haz un giro en U' : 'Make a U-turn';
      return (es ? 'Continúa' : 'Continue') + onto;
    default:
      if (step.modifier === 'uturn') return es ? 'Haz un giro en U' : 'Make a U-turn';
      if (step.modifier === 'straight') return (es ? 'Sigue derecho' : 'Go straight') + onto;
      return (es ? `Gira ${dir}` : `Turn ${dir}`) + onto;
  }
}

export function instructionIcon(step) {
  if (step.type === 'arrive') return '⚑';
  if (/roundabout|rotary/.test(step.type)) return '⟳';
  return { left: '←', right: '→', 'slight left': '↖', 'slight right': '↗', 'sharp left': '↙', 'sharp right': '↘', uturn: '↶' }[step.modifier] || '↑';
}
