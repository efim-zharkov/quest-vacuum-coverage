/**
 * End-to-end smoke test in Meta's Quest 3 emulator (IWER + synthetic room).
 *
 * Starts the Vite dev server, opens the app with ?emulate=1, enters the
 * mixed-reality session and drives the emulated controllers:
 *  - milestone 1: floor + furniture detected, head lands straight below the controller;
 *  - milestone 2: vacuuming lanes paints the floor without gaps, overlaps count
 *    2 passes, furniture doesn't count, lift/pause stop painting, reset works;
 *  - no room scan: manual floor fallback.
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
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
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

    // ---------------- Milestone 2: coverage painting ----------------
    console.log('Coverage painting:');
    const waitFrames = async (n = 2) => {
      const target = (await state()).frame + n;
      await page.waitForFunction((t) => window.__vc.debugState.frame >= t, target, { timeout: 15000 });
    };
    const moveVacuum = async (x, y, z, frames = 1) => {
      await page.evaluate(([x, y, z]) => window.__xrDevice.controllers.right.position.set(x, y, z), [x, y, z]);
      await waitFrames(frames);
    };
    const setButton = (id, value) => page.evaluate(([id, v]) => window.__xrDevice.controllers.left.updateButtonValue(id, v), [id, value]);
    const click = async (id) => {
      await setButton(id, 1);
      await waitFrames(2);
      await setButton(id, 0);
      await waitFrames(2);
    };
    const covered = async () => (await state()).coverage.coveredCells;
    const cellAt = (x, z) => page.evaluate(([x, z]) => window.__vc.debugCellAtRef(x, z), [x, z]);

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
    check((await state()).paintState === 'paused', 'thumbstick click pauses painting');
    const before3 = await covered();
    await moveVacuum(0.6, 0.08, -0.4, 2);
    await moveVacuum(0.6, 0.08, -0.9, 2);
    check((await covered()) === before3, 'nothing is painted while paused');
    await click('thumbstick');
    await waitFrames(2);
    check((await state()).paintState === 'painting', 'second click resumes painting');
    await moveVacuum(0.6, 0.8, -0.9, 2);

    // Show missed spots (Y on the left controller).
    await click('y-button');
    check((await state()).coverage.showMissed, 'Y toggles "show missed spots"');
    await page.screenshot({ path: path.join(OUT, `m2-${ROOM}-missed.png`) });

    // Without a room scan the app must fall back to a manual floor that the
    // menu controller's thumbstick can raise/lower.
    console.log('No room scan:');
    const page2 = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page2.on('pageerror', (e) => errors.push(e.message));
    await page2.goto(`http://localhost:${PORT}/?emulate=1&devui=0&autostart=1&room=none`);
    await page2.waitForFunction(() => window.__vc?.debugState.floorSource === 'manual', null, { timeout: 15000 });
    check(true, 'falls back to a manual floor after waiting for a scan');
    await page2.evaluate(() => window.__xrDevice.controllers.left.updateAxes('thumbstick', 0, -1)); // push forward
    await page2.waitForTimeout(1000);
    await page2.evaluate(() => window.__xrDevice.controllers.left.updateAxes('thumbstick', 0, 0));
    const h = await page2.evaluate(() => window.__vc.debugState.footprintCenterRef.y);
    check(h > 0.02 && h < 0.08, `thumbstick raises the manual floor (now ${(h * 100).toFixed(0)} cm)`);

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
