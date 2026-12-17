/**
 * Desktop testing: replaces the browser's WebXR with Meta's Immersive Web
 * Emulation Runtime (IWER), emulating a Quest 3 in a synthetic room with
 * floor, walls and labelled furniture. Only loaded when the page is opened
 * with ?emulate=1, so it never runs on the headset.
 *
 * URL parameters:
 *   emulate=1           turn the emulator on
 *   room=<id>           sunlit_living_room (default), bedroom, kitchen, home_office, ...
 *                       or "none" for no room scan (tests the manual-floor fallback)
 *   devui=0             hide the on-screen emulator controls (automated tests)
 */
export interface EmulatorOptions {
  room: string;
  devUI: boolean;
}

export async function installEmulator(options: EmulatorOptions): Promise<void> {
  const [{ XRDevice, metaQuest3 }, { SyntheticEnvironmentModule }] = await Promise.all([
    import('iwer'),
    import('@iwer/sem'),
  ]);

  const device = new XRDevice(metaQuest3);
  // Chrome has its own navigator.xr; force the emulated one in its place.
  device.installRuntime({ forceInstall: true });
  const withRoom = options.room !== 'none';
  if (withRoom) device.installSEM(SyntheticEnvironmentModule);
  if (options.devUI) {
    const { DevUI } = await import('@iwer/devui');
    device.installDevUI(DevUI);
  }
  if (withRoom) await device.sem!.loadDefaultEnvironment(options.room);

  // A useful starting pose: standing, looking down at the floor ahead, with the
  // right ("vacuum") controller near the floor and the left one held up.
  device.position.set(0, 1.6, 0.3);
  const pitch = -0.6; // radians, looking down
  device.quaternion.set(Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2));
  device.controllers.right?.position.set(0.15, 0.12, -0.55);
  device.controllers.left?.position.set(-0.22, 1.15, -0.1);

  // Exposed for the automated smoke test (tests/e2e/smoke.cjs).
  (window as unknown as { __xrDevice: unknown }).__xrDevice = device;
}

