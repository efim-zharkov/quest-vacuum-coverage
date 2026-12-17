# Vacuum Coverage MR

A mixed-reality helper for **Meta Quest 3**: while you vacuum with passthrough on, it paints the parts of the real floor
the vacuum head has passed over, so you can see the spots you missed.

One Touch controller is strapped to the vacuum near the floor head. The app projects it straight down onto the floor
and models the head as a rectangle (25 × 8 cm by default). The other controller stays in your free hand for the menu.

It's a **WebXR** app that runs in Quest Browser. Nothing gets installed on the headset; you open a URL.

![Milestone 1 in the desktop emulator: room outline and furniture footprints on the floor](docs/m1-emulator.jpg)

## Status

| Milestone | What | State |
| --- | --- | --- |
| 1 | Passthrough, floor + furniture from Space Setup, marker following the controller on the floor | ✅ done |
| 2 | Coverage painting (5 cm grid, GPU texture) | next |
| 3 | Calibration + menu (Start/Pause, Reset, Calibrate, head size, missed spots) | planned |
| 4 | Stats (% covered, time) + persistence (same grid next time, history) | planned |

Later: hand-tracking fallback, "done" celebration at 95 %, lane guides, per-room profiles.

## Why WebXR (and not Unity)

- **Nothing to install.** No Unity (about 20 GB), no Android build tools, no developer mode, no sideloading. Each new
  version reaches the headset as a page reload.
- **Quest Browser has the mixed-reality APIs this app needs:** passthrough (`immersive-ar`), the room from Space Setup
  (`plane-detection` gives the floor outline; `mesh-detection` gives furniture volumes with labels such as *couch*,
  *bed*, *table*), anchors that persist across sessions, controllers, and hand tracking.
- **It can be tested off the headset.** Meta's Immersive Web Emulator (IWER) emulates a Quest 3 inside a synthetic room
  with labelled furniture. Every milestone is checked there automatically before you try it on the headset.
- **The rendering load is small:** one floor quad plus a small coverage texture, so Quest 3 holds 72–90 fps easily.

Trade-offs: the browser documents no way to use hand tracking while a controller is active (hence the menu on the
second controller), and a site can keep at most 8 persistent anchors (plenty for a few rooms).

## What you need

**On the headset (to use it)**
- Quest 3 or 3S with an up-to-date Horizon OS and Quest Browser.
- A room scan: *Settings › Physical space › Space Setup*. Add your furniture (couch, bed, table) as boxes so the app can
  mask them out.
- Developer mode is **not** needed.

**On your Linux PC (only to develop or run it locally)**
- Node.js **22.18 or newer** (for example `nvm install 22`) and npm.
- git.
- Chrome or Chromium, to use the desktop emulator.
- Optional: `adb` (`sudo apt install android-tools-adb`) plus developer mode on the headset, if you want to read the
  headset browser's console from `chrome://inspect` on your PC.

## Running it

### On the headset (hosted)
Open the GitHub Pages URL of this repo in Quest Browser (for example `https://<you>.github.io/quest-vacuum-coverage/`),
choose which controller is on the vacuum, and press **Enter mixed reality**. When the browser asks to share spatial
data, choose **Allow**.

The bottom of the landing page shows the build time, so you can confirm you're on the newest version. If it's old,
reload the page.

### On the headset, served from your PC (fast iteration)
```bash
npm install
npm run dev:headset
```
Open `https://<your-PC-LAN-IP>:5173/` in Quest Browser and accept the self-signed certificate warning (WebXR only works
over https). If the page doesn't load, allow the port through your firewall (for example `sudo ufw allow 5173/tcp`).

### Desktop emulator
```bash
npm run dev
```
Open `http://localhost:5173/?emulate=1` in Chrome. Use the emulator panel to move the headset and controllers.
URL options:
- `room=`: `sunlit_living_room` (default), `bedroom`, `kitchen`, `home_office`, `open_studio`, or `none` (no room
  scan, which tests the manual-floor fallback).
- `devui=0` hides the emulator panel.
- `autostart=1` enters mixed reality without a click (emulator only).

