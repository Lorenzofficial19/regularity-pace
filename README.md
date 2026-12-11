# Regularity Pace

A co-driver app for **regularity (pace) rallies**. Your phone's GPS plus a real road map show, live, whether you are ahead of or behind the ideal time, and what speed to drive to fix it.

## What it shows while you drive
- **Delta** in tenths of a second, big at the top. Green = on pace, red = late (SPEED UP), blue = early (SLOW DOWN), flashing red = over a speed control limit.
- **Speed** now, **target average** for this section, and **Drive at**: the speed that gets you to the next point exactly on time (capped by any speed control).
- **Next checkpoint**: distance, ideal clock time and countdown, plus the next roadbook note as you approach.
- **Roadbook km**: where you are in the organisers' distance. Tap it as you pass a roadbook landmark to sync (see *Odometer calibration*).
- **Satellite map** with road names on top (default). Tap the ▦ button to switch to satellite only, street map or night map.
- **Turn-by-turn** directions (OpenStreetMap roads), the route on the map with the part you've already driven greyed out, and the **ideal car** as a dashed circle.
- **Times**: each checkpoint you cross is logged with ideal time, actual time (to a tenth) and delta, downloadable as CSV. **Download track** saves your delta every second, so you can check yourself against secret checkpoints after the stage.
- Optional **voice co-driver** in Spanish or English.

## Race day: entering the organisers' data
**Fastest: Plan → 📷 Read roadbook** (see *Reading the roadbook from a photo*). Or type everything in at the start line. No coordinates are needed except the start and finish.

1. **Plan → Start time (hour zero)**, then sync the **official clock**: press *Tap at official :00* exactly when the organisers' clock shows :00 seconds. Phone clocks are often 1–3 s off.
2. Find the **Start** and **Finish** with the search box, like in Maps or Waze (see *Finding places*), or tap the map, paste a Google Maps link, or use *Add my location*. Add **Via** points if the road route must follow a specific road. The road route builds itself when you add a place from search; otherwise press **Build road route**.
3. Type each **roadbook km** and add it as a **Checkpoint** or **Speed change**. It is dropped on the route at that distance, and this works offline.
4. Give the **Finish** (and any landmark you placed on the map) its **Roadbook km**, so distances follow the organisers' odometer (see *Odometer calibration*).
5. On every point, fill **either**:
   - **Avg to next, km/h**: the imposed average from that point onward, **or**
   - **Arrive at**: the ideal time of arrival at that point (overrides the previous average).
   - **Hold, s** or **Leave at** for neutralisations and restarts.
   - **Note**: a roadbook remark, shown on screen as you approach.
6. **Speed controls**: add each zone with from-km, to-km and maximum. The app warns you 400 m before the zone, marks it in red on the map, and flashes **OVER LIMIT** if you go over.
7. The plan summary warns you if any section works out to an impossible speed, which usually means a typo.

## Reading the roadbook from a photo
**Plan → 📷 Read roadbook**: photograph each page of the timed section in order (or pick the PDF), add a note if it helps (*"We are car 12. Only section 2."*), and press **Read roadbook**. Claude (Claude Opus 5.5) reads it in 1–3 minutes and shows you a review. Nothing in your plan changes yet. The review has:
- the start time (hour zero), worked out from your car number when the roadbook gives the first car's time and the interval
- the start and finish, already searched on the map: pick the right match, or search another name
- every control, average change and stop with its km, each with a tick box. Anything hard to read is marked **⚠ check it**.
- the speed controls, the finish km, and warnings such as a blurry page
- an option to add the tulip directions as roadbook notes

**Build the plan** draws the road route from start to finish and drops every point at its roadbook km. The finish km becomes a calibration reference. Then check each point in the plan before driving. If the road route comes out much shorter or longer than the roadbook, it is taking other roads: add **Via** points where the roadbook goes.

