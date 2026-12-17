/**
 * End-to-end smoke test in Meta's Quest 3 emulator (IWER + synthetic room).
 *
 * Starts the Vite dev server, opens the app with ?emulate=1, enters the
 * mixed-reality session, moves the emulated "vacuum" controller around and
 * checks that the head marker lands on the floor straight below it.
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