### Tests
```bash
npm test            # unit tests: geometry, floor projection, head footprint
npm run test:e2e    # end-to-end in the Quest 3 emulator; screenshots in test-results/
```
The end-to-end test needs Playwright: `npm i -D playwright && npx playwright install chromium`.

## Deploying (GitHub Pages)
`.github/workflows/deploy.yml` runs the unit tests, builds, and publishes on every push to `main`. One-time setup: repo
**Settings › Pages › Build and deployment › Source: GitHub Actions**. On a free GitHub plan, Pages needs the repo to be
public. Your room data never leaves the headset; it stays in the browser's storage.

## How it works

```
src/
  main.ts                 landing page: settings, WebXR check, Enter button
  app.ts                  XR session + per-frame loop tying everything together
  config.ts / settings.ts fixed tuning constants / user settings (localStorage)
  room/
    room-model.ts         planes + meshes → floor frame, room outline, furniture footprints
    floor-frame.ts        the floor's coordinate frame (scene floor plane, or manual height)
    geometry.ts           2D polygon helpers (hull, area, point-in-polygon)
  tracking/
    vacuum-tracker.ts     controller pose → head rectangle on the floor
  view/                   floor outline/furniture debug view, head marker, status panel
  xr/                     session features, controller roles + buttons, desktop emulator loader
tests/unit, tests/e2e     vitest unit tests, Playwright + emulator smoke test
```

**Coordinate spaces.** WebXR poses come in the `local-floor` reference space, which is reset every session.
Everything on the floor is built in the floor plane's own frame instead. That frame is stored with your room scan, so
it's the same every session, and milestone 4 uses it to line the coverage grid up again next time.

**Floor and furniture.** The floor is the largest plane labelled `floor`. Furniture comes from labelled 3D volumes
(`mesh-detection`): each volume is projected onto the floor and its convex hull is the footprint. Volumes whose bottom
sits more than 30 cm above the floor, such as a wall-mounted TV, are ignored, since you can vacuum under them. Flat
surfaces (`plane-detection`) only count when no volume already covers them. Walls, doors, windows and the like never
mask anything.

**No room scan?** After 3 seconds without a floor plane, the app uses a manual floor at the headset's floor level. On
the menu controller, **X/A** opens Space Setup and the **thumbstick** (up/down) adjusts the floor height.

**Head footprint.** The head centre is the controller's grip point projected straight down. The head's heading follows
the controller's +x axis (its side-to-side axis) flattened onto the floor. The calibration in milestone 3 measures the
real offset between controller and head.

## Testing milestone 1 on the headset

1. Strap a controller to the vacuum, close to the floor head, with its face (buttons/LEDs) toward you or up.
2. Open the app URL in Quest Browser, pick which controller is on the vacuum, and press **Enter mixed reality**. Allow
   spatial data.
3. You should see:
   - a **white outline** along the walls: the room's floor boundary from Space Setup;
   - **orange outlines and fills** under the couch, bed, tables and so on: the areas that won't count as missed;
   - a **cyan 25 × 8 cm rectangle** on the floor under the vacuum controller, plus a line down to it. It turns
     **grey** when the headset can't see the controller;
   - a **status panel** floating above your free-hand controller: floor source, room size, furniture count, the vacuum
     controller's height above the floor, and fps (it should read 72 or 90).
4. **Y/B** on the free-hand controller hides or shows the room outline.

Things to report back: does the outline match your walls? Is the rectangle under the vacuum, not offset? What height
does the panel show with the vacuum head on the floor? Does the panel ever say "out of camera view" while the controller
is clearly visible?

## Troubleshooting
- **"Mixed reality not available"**: open the page in Quest Browser on the headset, not on your PC (or add `?emulate=1`
  on the PC).
- **"Floor: manual (spatial data not shared)"**: you declined the prompt. Reset it in Quest Browser's site settings and
  reload.
- **"Floor: manual (no room scan found)"**: run Space Setup (press X/A in the app, or go to *Settings › Physical space*).
- **Marker freezes or turns grey under furniture**: Quest 3 tracks controllers with the headset cameras, so a controller
  pushed under a sofa can't be seen. Painting (milestone 2) pauses while that happens.
