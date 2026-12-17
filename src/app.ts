import { Group, Matrix4, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { CONFIG } from './config';
import { RoomModel } from './room/room-model';
import type { Settings } from './settings';
import { VacuumTracker, type HeadFootprint } from './tracking/vacuum-tracker';
import { FloorDebugView } from './view/floor-debug-view';
import { HeadMarker } from './view/head-marker';
import { Hud, type HudLine } from './view/hud';
import { BUTTON, InputRoles } from './xr/input';
import { requestArSession, setBestFrameRate } from './xr/session';

/**
 * The mixed-reality app: owns the renderer and the XR session, and runs the
 * per-frame loop that ties input, room understanding, tracking and views together.
 *
 * Coordinate spaces:
 *  - reference space: WebXR "local-floor", what the renderer and poses use;
 *  - floor-local: the floor plane's own frame (see FloorFrame). Everything that
 *    lies on the floor is built in floor-local space under `floorGroup`.
 */
export class App {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(70, 1, 0.01, 50); // replaced by the XR camera
  /** Carries the floor-local → reference-space transform each frame. */
  private readonly floorGroup = new Group();

  private room = new RoomModel();
  private readonly input = new InputRoles();
  private readonly tracker = new VacuumTracker();
  private readonly floorView = new FloorDebugView();
  private readonly headMarker = new HeadMarker();
  private readonly hud = new Hud();
  private readonly fps = new FpsMeter();

  private session: XRSession | null = null;
  private roomCaptureRequested = false;
  private toast: { text: string; until: number } | null = null;
  private lastTime = 0;
  private footprint: HeadFootprint | null = null;

  private readonly viewer = new Matrix4();
  private readonly controllerOnFloor = new Vector3();

  /**
   * @param settings user settings (shared object; changes apply live)
   * @param options.emulated true when running in the desktop emulator
   * @param onSessionEnd called when the immersive session ends
   */
  constructor(
    private readonly settings: Settings,
    options: { emulated: boolean },
    private readonly onSessionEnd: () => void,
  ) {
    this.input.trustTrackingFlag = !options.emulated;
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setClearColor(0x000000, 0); // transparent → passthrough shows through
    this.renderer.xr.enabled = true;
    this.renderer.xr.setReferenceSpaceType('local-floor');
    this.renderer.domElement.id = 'xr-canvas';
    document.body.appendChild(this.renderer.domElement);

    this.floorGroup.matrixAutoUpdate = false;
    this.floorGroup.add(this.floorView.object, this.headMarker.object);
    this.scene.add(this.floorGroup, this.hud.object);
  }

  get running(): boolean {
    return this.session !== null;
  }

  /** Starts the immersive session. Call from a button click. */
  async start(): Promise<void> {
    const session = await requestArSession();
    this.session = session;
    this.room = new RoomModel();
    this.roomCaptureRequested = false;
    this.lastTime = 0;
    this.input.vacuumHand = this.settings.vacuumHand;

    session.addEventListener('end', () => {
      this.renderer.setAnimationLoop(null);
      this.session = null;
      this.onSessionEnd();
    });
    await this.renderer.xr.setSession(session);
    void setBestFrameRate(session);
    this.renderer.setAnimationLoop((time, frame) => this.onFrame(time, frame));
  }

  stop(): void {
    void this.session?.end();
  }

  private onFrame(time: number, frame: XRFrame | undefined): void {
    const session = this.session;
    const refSpace = this.renderer.xr.getReferenceSpace();
    if (!frame || !session || !refSpace) return;

    const dt = this.lastTime ? Math.min((time - this.lastTime) / 1000, 0.1) : 0;
    this.lastTime = time;
    this.fps.tick(time);

    // 1. Inputs and room understanding.
    this.input.update(session, frame, refSpace);
    this.room.update(frame, refSpace, time);
    this.handleButtons(dt);

    // 2. Floor-space content follows the floor frame.
    this.floorGroup.matrix.copy(this.room.floor.floorToRef);
    this.floorGroup.matrixWorldNeedsUpdate = true;
    this.floorView.sync(this.room);

    // 3. Vacuum head footprint.
    const vacuum = this.input.vacuum;
    this.footprint = this.tracker.update(vacuum.pose, vacuum.tracked, this.room.floor, {
      width: this.settings.headWidth,
      depth: this.settings.headDepth,
    });
    const controllerOnFloor = vacuum.pose
      ? this.room.floor.pointToFloor(this.controllerOnFloor.setFromMatrixPosition(vacuum.pose), this.controllerOnFloor)
      : null;
    this.headMarker.update(this.footprint, controllerOnFloor);

    // 4. Status panel.
    const viewerPose = frame.getViewerPose(refSpace);
    if (viewerPose) this.viewer.fromArray(viewerPose.transform.matrix);
    this.hud.place(this.input.menu.pose, this.viewer);
    this.hud.setLines(this.statusLines());

    this.renderer.render(this.scene, this.camera);
  }

  /** Buttons on the menu-hand controller (the one not on the vacuum). */
  private handleButtons(dt: number): void {
    const menu = this.input.menu;
    const noScan = this.room.source !== 'scene';

    if (menu.justPressed(BUTTON.primary) && noScan) this.requestRoomCapture();
    if (menu.justPressed(BUTTON.secondary)) this.floorView.object.visible = !this.floorView.object.visible;

    // Thumbstick up/down adjusts the manual floor height (forward is negative y).
    if (noScan && Math.abs(menu.thumbstick.y) > 0.4) {
      this.room.adjustManualHeight(-menu.thumbstick.y * CONFIG.manualFloorSpeed * dt);
    }
  }

  /** Launches the headset's Space Setup from inside the session (once per session). */
  private requestRoomCapture(): void {
    const session = this.session;
    if (!session?.initiateRoomCapture || this.roomCaptureRequested) {
      this.showToast('Run Space Setup from Settings › Physical space, then restart.');
      return;
    }
    this.roomCaptureRequested = true;
    session.initiateRoomCapture().catch((err: unknown) => {
      console.warn('initiateRoomCapture failed', err);
      this.showToast('Space Setup could not start here.');
    });
  }

  private showToast(text: string): void {
    this.toast = { text, until: performance.now() + 6000 };
  }

  private statusLines(): HudLine[] {
    const menu = this.input.menu;
    const vacuum = this.input.vacuum;
    const lines: HudLine[] = [{ text: 'Vacuum Coverage · milestone 1', bold: true, color: '#7fe3ff' }];

    // Floor / room.
    const room = this.room;
    if (room.source === 'scene') {
      const size = room.boundarySize;
      const dims = size ? `${size.width.toFixed(1)} × ${size.depth.toFixed(1)} m` : 'no outline';
      lines.push({ text: `Floor: room scan ✓  ${dims} · ${room.obstacles.length} furniture`, color: '#9df5a8' });
    } else if (room.source === 'searching') {
      lines.push({ text: 'Floor: looking for your room scan…', color: '#ffd27a' });
    } else {
      const why = room.planeDetectionGranted ? 'no room scan found' : 'spatial data not shared';
      lines.push({ text: `Floor: manual (${why}) ${formatCm(room.manualHeight, true)}`, color: '#ffb36b' });
      lines.push({ text: `${menu.primaryName}: run Space Setup · stick ↕: floor height`, color: '#e8eef5' });
    }

    // Vacuum controller.
    const hand = this.settings.vacuumHand === 'left' ? 'LEFT' : 'RIGHT';
    if (!vacuum.source) {
      lines.push({ text: `Vacuum controller (${hand}): not connected`, color: '#ff8a8a' });
    } else if (!vacuum.tracked) {
      lines.push({ text: `Vacuum controller (${hand}): out of camera view`, color: '#ffd27a' });
    } else if (this.footprint) {
      lines.push({ text: `Vacuum (${hand}): ${formatCm(this.footprint.heightAboveFloor)} above floor`, color: '#9df5a8' });
    }

    const overlays = this.floorView.object.visible ? 'hide' : 'show';
    lines.push({ text: `${menu.secondaryName}: ${overlays} room outline · ${this.fps.value} fps`, color: '#aab4c0' });

    if (this.toast && performance.now() < this.toast.until) lines.push({ text: this.toast.text, color: '#ffd27a' });
    return lines;
  }

  /** Snapshot for automated tests and console debugging (window.__vc.debugState). */
  get debugState() {
    const fp = this.footprint;
    const centerRef = fp ? new Vector3(fp.center.x, 0, fp.center.z).applyMatrix4(this.room.floor.floorToRef) : null;
    return {
      running: this.running,
      floorSource: this.room.source,
      planeDetectionGranted: this.room.planeDetectionGranted,
      boundarySize: this.room.boundarySize,
      obstacles: this.room.obstacles.map((o) => ({ label: o.label, source: o.source, points: o.footprint.length })),
      footprint: fp,
      footprintCenterRef: centerRef ? { x: centerRef.x, y: centerRef.y, z: centerRef.z } : null,
      vacuumTracked: this.input.vacuum.tracked,
      vacuumGripRef: this.input.vacuum.pose ? new Vector3().setFromMatrixPosition(this.input.vacuum.pose) : null,
      fps: this.fps.value,
    };
  }
}

/** Frames per second, averaged over one-second windows. */
class FpsMeter {
  value = 0;
  private frames = 0;
  private windowStart = 0;

  tick(timeMs: number): void {
    if (!this.windowStart) this.windowStart = timeMs;
    this.frames++;
    if (timeMs - this.windowStart >= 1000) {
      this.value = Math.round((this.frames * 1000) / (timeMs - this.windowStart));
      this.frames = 0;
      this.windowStart = timeMs;
    }
  }
}

function formatCm(metres: number, signed = false): string {
  const cm = Math.round(metres * 100);
  return `${signed && cm > 0 ? '+' : ''}${cm} cm`;
}
