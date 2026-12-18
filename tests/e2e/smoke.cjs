/**
 * End-to-end smoke test in Meta's Quest 3 emulator (IWER + synthetic room).
 *
 * Starts the Vite dev server, opens the app with ?emulate=1, enters the
 * mixed-reality session and drives the emulated controllers:
 *  - milestone 1: floor + furniture detected, head lands straight below the controller;
 *  - milestone 2: vacuuming lanes paints the floor without gaps, overlaps count
 *    2 passes, furniture doesn't count, lift/pause stop painting, reset works;
 *  - milestone 3: the menu is operated with the laser, two-touch calibration
 *    puts the head where it was touched and follows the vacuum, settings persist;
 *  - milestone 4: the run timer, continuing a run after reloading, history,
 *    "Start new";
 *  - no room scan: manual floor fallback on a persistent anchor that brings the
 *    coverage back to the same place.
 * Screenshots go to test-results/.
 *
 * Needs Playwright with Chromium (`npm i -D playwright && npx playwright install chromium`
 * on your own machine). Run: npm run test:e2e   (optionally ROOM=bedroom)
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const PORT = 5174;
const ROOM = process.env.ROOM || 'sunlit_living_room';
const OUT = path.join(__dirname, '..', '..', 'test-results');
const TOL = 0.01; // 1 cm

async function startServer() {
  const root = path.join(__dirname, '..', '..');
  // Run Vite's own script (not via npx) so server.kill() really stops it.
  const server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--port', String(PORT), '--strictPort'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Vite did not start')), 30000);
    server.stdout.on('data', (d) => {
      if (String(d).includes('Local:')) {
        clearTimeout(timer);
        resolve();
      }
    });
    server.on('exit', (code) => reject(new Error(`Vite exited with ${code}`)));
  });
  return server;
}

function check(cond, message) {
  if (!cond) throw new Error(`FAILED: ${message}`);
  console.log(`  ok  ${message}`);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await startServer();
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  let failed = false;
  try {
    let page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`http://localhost:${PORT}/?emulate=1&devui=0&autostart=1&room=${ROOM}`);
    await page.waitForFunction(() => window.__vc?.debugState.floorSource === 'scene', null, { timeout: 30000 });
    const state = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__vc.debugState)));

    console.log(`Room: ${ROOM}`);
    let s = await state();
    check(s.running, 'session is running');
    check(s.vacuumTracked, 'vacuum controller counts as tracked');
    check(s.boundarySize && s.boundarySize.width > 1, `floor outline found (${s.boundarySize.width.toFixed(1)} × ${s.boundarySize.depth.toFixed(1)} m)`);
    check(s.obstacles.length > 0, `furniture found: ${s.obstacles.map((o) => o.label).join(', ')}`);

    // Move the vacuum controller to a few spots and heights; the head centre
    // must land on the floor (y = 0 in these rooms) straight below it.
    const spots = [
      [0.15, 0.12, -0.55],
      [-0.4, 0.3, -0.9],
      [0.6, 0.05, -0.3],
    ];
    for (const [x, y, z] of spots) {
      await page.evaluate(([x, y, z]) => window.__xrDevice.controllers.right.position.set(x, y, z), [x, y, z]);
      await page.waitForTimeout(150);
      s = await state();
      // The grip point sits a few cm from the controller origin (as on a real
      // Touch controller); the head must be straight below the grip point.
      const g = s.vacuumGripRef;
      const c = s.footprintCenterRef;
      const fmt = (v) => `(${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)})`;
      check(
        c && Math.abs(c.x - g.x) < TOL && Math.abs(c.z - g.z) < TOL && Math.abs(c.y) < TOL,
        `grip at ${fmt(g)} → head on floor at ${fmt(c)}`,
      );
      check(Math.abs(s.footprint.heightAboveFloor - g.y) < TOL, `height above floor ${(s.footprint.heightAboveFloor * 100).toFixed(0)} cm`);
    }

    // Turning the controller 45° about the vertical must turn the footprint 45°.
    // (Compare angles: the Touch grip itself sits ~7° off the controller body;
    // milestone 3's calibration absorbs that kind of offset.)
    const yawTo = async (deg) => {
      await page.evaluate((deg) => {
        const a = (deg * Math.PI) / 360; // half-angle
        window.__xrDevice.controllers.right.quaternion.set(0, Math.sin(a), 0, Math.cos(a));
        window.__xrDevice.controllers.right.position.set(0.15, 0.12, -0.55);
      }, deg);
      await page.waitForTimeout(150);
      const ax = (await state()).footprint.widthAxis;
      return (Math.atan2(-ax.z, ax.x) * 180) / Math.PI;
    };
    const before = await yawTo(0);
    const after = await yawTo(45);
    check(Math.abs(after - before - 45) < 1, `footprint turns with the controller (${before.toFixed(1)}° → ${after.toFixed(1)}°)`);

    await page.screenshot({ path: path.join(OUT, `m1-${ROOM}.png`) });
    // Look further down/back to see more of the floor outline and furniture.
    await page.evaluate(() => {
      const d = window.__xrDevice;
      d.position.set(0, 2.6, 1.6);
      const p = -0.75;
      d.quaternion.set(Math.sin(p / 2), 0, 0, Math.cos(p / 2));
    });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(OUT, `m1-${ROOM}-overview.png`) });

    const waitFrames = async (n = 2) => {
      const target = (await page.evaluate(() => window.__vc.frame)) + n;
      await page.waitForFunction((t) => window.__vc.frame >= t, target, { timeout: 15000, polling: 20 });
    };
    const moveVacuum = async (x, y, z, frames = 1) => {
      await page.evaluate(([x, y, z]) => window.__xrDevice.controllers.right.position.set(x, y, z), [x, y, z]);
      await waitFrames(frames);
    };
    const setButton = (id, value) => page.evaluate(([id, v]) => window.__xrDevice.controllers.left.updateButtonValue(id, v), [id, value]);
    // A short press, done inside the page: press, let one app frame see it, release.
    // (The emulator renders at only a few fps here. Doing this with separate
    // round trips can stretch a click past 1.5 s, which counts as a hold.)
    const click = (id) =>
      page.evaluate(async (id) => {
        const c = window.__xrDevice.controllers.left;
        const f0 = window.__vc.frame;
        c.updateButtonValue(id, 1);
        await new Promise((resolve) => {
          const t = setInterval(() => window.__vc.frame > f0 && (clearInterval(t), resolve()), 2);
        });
        c.updateButtonValue(id, 0);
        const f1 = window.__vc.frame;
        await new Promise((resolve) => {
          const t = setInterval(() => window.__vc.frame > f1 && (clearInterval(t), resolve()), 2);
        });
      }, id);
    const covered = async () => (await state()).coverage.coveredCells;
    const cellAt = (x, z) => page.evaluate(([x, z]) => window.__vc.debugCellAtRef(x, z), [x, z]);


    // Aims the menu-hand (left) controller's laser at a point. In the emulator the
    // target ray starts at the controller and points along its -z.
    const aimLeft = (from, to) =>
      page.evaluate(
        ([f, t]) => {
          let bx = t.x - f.x, by = t.y - f.y, bz = t.z - f.z;
          const len = Math.hypot(bx, by, bz);
          bx /= len; by /= len; bz /= len;
          // Rotation taking (0, 0, -1) onto b: axis (0,0,-1) × b = (by, -bx, 0), w = 1 + (0,0,-1)·b.
          let q = [by, -bx, 0, 1 - bz];
          const n = Math.hypot(...q);
          q = q.map((v) => v / n);
          const c = window.__xrDevice.controllers.left;
          c.position.set(f.x, f.y, f.z);
          c.quaternion.set(q[0], q[1], q[2], q[3]);
        },
        [from, to],
      );
    const menuInfo = () => page.evaluate(() => JSON.parse(JSON.stringify(window.__vc.debugMenu())));
    /** Points the laser at a menu button (from 35 cm in front of it) and pulls the trigger. */
    const menuClick = async (id) => {
      const m = await menuInfo();
      const b = m.buttons.find((x) => x.id === id);
      if (!m.open || !b) throw new Error(`menu button ${id} not available (menu open: ${m.open})`);
      const [qx, qy, qz, qw] = m.quaternion;
      // Panel normal = panel +z rotated by its quaternion.
      const nx = 2 * (qx * qz + qw * qy), ny = 2 * (qy * qz - qw * qx), nz = 1 - 2 * (qx * qx + qy * qy);
      const from = { x: b.center.x + nx * 0.35 - 0.05, y: b.center.y + ny * 0.35 - 0.12, z: b.center.z + nz * 0.35 };
      await aimLeft(from, b.center);
      await waitFrames(2);
      await click('trigger');
    };
    /** Touches a point with the left controller's tip, pointing down (away from the menu), and pulls the trigger. */
    const touchWithTip = async (p) => {
      await page.evaluate((p) => {
        const c = window.__xrDevice.controllers.left;
        c.position.set(p.x, p.y, p.z);
        c.quaternion.set(-Math.SQRT1_2, 0, 0, Math.SQRT1_2); // -z (the ray) points down
      }, p);
      await waitFrames(2);
      await click('trigger');
    };
    const lookFrom = async (pos, pitch, yaw = 0) => {
      await page.evaluate(
        ([p, pitch, yaw]) => {
          const d = window.__xrDevice;
          d.position.set(p[0], p[1], p[2]);
          // yaw about y, then pitch about x
          const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
          d.quaternion.set(cy * sp, sy * cp, -sy * sp, cy * cp);
        },
        [pos, pitch, yaw],
      );
      await waitFrames(3);
    };

    // ---------------- Milestone 3 (part 1): the menu and Start ----------------
    console.log('Menu:');
    s = await state();
    check(s.menuOpen, 'the menu opens when the session starts');
    check(!s.started && s.paintState === 'paused', 'painting waits for Start');
    await moveVacuum(0.1, 0.1, -0.7, 2);
    await moveVacuum(0.1, 0.1, -1.0, 2);
    check((await covered()) === 0, 'nothing is painted before Start');
    await menuClick('startPause');
    s = await state();
    check(s.started && !s.menuOpen && s.paintState === 'painting', 'laser + trigger on "Start" starts painting and closes the menu');

    // ---------------- Milestone 2: coverage painting ----------------
    console.log('Coverage painting:');
    // Start from a clean slate: hold the thumbstick down to reset.
    await page.evaluate(() => window.__xrDevice.controllers.right.quaternion.set(0, 0, 0, 1));
    await moveVacuum(0, 0.8, -0.3, 2); // lifted: no painting
    check((await state()).paintState === 'lifted', 'vacuum held 80 cm up counts as lifted (no painting)');
    await setButton('thumbstick', 1);
    await page.waitForTimeout(2200);
    await setButton('thumbstick', 0);
    await waitFrames(2);
    s = await state();
    check(s.coverage.coveredCells === 0 && s.paintState !== 'paused', `holding the thumbstick resets coverage (grid ${s.coverage.cols} × ${s.coverage.rows} cells)`);

    // Vacuum four 1 m lanes, 20 cm apart (the head is 25 cm wide, so they overlap).
    // Moving 10 cm per frame also exercises the gap filling between frames.
    const centres = [];
    for (const x of [-0.4, -0.2, 0.0, 0.2]) {
      await moveVacuum(x, 0.8, -0.3, 2); // lift and carry to the lane start
      for (let z = -0.3; z >= -1.3 - 1e-9; z -= 0.1) {
        await moveVacuum(x, 0.08, z);
        centres.push((await state()).footprintCenterRef);
      }
    }
    await moveVacuum(0.2, 0.8, -1.3, 2);
    s = await state();
    const holes = [];
    for (const c of centres) {
      const cell = await cellAt(c.x, c.z);
      if (!cell || cell.passes < 1) holes.push(c);
    }
    check(holes.length === 0, `no gaps along the vacuumed lanes (${centres.length} points checked)`);
    check(s.coverage.coveredCells > 250, `lanes covered ${s.coverage.coveredCells} cells = ${(s.coverage.coveredCells * 0.0025).toFixed(2)} m² (${s.coverage.percent.toFixed(1)} % of the room)`);
    check(s.coverage.passHistogram[1] > 0, `overlaps between lanes count 2 passes (passes 1/2/3/4+: ${s.coverage.passHistogram.join('/')})`);

    await page.evaluate(() => {
      const d = window.__xrDevice;
      d.position.set(-0.1, 2.3, 0.5);
      const p = -1.05;
      d.quaternion.set(Math.sin(p / 2), 0, 0, Math.cos(p / 2));
    });
    await waitFrames(3);
    await page.screenshot({ path: path.join(OUT, `m2-${ROOM}-coverage.png`) });

    // Furniture: lower the vacuum onto the biggest piece; nothing may count.
    const big = s.obstacles.reduce((a, b) => (b.area > a.area ? b : a));
    const before2 = await covered();
    await moveVacuum(big.centerRef.x, 0.8, big.centerRef.z, 2);
    await moveVacuum(big.centerRef.x, 0.1, big.centerRef.z, 3);
    const under = await cellAt(big.centerRef.x, big.centerRef.z);
    check(under && !under.counts && (await covered()) === before2, `vacuum on the ${big.label} (${big.area.toFixed(1)} m²) adds no coverage`);
    await moveVacuum(big.centerRef.x, 0.8, big.centerRef.z, 2);

    // Pause / resume with a thumbstick click.
    await click('thumbstick');
    s = await state();
    check(s.paintState === 'paused', `thumbstick click pauses painting${s.paintState === 'paused' ? '' : ` (state ${s.paintState}, toast ${s.toast}, menu ${s.menuOpen}, ${s.fps} fps)`}`);
    const before3 = await covered();
    await moveVacuum(0.6, 0.08, -0.4, 2);
    await moveVacuum(0.6, 0.08, -0.9, 2);
    check((await covered()) === before3, 'nothing is painted while paused');
    await click('thumbstick');
    await waitFrames(2);
    s = await state();
    check(s.paintState === 'painting', `second click resumes painting (state: ${s.paintState}, ${s.fps} fps, covered ${s.coverage.coveredCells})`);
    await moveVacuum(0.6, 0.8, -0.9, 2);

    // Show missed spots (X on the left controller).
    await click('x-button');
    check((await state()).coverage.showMissed, 'X toggles "show missed spots"');
    await page.screenshot({ path: path.join(OUT, `m2-${ROOM}-missed.png`) });


    // ---------------- Milestone 3 (part 2): menu buttons and calibration ----------------
    console.log('Menu buttons:');
    await lookFrom([0, 1.6, 0.3], -0.35);
    await click('y-button');
    check((await state()).menuOpen, 'Y opens the menu');
    const head = async () => (await state()).head;
    await menuClick('widthPlus');
    await menuClick('widthPlus');
    await menuClick('depthMinus');
    let hd = await head();
    check(Math.abs(hd.width - 0.27) < 1e-6 && Math.abs(hd.depth - 0.07) < 1e-6, `head size buttons step 1 cm (now ${Math.round(hd.width * 100)} × ${Math.round(hd.depth * 100)} cm)`);
    await menuClick('widthMinus');
    await menuClick('widthMinus');
    await menuClick('depthPlus');
    hd = await head();
    check(Math.abs(hd.width - 0.25) < 1e-6 && Math.abs(hd.depth - 0.08) < 1e-6, 'and back to 25 × 8 cm');

    await menuClick('toggleMissed');
    check(!(await state()).coverage.showMissed, '"Missed spots" button toggles them off');

    const coveredBefore = await covered();
    await menuClick('reset');
    let m = await menuInfo();
    check((await covered()) === coveredBefore && m.buttons.find((b) => b.id === 'reset').label === 'Tap again to reset', 'first tap on Reset only asks for confirmation');
    // Hover over the armed button for the menu screenshot.
    const resetBtn = m.buttons.find((b) => b.id === 'reset');
    await aimLeft({ x: resetBtn.center.x - 0.05, y: resetBtn.center.y - 0.15, z: resetBtn.center.z + 0.33 }, resetBtn.center);
    await waitFrames(3);
    await page.screenshot({ path: path.join(OUT, `m3-${ROOM}-menu.png`) });
    // (A software-rendered screenshot can take longer than the 4 s confirm window.)
    await page.waitForFunction(() => window.__vc.debugMenu().buttons.find((b) => b.id === 'reset').label === 'Reset coverage', null, { timeout: 10000 });
    // Tap twice in quick succession (the emulator renders at only a few fps here,
    // so re-aiming between taps could outlast the confirm window).
    await menuClick('reset');
    await click('trigger');
    check((await covered()) === 0 && coveredBefore > 0, `second tap resets coverage (${coveredBefore} → 0 cells)`);

    console.log('Calibration:');
    // The vacuum: controller strapped to the wand 60 cm up, wand leaning back 45° and turned 20°.
    const wand = { pos: { x: 0.25, y: 0.6, z: -0.95 }, yaw: 0.35, pitch: -0.8 };
    const wandQuat = (yaw, pitch) => {
      const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
      return [cy * sp, sy * cp, -sy * sp, cy * cp];
    };
    const placeVacuum = (pos, q) =>
      page.evaluate(
        ([p, q]) => {
          const c = window.__xrDevice.controllers.right;
          c.position.set(p.x, p.y, p.z);
          c.quaternion.set(q[0], q[1], q[2], q[3]);
        },
        [pos, q],
      );
    await placeVacuum(wand.pos, wandQuat(wand.yaw, wand.pitch));
    await menuClick('calibrate');
    s = await state();
    check(s.calibration && s.calibration.step === 'first' && s.paintState === 'paused', 'Calibrate shows step 1 and stops painting');

    // Error path: two touches 2 cm apart.
    await touchWithTip({ x: 0.1, y: 0.01, z: -0.5 });
    check((await state()).calibration.step === 'second', 'first touch moves on to step 2');
    await touchWithTip({ x: 0.12, y: 0.01, z: -0.5 });
    s = await state();
    check(s.calibration.step === 'first' && /apart/.test(s.calibration.message), `implausible touches start over with a reason ("${s.calibration.message}")`);

    // The head lies on the floor in front of the wand, a little skewed: ends A and B.
    const A = { x: 0.12, y: 0.012, z: -0.52 };
    const B = { x: 0.39, y: 0.012, z: -0.62 };
    await touchWithTip(A);
    await lookFrom([0.3, 1.45, 0.05], -0.75);
    await page.screenshot({ path: path.join(OUT, `m3-${ROOM}-calibrating.png`) });
    await touchWithTip(B);
    s = await state();
    const mid = { x: (A.x + B.x) / 2, z: (A.z + B.z) / 2 };
    const ab = Math.hypot(B.x - A.x, B.z - A.z);
    check(s.calibrated && !s.calibration, `second touch finishes the calibration ("${s.toast}")`);
    check(Math.abs(s.head.width - Math.round(ab * 100) / 100) < 1e-6, `head width measured as ${Math.round(s.head.width * 100)} cm`);
    let c = s.footprintCenterRef;
    check(Math.hypot(c.x - mid.x, c.z - mid.z) < TOL && Math.abs(c.y) < TOL, `head centre lands between the two touches (off by ${(Math.hypot(c.x - mid.x, c.z - mid.z) * 1000).toFixed(1)} mm)`);
    const abDir = { x: (B.x - A.x) / ab, z: (B.z - A.z) / ab };
    let ax = s.footprintAxisRef;
    check(Math.abs(ax.x * abDir.x + ax.z * abDir.z) > 0.999, 'head width axis runs from one touched end to the other');
    check(Math.abs(s.footprint.heightAboveFloor) < TOL && s.paintState === 'painting', 'head sits on the floor and painting resumes');

    // Turn the vacuum 90° about the vertical through its controller: the head must swing round with it.
    await placeVacuum(wand.pos, wandQuat(wand.yaw + Math.PI / 2, wand.pitch));
    await waitFrames(2);
    s = await state();
    // Rotating (dx, dz) by +90° about +y gives (dz, -dx).
    const dx = mid.x - wand.pos.x, dz = mid.z - wand.pos.z;
    const expected = { x: wand.pos.x + dz, z: wand.pos.z - dx };
    c = s.footprintCenterRef;
    ax = s.footprintAxisRef;
    check(Math.hypot(c.x - expected.x, c.z - expected.z) < TOL, 'head follows when the vacuum turns 90°');
    check(Math.abs(ax.x * abDir.z - ax.z * abDir.x) > 0.999, 'and its width axis turns 90° too');

    // Lift detection now uses the calibrated head height (15 cm).
    await placeVacuum({ ...wand.pos, y: wand.pos.y + 0.2 }, wandQuat(wand.yaw, wand.pitch));
    await waitFrames(2);
    check((await state()).paintState === 'lifted', 'head 20 cm off the floor counts as lifted');
    await placeVacuum({ ...wand.pos, y: wand.pos.y + 0.1 }, wandQuat(wand.yaw, wand.pitch));
    await waitFrames(2);
    check((await state()).paintState === 'painting', 'head 10 cm up (bumping over a rug) still paints');

    // The menu stays open after calibrating (showing the result); Cancel leaves the calibration alone.
    check((await state()).menuOpen, 'menu stays open after calibrating, showing the result');
    await menuClick('calibrate');
    await menuClick('cancelCalibration');
    s = await state();
    check(!s.calibration && s.calibrated && s.paintState !== 'paused', 'Cancel ends calibration and resumes as before');
    await menuClick('close');
    check(!(await state()).menuOpen, '"Close menu" closes it');

    // The calibration and head size survive a reload.
    const saved = await state(); // (the run is saved as the page goes away)
    await page.reload();
    await page.waitForFunction(() => window.__vc?.debugState.floorSource === 'scene', null, { timeout: 30000 });
    s = await state();
    check(s.calibrated && Math.abs(s.head.width - Math.round(ab * 100) / 100) < 1e-6, 'calibration is remembered after reloading');

    // ---------------- Milestone 4: stats and persistence ----------------
    console.log('Stats and persistence:');
    // After a reload the emulated controllers are back at their start poses; hold
    // the (calibrated) vacuum up in the air so nothing paints until we put it down.
    const liftVacuum = async () => {
      await placeVacuum({ ...wand.pos, y: wand.pos.y + 1 }, wandQuat(wand.yaw, wand.pitch));
      await waitFrames(2);
    };
    const reloadAndWait = async (source = 'scene') => {
      await page.reload();
      await page.waitForFunction((src) => window.__vc?.debugState.floorSource === src, source, { timeout: 30000 });
      if (source === 'scene') await liftVacuum();
      await waitFrames(3);
    };
    await liftVacuum();
    s = await state();
    check(!s.run && s.resumable && Math.abs(s.resumable.percent - saved.coverage.percent) < 0.2, `after reloading, the run can be continued (${s.resumable && s.resumable.percent.toFixed(2)} % covered)`);
    m = await menuInfo();
    check(m.buttons.some((b) => b.id === 'continue') && m.buttons.some((b) => b.id === 'startNew'), 'menu offers "Continue" and "Start new"');
    const rows = await page.evaluate(() => [...document.querySelectorAll('#history tbody tr')].map((tr) => tr.textContent));
    check(rows.length >= 1, `start page lists recent sessions (${rows.length}: "${rows[0]}")`);

    await menuClick('continue');
    s = await state();
    check(
      s.run && s.run.id === saved.run.id && s.coverage.coveredCells === saved.coverage.coveredCells,
      `"Continue" brings back the same run and its ${s.coverage.coveredCells} covered cells (saved: ${saved.coverage.coveredCells}, same id: ${s.run && s.run.id === saved.run.id})`,
    );
    check(s.run.activeSeconds >= saved.run.activeSeconds - 0.01, `and its time so far (${s.run.activeSeconds.toFixed(1)} s)`);

    // The timer runs while vacuuming and stops while paused.
    await placeVacuum(wand.pos, wandQuat(wand.yaw, wand.pitch)); // head back on the floor
    let t0 = (await state()).run.activeSeconds;
    await page.waitForTimeout(2000);
    let t1 = (await state()).run.activeSeconds;
    check(t1 - t0 > 0.8, `timer runs while vacuuming (+${(t1 - t0).toFixed(1)} s in 2 s)`);
    await click('thumbstick');
    t0 = (await state()).run.activeSeconds;
    await page.waitForTimeout(1500);
    t1 = (await state()).run.activeSeconds;
    check((await state()).paintState === 'paused' && Math.abs(t1 - t0) < 0.01, 'timer stops while paused');
    await click('thumbstick');

    // Paint a lane (moving the whole vacuum), then reload: it must come back on the same cells.
    const lane = [];
    for (let dz = 0; dz >= -0.6 - 1e-9; dz -= 0.1) {
      await placeVacuum({ x: wand.pos.x - 0.6, y: wand.pos.y, z: wand.pos.z + dz }, wandQuat(wand.yaw, wand.pitch));
      await waitFrames(1);
      lane.push((await state()).footprintCenterRef);
    }
    const runId = (await state()).run.id;
    const coveredNow = await covered();
    await reloadAndWait();
    await click('thumbstick'); // with a saved run, the shortcut continues it
    s = await state();
    let laneCells = 0;
    for (const p of lane) if ((await cellAt(p.x, p.z))?.passes > 0) laneCells++;
    check(s.run.id === runId && s.coverage.coveredCells >= coveredNow && laneCells === lane.length, `continued run has the painted lane on the same floor cells (${laneCells}/${lane.length})`);

    await click('y-button');
    await menuClick('showHistory');
    check((await state()).menuPage === 'history', '"History" shows past runs');
    await lookFrom([0, 1.6, 0.3], -0.35);
    await click('y-button'); // reopen in front of the new view for the screenshot
    await click('y-button');
    await menuClick('showHistory');
    await page.screenshot({ path: path.join(OUT, `m4-${ROOM}-history.png`) });
    await menuClick('back');
    check((await state()).menuPage === 'main', '"Back" returns to the menu');

    // "Start new": a fresh run; the old one stays in the history.
    const historyBefore = (await state()).historyCount;
    await reloadAndWait();
    await menuClick('startNew');
    s = await state();
    check(s.run && s.run.id !== runId && s.coverage.coveredCells === 0 && s.historyCount >= historyBefore, `"Start new" starts from zero and keeps the history (${s.historyCount} runs)`);
    const hist = await page.evaluate(() => JSON.parse(localStorage.getItem('vacuum-coverage.history.v1')));
    const old = hist.find((e) => e.id === runId);
    check(old && old.percent > 0 && old.durationSeconds > 0, `history entry: ${old && old.percent.toFixed(1)} % in ${old && old.durationSeconds.toFixed(0)} s`);

    // Without a room scan the app falls back to a manual floor (adjustable with the
    // thumbstick), pinned to the room with a persistent spatial anchor.
    console.log('No room scan:');
    await page.close(); // stop the first session so the two don't share the CPU
    page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://localhost:${PORT}/?emulate=1&devui=0&autostart=1&room=none`);
    await page.waitForFunction(() => window.__vc?.debugState.floorSource === 'manual', null, { timeout: 15000 });
    check(true, 'falls back to a manual floor after waiting for a scan');
    await page.waitForFunction(() => window.__vc.debugState.floorAnchor.state === 'ready' && window.__vc.debugState.floorAnchor.uuid, null, { timeout: 15000 });
    s = await state();
    const uuid = s.floorAnchor.uuid;
    check(s.frameKey === `anchor:${uuid}`, 'creates a persistent spatial anchor for the manual floor');
    // Push the stick forward until the floor has risen 2 cm (its speed depends on the frame rate here).
    await page.evaluate(() => window.__xrDevice.controllers.left.updateAxes('thumbstick', 0, -1));
    await page.waitForFunction(() => window.__vc.debugState.footprintCenterRef.y > 0.02, null, { timeout: 20000 });
    await page.evaluate(() => window.__xrDevice.controllers.left.updateAxes('thumbstick', 0, 0));
    await waitFrames(2);
    s = await state();
    const h = s.footprintCenterRef.y;
    check(h > 0.02 && h < 0.1, `thumbstick raises the manual floor (now ${(h * 100).toFixed(0)} cm)`);
    check((await menuInfo()).buttons.some((b) => b.id === 'spaceSetup'), 'menu offers "Run Space Setup" without a room scan');

    await click('thumbstick'); // Start
    for (let z = -0.6; z >= -1.2 - 1e-9; z -= 0.1) await moveVacuum(-0.4, 0.1, z);
    const P = (await state()).footprintCenterRef;
    await moveVacuum(-0.4, 0.1, -0.9, 2);
    const spot = (await state()).footprintCenterRef;
    check((await cellAt(spot.x, spot.z))?.passes > 0, 'paints on the manual floor');
    const manualHeight = (await state()).manualHeight;

    await reloadAndWait('manual');
    await page.waitForFunction(() => window.__vc.debugState.floorAnchor.state === 'ready', null, { timeout: 15000 });
    s = await state();
    check(s.floorAnchor.uuid === uuid && Math.abs(s.manualHeight - manualHeight) < 0.002, 'next visit restores the same anchor and floor height');
    check(s.resumable && s.resumable.percent > 0, 'and offers to continue the run');

    // Simulate the room's origin being somewhere else next time: move the stored
    // anchor 1 m along x. The floor frame, and the coverage with it, must follow.
    await page.evaluate((uuid) => {
      const key = '@immersive-web-emulation-runtime/persistent-anchors';
      const all = JSON.parse(localStorage.getItem(key));
      all[uuid][12] += 1;
      localStorage.setItem(key, JSON.stringify(all));
    }, uuid);
    await reloadAndWait('manual');
    await page.waitForFunction(() => window.__vc.debugState.floorAnchor.state === 'ready', null, { timeout: 15000 });
    await click('thumbstick'); // continue
    const moved = await cellAt(spot.x + 1, spot.z);
    const stale = await cellAt(spot.x, spot.z);
    check(moved?.passes > 0 && !(stale?.passes > 0), 'coverage follows the anchor to where it is now (1 m over)');
    check(Math.abs(P.y - (await state()).footprintCenterRef.y) < 0.002, 'floor height still applies');

    check(errors.length === 0, `no page errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
    console.log(`Screenshots in ${OUT}`);
  } catch (err) {
    failed = true;
    console.error(err.message);
  } finally {
    await browser.close();
    server.kill();
  }
  process.exit(failed ? 1 : 0);
})();