**What you need:** a Claude API key. Create one at [platform.claude.com](https://platform.claude.com) → API keys. It is billed to that Anthropic Console account, separate from a Claude.ai subscription. Set a monthly spend limit there. Paste the key once in the Read roadbook screen or in **Settings**. It is saved only on that phone and never goes into exports. A read typically costs US$0.10–0.50, more for many pages.


Type in **Plan → Search a place or address**. Suggestions appear as you type, nearest to the map area first, with the distance to each. Pick one and choose **Set as start**, **Set as finish**, **Add as via** or **Add checkpoint**. You can also type its **Roadbook km** on the same card.
- Pasted coordinates (`4.6946, -74.0306`) and Google Maps links work too. For a Google *place* link, the pin is used, not the map centre.
- Places you picked before show up first (↺).
- A via or checkpoint you pick goes in the right order: by its roadbook km if you typed one, else by where it sits on the route.
- **Search more for "…"** (the last row, or Enter) runs a full search. It also keeps search working if the live suggestions server is down.

Search needs internet. Offline, paste coordinates or tap the map. Only the text you type and the map centre, rounded to about 1 km, are sent to the search servers. Your GPS position never is.

**Privacy, in short:** your GPS position and track stay on the phone (localStorage). Place search sends what you type plus the map centre (~1 km). Routing sends the start, finish and via points to OSRM. Reading a roadbook sends the photos and your note to Anthropic's API with your key.

## Odometer calibration
The organisers measured the roadbook with their car's odometer. It never matches the map exactly, often by 1–3 %, and at 40 km/h every 1 % over 10 km is 9 seconds. The ideal times come from **their** distances, so the app converts everything to roadbook km using references:
- **Before the start**: type a **Roadbook km** on any point you placed on the map: the finish, or a landmark from the roadbook (a bridge, a junction) that you found with search. Each one is a reference.
- **While driving**: tap the **Roadbook km** tile the moment you pass a landmark, type its km and press **Sync here**. The position is taken at the tap, so typing slowly is fine.

Between references the app uses each section's own factor. Checkpoints added by roadbook km slide to where that km really falls. Speed controls, the delta and the ideal car all use roadbook km, and **Drive at** is converted back to what your speedometer should read. Plan → *Odometer calibration* lists every reference with its factor. A reference that looks like a typo (over 20 % off the map) is refused with the reason. Delete a wrong sync with ✕.

## Practice, import and export
Practise at home with **Settings → Simulate driving**: a virtual car drives your route and you change its speed with the slider.

Import and export live under Plan → *Import, export and sample*. CSV lines look like this:
```
name, lat, lng, avg_kmh, kind, hold_s, arrive, leave, note, roadbook_km
Start, 4.6946, -74.0306, 40, start, 0, , 08:30:00, ,
CP1,   4.6870, -74.0452, 35, cp, 60, 08:33:40, , After the bridge, 3.25
Finish,4.7019, -74.0417, , finish, 0, , , , 18.26
```
The track download has a `roadbook_km` column (calibrated) and a `map_km` column.

## Putting it on your phone
**Live app: https://lorenzofficial19.github.io/regularity-pace/** (GitHub Pages, redeploys on every push to `main`).

GPS in the browser only works over **HTTPS**. You can host it free in either of these ways:
- **Netlify Drop**: drag this folder onto https://app.netlify.com/drop and you get an https link right away.
- **GitHub Pages**: push to a repo, then Settings → Pages → deploy from the `main` branch.

Open the link on your phone and allow location. Then *Add to Home Screen*, and it opens full-screen like an app.

## Developing with Claude Code
```
cd regularity-pace
claude
```
`CLAUDE.md` gives Claude Code the domain rules, architecture and roadmap. Some prompts to start with:
- "Deploy this to GitHub Pages"
- "Bulk-paste the roadbook table: km, type, average or time"
- "Translate the whole UI to Spanish"
- "Add a service worker that caches map tiles along the route for offline use"

Local run: `npm run dev` (or `python3 -m http.server 5173`). Tests: `npm test` (Node 20+).

Satellite imagery © Esri, Maxar, Earthstar Geographics. Map data © OpenStreetMap contributors, tiles © CARTO, routing by OSRM, place search by Photon (komoot) and Nominatim, roadbook reading by Claude (Anthropic). Leaflet is BSD-2 (see `vendor/leaflet/LICENSE`); the Anthropic SDK is Apache-2.0 (see `vendor/anthropic-sdk/`).
