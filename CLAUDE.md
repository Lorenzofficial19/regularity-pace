# Regularity Pace: project guide for Claude Code

A phone web app (PWA) used **inside the car during a regularity / pace rally** ("rally de regularidad").
The goal is not speed. The crew must hold the **average speeds** set by the organisers between points
and arrive at secret or known checkpoints at the exact ideal time. Penalties are counted in tenths of a second.

The app reads phone GPS, snaps it onto the planned road route, and shows live:
- **Delta** = actual elapsed − ideal elapsed at the current distance (big number at the top).
- Advice: ON PACE / SPEED UP / SLOW DOWN, plus the speed to drive at to arrive at the next point on time.
- The "ideal car" (dashed circle on the map) and distance ahead/behind it.
- Next checkpoint, its ideal clock time, turn-by-turn instructions and an optional voice co-driver (es/en).

## Domain rules (do not break these)
- `points[i].speedKmh` is the average required **from point i to point i+1**. The last point's speed is ignored.
- `points[i].holdSec` is neutralisation at point i. Waiting there must NOT count as late (see `idealRangeAt`).
- `points[i].arriveAt` / `leaveAt` are official clock strings "HH:MM:SS". They are converted to seconds after hour zero (`clockToElapsed`) and override the previous segment's speed / the hold. Effective section speeds are `sched.segSpeed` (use these for display, not `speedKmh`).
- Point kinds: `start`, `cp` (timed, logged), `change` (speed change, untimed), `via` (shapes the route, untimed), `finish` (timed). First point is always start, last is always finish (`normaliseKinds`).
- Points can be inserted by roadbook km on the existing route (`insertAtKm`). This splices `route.pointAlong` without re-routing, so it works offline. Such points have `km` + `byKm: true`; `applyOdo` re-places them whenever the calibration changes, and `buildRoute` does NOT send them to OSRM as waypoints (they would pull the route into detours).
- **Two distance scales** (see `src/odo.js`): `g` = metres along the route geometry (what `snapToRoute` gives, used for the map, turns, snapping) and `r` = roadbook metres (the organisers' odometer). `S.odo` maps between them; `rbOf(g)` / `geoOf(r)` in app.js. **The schedule (`sched.pointAlong`), zones, checkpoint crossings, delta, ideal car and all km readouts use roadbook metres.** `route.pointAlong` stays in route metres.
- Calibration references: points pinned on the map (not `byKm`) that have a `km`, plus `plan.odoRefs` = live "Sync km" taps `{km, g, lat, lng, t, label}` (re-snapped by lat/lng after re-routing, `resnapSyncs`). Piecewise linear between references; past the last one the least-squares factor, but only once references span ≥ 3 km (else offset only). References that are out of order, < 100 m apart or > 20 % off the map are rejected with a reason.
- `requiredSpeedKmh` comes out in roadbook km/h; "Drive at" divides by `factorAt(odo, g)` so it matches the GPS speedometer.
- `plan.zones` = speed controls `{name, fromKm, toKm, maxKmh}` in roadbook km (`zoneAt`, `nextZone`).
- Official time = phone time + `settings.clockOffset` (ms). Always use `now()` in app.js, never `Date.now()`, for anything rally-timed. GPS fix times get the offset too.
- `S.track` logs `[run, t, roadbook_m, delta_s, speed_kmh, lat, lng, acc_m, route_m]` every fix, for checking secret checkpoints afterwards (older entries have no `route_m`).
- **Sign convention: delta > 0 = LATE (speed up), delta < 0 = EARLY (slow down).** Used in UI, voice, log and tests.
- Hour zero ("hora 0") = `plan.startTime`, epoch ms. Elapsed = now − startTime.
- Distances are metres along the route geometry; OSRM leg/step distances get rescaled onto our own geometry so everything agrees.

## Architecture
No build step and no framework. Plain ES modules served as static files.

| File | Role |
|---|---|
| `index.html` | Layout: HUD (top), turn card, dashboard (bottom), Plan / Times / Settings sheets |
| `styles.css` | Dark, high-contrast driving UI. Big tabular numbers (Barlow Semi Condensed) |
| `src/geo.js` | Pure geometry: haversine, bearing, `buildLine`, `snapToRoute` (hint-windowed), `pointAt` |
| `src/pace.js` | Pure regularity maths: `buildSchedule`, `idealRangeAt`, `deltaFor`, `idealDistAt`, `requiredSpeedKmh`, `adviceFor` |
| `src/route.js` | OSRM public routing (`router.project-osrm.org`), straight-line fallback, instruction text (es/en) |
| `src/odo.js` | Pure odometer calibration: `makeOdo(refs)`, `toRoadbook`, `toRoute`, `factorAt` |
| `src/places.js` | Place search: coordinate / Google Maps link parsing, Photon (`photon.komoot.io`, as-you-type, 4 s timeout) and Nominatim (explicit search only: their policy forbids autocomplete, max 1 req/s). Bias point = map centre rounded to 2 decimals, never the GPS fix |
| `src/roadbook.js` | Pure roadbook reading helpers: `ROADBOOK_SCHEMA` (structured output) and `ROADBOOK_PROMPT`, `fitImage` (photo size for Claude's image limits), `cleanRoadbook` (validate the answer), `roadbookPoints` / `roadbookZones` (answer → plan) |
| `src/claude.js` | `readRoadbook`: calls Claude (`claude-opus-5-5`, adaptive thinking, effort high, streaming, server-side refusal fallback) from the browser with the crew's own API key via the vendored SDK, loaded on demand |
| `src/app.js` | State `S`, Leaflet map (styles in `MAP_STYLES`: default `hybrid` = Esri World Imagery satellite + Esri roads/labels overlays; also satellite, CARTO street, CARTO night), GPS `watchPosition`, practice simulator, 4 Hz `tick()` render loop, voice, import/export, localStorage |
| `vendor/leaflet/` | Leaflet 1.9.4, vendored so race day doesn't depend on a CDN |
| `vendor/anthropic-sdk/` | `@anthropic-ai/sdk` 1.20.0 bundled to one ES module (rebuild steps in its README) |
| `tests/*.test.js` | `node:test` unit tests: `pace.test.js` (pace + geo), `odo.test.js`, `places.test.js`, `roadbook.test.js`, `claude.test.js` (the real SDK against canned API answers, no network) |

Data flow: GPS fix → `onFix` (snap, smooth speed, checkpoint crossing with time interpolation) → `tick()` every 250 ms extrapolates position by speed × fix age (`curAlong`), converts it to roadbook metres and renders the delta.

Plan flow: `changed()` → `normaliseKinds` → `refreshSchedule` (→ `applyOdo`: build `S.odo`, slide `byKm` points, then `buildSchedule` on roadbook metres) → save → redraw.

State lives in `localStorage` key `regularity-pace.v1` (plan, settings, cached route, log). Keep that key, or migrate it, when changing shapes.

Roadbook photo flow: Plan → Read roadbook → photos re-encoded as JPEG within 2576 px / 4784 visual tokens (`fitImage`) → `readRoadbook` → review sheet (start/finish searched with Nominatim, tick boxes) → `applyRb`: start and finish pinned, every other point `byKm`, finish km = calibration reference, then `buildRoute`. The Claude API key lives in its own localStorage key `regularity-pace.claude-key`, never in the plan, exports or `save()`.

## Commands
- `npm run dev`: serve at http://localhost:5173 (GPS works on localhost; phones need HTTPS)
- `npm test`: unit tests (Node 20+, installed with Homebrew at `/opt/homebrew/bin`). **Run after any change to geo.js, pace.js, odo.js, places.js, roadbook.js or claude.js.**
- No Node? `python3 -m http.server 5173` serves the app just as well.
- Debug in the browser console: `window.__pace` is the live state. Set `__pace.settings.simSpeed = 500` to fast-forward practice mode.

## Conventions
- Keep `geo.js`, `pace.js`, `odo.js`, `roadbook.js` and the helpers in `places.js` pure (no DOM, no Leaflet) and covered by tests. Add a test before changing a formula.
- Text from imports or user input goes through `esc()` before `innerHTML`.
- Touch targets ≥ 44 px, inputs 16 px (stops iOS zoom), readable in direct sunlight. The delta must stay the largest thing on screen.
- No new runtime dependencies without a strong reason. If you add one, vendor it.
- Never send the GPS position or track to a third party. Roadbook reading sends only the pages and the crew's note; it must stay a user action, and nothing changes in the plan before the review.
- Spanish matters: users are in Colombia. Voice already supports es-CO; UI strings are English for now.

## Known limits and roadmap ideas
1. **Background GPS**: browsers stop GPS when the screen locks. Screen Wake Lock is used. For real background tracking, wrap with Capacitor (iOS/Android) and use a background-geolocation plugin.
2. **Offline maps**: cache tiles for the route corridor with a service worker before the event (mountain areas lose signal).
3. **Odometer calibration**: done (`odo.js`, references from map points with a km and live Sync km). Possible next: a calibration-zone measure (official length vs GPS track length) as the base factor before any reference.
4. **Roadbook import**: done for entering points by km (`insertAtKm`), place search (`places.js`) and reading photos or a PDF with Claude (`roadbook.js`, `claude.js`). Next: a bulk paste of a table "km, type, avg/time", and editing values in the review instead of afterwards.
5. **Multiple stages / regularity sections** with separate start times and liaison (transit) sections that aren't timed.
6. The dashboard shows the current roadbook km (tile, tap to sync). Next: "you should be at km 12.34 now" as a big alternative readout (some crews prefer distance over time).
7. **Speed tables**: seconds per 100 m tables; beeps every 100 m. Spanish UI (i18n table), audio beeps every 100 m, stage results export.
8. Sharper or newer satellite imagery: Mapbox Satellite Streets or Google Map Tiles API (both need an API key; don't scrape Google tiles, it breaks their terms).
9. Self-host OSRM or use a keyed routing API for reliability; the public OSRM demo has no uptime guarantee.
