# Regularity Pace

A co-driver app for **regularity (pace) rallies**. Your phone's GPS plus a real road map show, live, whether you are ahead of or behind the ideal time, and what speed to drive to fix it.

## What it shows while you drive
- **Delta** in tenths of a second, big at the top. Green = on pace, red = late (SPEED UP), blue = early (SLOW DOWN), flashing red = over a speed control limit.
- **Speed** now, **target average** for this section, and **Drive at**: the speed that gets you to the next point exactly on time (capped by any speed control).
- **Next checkpoint**: distance, ideal clock time and countdown, plus the next roadbook note as you approach.
- **Satellite map** with road names on top (default). Tap the ▦ button to switch to satellite only, street map or night map.
- **Turn-by-turn** directions (OpenStreetMap roads), the route on the map with the part you've already driven greyed out, and the **ideal car** as a dashed circle.
- **Times**: each checkpoint you cross is logged with ideal time, actual time (to a tenth) and delta, downloadable as CSV. **Download track** saves your delta every second, so you can check yourself against secret checkpoints after the stage.
- Optional **voice co-driver** in Spanish or English.

## Race day: entering the organisers' data
Everything can be typed in at the start line. No coordinates are needed except the start and finish.

1. **Plan → Start time (hour zero)**, then sync the **official clock**: press *Tap at official :00* exactly when the organisers' clock shows :00 seconds. Phone clocks are often 1–3 s off.
2. Place the **Start** and **Finish** on the map (tap, paste a Google Maps link, or *Add my location*). Add **Via** points if the road route must follow a specific road. Press **Build road route**.
3. Type each **roadbook km** and add it as a **Checkpoint** or **Speed change**. It is dropped on the route at that distance, and this works offline.
4. On every point, fill **either**:
   - **Avg to next, km/h**: the imposed average from that point onward, **or**
   - **Arrive at**: the ideal time of arrival at that point (overrides the previous average).
   - **Hold, s** or **Leave at** for neutralisations and restarts.
   - **Note**: a roadbook remark, shown on screen as you approach.
5. **Speed controls**: add each zone with from-km, to-km and maximum. The app warns you 400 m before the zone, marks it in red on the map, and flashes **OVER LIMIT** if you go over.
6. The plan summary warns you if any section works out to an impossible speed, which usually means a typo.

## Practice, import and export
Practise at home with **Settings → Simulate driving**: a virtual car drives your route and you change its speed with the slider.

Import and export live under Plan → *Import, export and sample*. CSV lines look like this:
```
name, lat, lng, avg_kmh, kind, hold_s, arrive, leave, note
Start, 4.6946, -74.0306, 40, start, 0, , 08:30:00,
CP1,   4.6870, -74.0452, 35, cp, 60, 08:33:40, , After the bridge
Finish,4.7019, -74.0417, , finish, 0, , ,
```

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
- "Add odometer calibration from roadbook distances (roadmap item 3)"
- "Translate the whole UI to Spanish"
- "Add a service worker that caches map tiles along the route for offline use"

Local run: `npm run dev`. Tests: `npm test`.

Satellite imagery © Esri, Maxar, Earthstar Geographics. Map data © OpenStreetMap contributors, tiles © CARTO, routing by OSRM. Leaflet is BSD-2 (see `vendor/leaflet/LICENSE`).
