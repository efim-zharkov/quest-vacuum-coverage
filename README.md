# Vacuum Coverage MR

A mixed-reality helper for **Meta Quest 3**: while you vacuum with passthrough on, it paints the parts of the real floor
the vacuum head has passed over, so you can see the spots you missed.

One Touch controller is strapped to the vacuum near the floor head. The app projects it straight down onto the floor
and models the head as a rectangle (25 × 8 cm by default). The other controller stays in your free hand for the menu.

It shows the % of the floor covered and how long you've been at it, remembers a run so you can continue it later, and
keeps a short history of past runs.

It's a **WebXR** app that runs in Quest Browser. Nothing gets installed on the headset; you open a URL.

![Milestone 3 in the desktop emulator: the floating menu, aimed at with the free-hand controller's laser, above a vacuumed strip painted green; furniture footprints in orange](docs/m3-menu.jpg)

## Status

| Milestone | What | State |
| --- | --- | --- |
| 1 | Passthrough, floor + furniture from Space Setup, marker following the controller on the floor | ✅ done |
| 2 | Coverage painting (5 cm grid, GPU texture), pass count, missed spots, live % covered | ✅ done |
| 3 | Calibration + menu (Start/Pause, Reset, Calibrate, head size, missed spots) | ✅ done |
| 4 | Stats (% covered, time) + persistence (same grid next time, history) | ✅ built, testing on the headset |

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
npm test            # unit tests: geometry, floor projection, head footprint, coverage, calibration, saving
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
    floor-anchor.ts       persistent spatial anchor that pins the manual floor to the room
    geometry.ts           2D polygon helpers (hull, area, point-in-polygon)
  tracking/
    vacuum-tracker.ts     controller pose → head rectangle on the floor
    calibration.ts        two touches on the head → head offset + width axis in controller space
    calibration-flow.ts   the two-step calibration (touch one end, then the other)
  coverage/
    coverage-grid.ts      5 cm cells: which ones count (mask), passes per cell, % covered
    coverage-painter.ts   stamps the head into the grid each frame, filling gaps between frames
  session/
    store.ts              saved run (coverage + time) and history in localStorage
  ui/                     floating menu (canvas panel + laser pointer)
  view/                   coverage layer (shader), outline/furniture view, head marker, status panel, touch rings
  xr/                     session features, controller roles + buttons, desktop emulator loader
tests/unit, tests/e2e     vitest unit tests, Playwright + emulator smoke test
```

**Coordinate spaces.** WebXR poses come in the `local-floor` reference space, which is reset every session.
Everything on the floor is built in the floor plane's own frame instead. That frame is stored with your room scan, so
it's the same every session, which is what lines the coverage grid up again next time (see *Runs* below).

**Floor and furniture.** The floor is the largest plane labelled `floor`. Furniture comes from labelled 3D volumes
(`mesh-detection`): each volume is projected onto the floor and its convex hull is the footprint. Volumes whose bottom
sits more than 30 cm above the floor, such as a wall-mounted TV, are ignored, since you can vacuum under them. Flat
surfaces (`plane-detection`) only count when no volume already covers them. Walls, doors, windows and the like never
mask anything.

**No room scan?** After 3 seconds without a floor plane, the app uses a manual floor at the headset's floor level. The
menu then offers **Run Space Setup**, and the free-hand controller's **thumbstick** (up/down) adjusts the floor height.
The manual floor sits on a persistent spatial anchor, so it's in the same place next time (see *Lining the grid up
next time* below).

**Head footprint.** Two numbers describe how the controller sits on the vacuum, both in the controller's own space: where
the head centre is, and which direction runs along the head's width. Each frame they're carried along with the
controller's pose and flattened onto the floor. Uncalibrated, the head centre is the controller's grip point projected
straight down and the width runs along the controller's +x (side-to-side) axis.

**Calibration.** With the head flat on the floor, you touch its two ends with the other controller's tip. The two touch
points (dropped onto the floor) give the head's centre (their midpoint), its width axis (the line between them) and its
width (their distance). These are converted into the vacuum controller's space at that moment, so from then on they
move with the vacuum however you strap the controller. The width axis is also the axis the wand pivots around when you
push and pull, so it stays level whatever angle you hold the wand at, which keeps the heading steady. Two touches
rather than one button press is what gives the heading and the width for free. Bad input is caught: the vacuum must
not move between the touches, and the ends must be 8–70 cm apart. The calibration is saved in the browser and tied to
the controller hand it was made with. Once calibrated, "lifted" means the head itself is more than 15 cm off the floor.

**Coverage.** The room's bounding box is divided into 5 cm cells (a 5 × 6 m room is about 12,000 cells). Each cell
knows whether it counts (inside the room outline and not under furniture) and how many separate passes the head has
made over it. A pass only counts again after the head has left the cell for 0.6 s, so a resting or jittering head
doesn't inflate it. Every frame the head rectangle is stamped into the grid. If the head moved more than 2.5 cm since
the last frame, the stamps in between are filled in too, so fast strokes and dropped frames leave no gaps. Painting
stops while the controller is out of the headset cameras' view, held more than 50 cm above the floor, or paused. A
jump of more than 50 cm between frames is treated as a tracking glitch and the gap isn't filled.

**Runs, time and history.** A *run* starts when you press Start and ends when you reset or start a new one. Its time
counts only while painting isn't paused (a frame adds at most 0.5 s, so time with the headset off doesn't count). The
run (pass counts, time, grid layout) is saved every 10 s, when you pause, and when the session ends or the page is
hidden, run-length encoded into a few KB of the browser's `localStorage`. Each save also updates the run's history
entry (date, % covered, duration, area). Runs under 1 % aren't kept, and the history keeps the last 30.

**Lining the grid up next time.** The coverage is stored in floor coordinates, together with which floor frame it was
painted in. With a room scan, that frame is the scan's floor plane. The headset keeps scene data as spatial anchors and
reports the floor plane at the same physical spot every session, so the grid lands where it was. Without a room scan,
the app creates its own **persistent spatial anchor** (`XRAnchor.requestPersistentHandle()`) at the manual floor's
origin the first time, stores its handle, and restores it (`XRSession.restorePersistentAnchor()`) on later visits; the
manual floor and its grid are placed relative to it. The manual floor height is saved relative to the anchor. A saved
run is offered as **Continue** only if it's less than 12 hours old, has some coverage, was painted in the same floor
frame, and the grid has exactly the same layout (a new room scan changes it).

**Drawing it.** The grid is one floor-sized quad with a two-channel texture (passes, counts), one texel per cell. The
texture is uploaded only on frames where a cell changed, at most about 80 KB for a 10 × 10 m room. A small shader
turns it into colour: soft green after one pass, deep green after three, and pulsing orange on uncovered cells when
"missed spots" is on. Bilinear filtering softens the cell edges into strokes. There are no per-cell objects, so the
cost doesn't grow with room size.

## Using it

1. Open the app URL in Quest Browser. Pick which controller is on the vacuum and press **Enter mixed reality**. Your
   recent sessions are listed on that page.
2. **The menu** opens in front of you. Aim at it with the free-hand controller's laser and pull the **trigger** to press
   a button. **Y / B** opens and closes it. It stays where it is while you use it, and follows if you walk away.
3. **Calibrate** (once; it's remembered):
   1. Stand the vacuum still with its head flat on the floor, where the headset can see the vacuum's controller.
   2. Menu › **Calibrate head**. A cyan ring on the floor shows the point under the tip of your free-hand controller.
   3. Touch one end of the head with that tip and pull the trigger. A white ring marks it.
   4. Touch the other end and pull the trigger. The panel says **Calibrated ✓ head N cm wide** and the head width is
      set to what you measured.
4. Press **Start** and vacuum, or **Continue** to pick up a run from earlier (offered for 12 hours). The status panel
   above your free-hand controller shows **Covered N % of X m² · m:ss**.

Menu buttons: **Start / Pause / Resume** (or **Continue** / **Start new** when there's a saved run), **Reset coverage**
(tap twice to confirm; starts a new run), **Calibrate head**, **Missed spots** on/off, **Room outline** on/off (or **Run
Space Setup** without a room scan), **head width and depth** in 1 cm steps, **History**, **Close**.

Shortcuts on the free-hand controller:

| Button | Action |
| --- | --- |
| **Y / B** | Open / close the menu |
| **Trigger** | Press the menu button under the laser (during calibration: record a touch) |
| **X / A** | Missed spots on/off |
| **Thumbstick click** | Start (continues a saved run if there is one) / pause / resume |
| **Hold thumbstick down 1.5 s** | Reset coverage |

## Testing on the headset (milestone 4)

1. Check the bottom of the start page says **v0.4.0**, then enter mixed reality and press **Start**.
2. Vacuum part of the room. The panel shows the time ticking next to the %; pause (thumbstick click) and it stops.
3. Leave mixed reality (or take the headset off for a bit). Back on the start page, **Recent sessions** lists the run.
4. Enter again. The menu offers **Continue (N %)**: press it. The green should reappear exactly where you vacuumed, and
   the time carries on from where it was.
5. Menu › **History** lists your runs. **Reset coverage** or **Start new** begins a fresh run; the old one stays listed.

What you should see:
- After Continue, the painted areas line up with the real floor to within a few cm, even if you entered the session
  standing somewhere else in the room.
- Runs under 1 % don't appear in the history.

Things to report back:
- Does Continue line the coverage up with the floor? If not, how far off is it?
- Is the time about right (it doesn't count while paused)?
- Anything in the history that looks wrong (date, %, duration)?

## Troubleshooting
- **"Mixed reality not available"**: open the page in Quest Browser on the headset, not on your PC (or add `?emulate=1`
  on the PC).
- **"Floor: manual (spatial data not shared)"**: you declined the prompt. Reset it in Quest Browser's site settings and
  reload.
- **"Floor: manual (no room scan found)"**: run Space Setup (menu › **Run Space Setup**, or *Settings › Physical space*).
- **Marker freezes or turns grey under furniture**: Quest 3 tracks controllers with the headset cameras, so a controller
  pushed under a sofa can't be seen. Painting pauses while that happens ("controller out of view").
- **Panel says "vacuum lifted" while you're vacuuming**: uncalibrated, the controller is strapped more than 50 cm
  above the floor. Calibrate (the limit then applies to the head itself), or strap it lower.
- **Calibration says "The vacuum moved between the two touches"**: the vacuum controller moved more than 3 cm. Lean the
  vacuum against something, or hold the wand still with your vacuum hand while you touch with the other.
- **No "Continue" button**: the saved run is more than 12 hours old, had no coverage, or the room no longer matches
  (Space Setup was run again, or you're in a different room). Without a room scan it also needs the floor anchor, which
  shows as "· anchored" on the status panel.
- **Head rectangle is in the wrong place after switching controllers**: the calibration belongs to the controller it
  was made with. Calibrate again after changing which controller is on the vacuum.
