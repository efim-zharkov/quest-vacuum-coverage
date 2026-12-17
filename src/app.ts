import { Group, Matrix4, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { CONFIG } from './config';
import { CoverageGrid } from './coverage/coverage-grid';
import { CoveragePainter, type PaintState } from './coverage/coverage-painter';
import { centroid, polygonArea } from './room/geometry';
import { RoomModel } from './room/room-model';
import type { Settings } from './settings';
import { VacuumTracker, type HeadFootprint } from './tracking/vacuum-tracker';
import { CoverageView } from './view/coverage-view';
import { FloorDebugView } from './view/floor-debug-view';
import { HeadMarker } from './view/head-marker';
import { Hud, type HudLine } from './view/hud';
import { BUTTON, InputRoles } from './xr/input';
import { requestArSession, setBestFrameRate } from './xr/session';

/**
 * The mixed-reality app: owns the renderer and the XR session, and runs the
 * per-frame loop that ties input, room understanding, tracking, coverage
 * painting and views together.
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
  private readonly painter = new CoveragePainter();
  private readonly coverageView = new CoverageView();
  private readonly floorView = new FloorDebugView();
  private readonly headMarker = new HeadMarker();
  private readonly hud = new Hud();
  private readonly fps = new FpsMeter();

  private session: XRSession | null = null;
  private grid: CoverageGrid | null = null;
  /** RoomModel.version the grid was built from. */
  private gridRoomVersion = -1;
  private paintState: PaintState = 'waiting';
  private footprint: HeadFootprint | null = null;

  private roomCaptureRequested = false;
  private toast: { text: string; until: number } | null = null;
  private lastTime = 0;
  /** XR time (ms) when the menu thumbstick went down, for hold-to-reset; null when not held. */
  private stickDownAt: number | null = null;
  private stickHoldUsed = false;
  private frameCount = 0;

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
    this.floorGroup.add(this.coverageView.object, this.floorView.object, this.headMarker.object);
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
    this.grid = null;
    this.gridRoomVersion = -1;
    this.painter.paused = false;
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
    const timeS = time / 1000;
    this.frameCount++;
    this.fps.tick(time);

    // 1. Inputs and room understanding.
    this.input.update(session, frame, refSpace);
    this.room.update(frame, refSpace, time);
    this.syncGrid();
    this.handleButtons(time, dt);

    // 2. Floor-space content follows the floor frame.
    this.floorGroup.matrix.copy(this.room.floor.floorToRef);
    this.floorGroup.matrixWorldNeedsUpdate = true;
    this.floorView.sync(this.room);

    // 3. Vacuum head footprint, painted into the coverage grid.
    const vacuum = this.input.vacuum;
    this.footprint = this.tracker.update(vacuum.pose, vacuum.tracked, this.room.floor, {
      width: this.settings.headWidth,
      depth: this.settings.headDepth,
    });
    this.paintState = this.painter.update(this.grid, this.footprint, timeS);
    this.coverageView.update(this.grid, timeS);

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

  /**
   * (Re)builds the coverage grid when the room is known or changes. If the
   * new grid has the same layout (e.g. only furniture changed), the painted
   * cells carry over.
   */
  private syncGrid(): void {
    if (this.room.source === 'searching' || this.room.version === this.gridRoomVersion) return;
    const next = CoverageGrid.fromRoom(
      this.room.boundary,
      this.room.obstacles.map((o) => o.footprint),
    );
    if (this.grid) next.copyPassesFrom(this.grid);
    this.grid = next;
    this.gridRoomVersion = this.room.version;
  }

  /**
   * Buttons on the menu-hand controller (the one not on the vacuum).
   * Interim mapping for milestone 2; milestone 3 replaces it with a menu.
   */
  private handleButtons(time: number, dt: number): void {
    const menu = this.input.menu;
    const noScan = this.room.source !== 'scene';

    // X/A: Space Setup when there's no room scan, otherwise room outline on/off.
    if (menu.justPressed(BUTTON.primary)) {
      if (noScan) this.requestRoomCapture();
      else this.floorView.object.visible = !this.floorView.object.visible;
    }
    // Y/B: show missed spots on/off.
    if (menu.justPressed(BUTTON.secondary)) this.coverageView.showMissed = !this.coverageView.showMissed;

    // Thumbstick click: pause/resume. Hold it down: reset coverage.
    if (menu.justPressed(BUTTON.thumbstick)) {
      this.stickDownAt = time;
      this.stickHoldUsed = false;
    }
    if (this.stickDownAt !== null && !this.stickHoldUsed && time - this.stickDownAt >= CONFIG.resetHoldSeconds * 1000) {
      this.stickHoldUsed = true;
      this.grid?.reset();
      this.showToast('Coverage reset.');
    }
    if (menu.justReleased(BUTTON.thumbstick)) {
      if (!this.stickHoldUsed) this.painter.paused = !this.painter.paused;
      this.stickDownAt = null;
    }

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
    this.toast = { text, until: performance.now() + 4000 };
  }

  private statusLines(): HudLine[] {
    const menu = this.input.menu;
    const vacuum = this.input.vacuum;
    const lines: HudLine[] = [{ text: 'Vacuum Coverage · milestone 2', bold: true, color: '#7fe3ff' }];

    // Floor / room.
    const room = this.room;
    const noScan = room.source !== 'scene';
    if (room.source === 'scene') {
      const size = room.boundarySize;
      const dims = size ? `${size.width.toFixed(1)} × ${size.depth.toFixed(1)} m` : 'no outline';
      lines.push({ text: `Floor: room scan ✓  ${dims} · ${room.obstacles.length} furniture`, color: '#9df5a8' });
    } else if (room.source === 'searching') {
      lines.push({ text: 'Floor: looking for your room scan…', color: '#ffd27a' });
    } else {
      const why = room.planeDetectionGranted ? 'no room scan found' : 'spatial data not shared';
      lines.push({ text: `Floor: manual (${why}) ${formatCm(room.manualHeight, true)}`, color: '#ffb36b' });
    }

    // Coverage and why we are or aren't painting.
    if (this.grid) {
      const pct = Math.floor(this.grid.coverage * 100);
      const [label, color] = PAINT_STATE_TEXT[this.paintState];
      lines.push({ text: `Covered ${pct} % of ${this.grid.paintableArea.toFixed(1)} m²  ·  ${label}`, color, bold: true });
    }

    // Vacuum controller.
    const hand = this.settings.vacuumHand === 'left' ? 'LEFT' : 'RIGHT';
    if (!vacuum.source) {
      lines.push({ text: `Vacuum controller (${hand}): not connected`, color: '#ff8a8a' });
    } else if (this.footprint && vacuum.tracked) {
      lines.push({ text: `Vacuum (${hand}): ${formatCm(this.footprint.heightAboveFloor)} above floor`, color: '#aab4c0' });
    }

    // Controls.
    const first = noScan ? 'Space Setup' : `${this.floorView.object.visible ? 'hide' : 'show'} outline`;
    const missed = this.coverageView.showMissed ? 'hide' : 'show';
    lines.push({ text: `${menu.primaryName}: ${first} · ${menu.secondaryName}: ${missed} missed spots`, color: '#e8eef5' });
    const stick = noScan ? 'stick ↕ floor · ' : '';
    lines.push({ text: `${stick}click: pause · hold: reset · ${this.fps.value} fps`, color: '#aab4c0' });

    const holding = this.stickDownAt !== null && !this.stickHoldUsed && this.lastTime - this.stickDownAt > 300;
    if (holding) {
      lines.push({ text: 'Keep holding to reset coverage…', color: '#ffd27a' });
    } else if (this.toast && performance.now() < this.toast.until) {
      lines.push({ text: this.toast.text, color: '#ffd27a' });
    }
    return lines;
  }

  /** Snapshot for automated tests and console debugging (window.__vc.debugState). */
  get debugState() {
    const fp = this.footprint;
    const toRef = (x: number, z: number) => {
      const v = new Vector3(x, 0, z).applyMatrix4(this.room.floor.floorToRef);
      return { x: v.x, y: v.y, z: v.z };
    };
    return {
      running: this.running,
      floorSource: this.room.source,
      planeDetectionGranted: this.room.planeDetectionGranted,
      boundarySize: this.room.boundarySize,
      obstacles: this.room.obstacles.map((o) => {
        const c = centroid(o.footprint);
        return { label: o.label, source: o.source, area: polygonArea(o.footprint), centerRef: toRef(c.x, c.z) };
      }),
      footprint: fp,
      footprintCenterRef: fp ? toRef(fp.center.x, fp.center.z) : null,
      vacuumTracked: this.input.vacuum.tracked,
      vacuumGripRef: this.input.vacuum.pose ? new Vector3().setFromMatrixPosition(this.input.vacuum.pose) : null,
      frame: this.frameCount,
      paintState: this.paintState,
      coverage: this.grid
        ? {
            cols: this.grid.spec.cols,
            rows: this.grid.spec.rows,
            paintableCells: this.grid.paintableCount,
            coveredCells: this.grid.coveredCount,
            percent: this.grid.coverage * 100,
            /** Number of cells with exactly 1, 2, 3 and 4+ passes. */
            passHistogram: passHistogram(this.grid.passes),
            showMissed: this.coverageView.showMissed,
          }
        : null,
      fps: this.fps.value,
    };
  }

  /** Test helper: pass count and mask of the cell under a reference-space point. */
  debugCellAtRef(x: number, z: number): { passes: number; counts: boolean } | null {
    if (!this.grid) return null;
    const p = this.room.floor.pointToFloor(new Vector3(x, this.room.floor.originHeight, z));
    const i = this.grid.cellIndexAt(p.x, p.z);
    return i < 0 ? null : { passes: this.grid.passes[i], counts: this.grid.mask[i] === 1 };
  }
}

function passHistogram(passes: Uint8Array): number[] {
  const h = [0, 0, 0, 0];
  for (const p of passes) if (p) h[Math.min(p, 4) - 1]++;
  return h;
}

/** Status-panel wording and colour for each painting state. */
const PAINT_STATE_TEXT: Record<PaintState, [string, string]> = {
  painting: ['painting', '#9df5a8'],
  paused: ['PAUSED', '#ffd27a'],
  lost: ['controller out of view', '#ffd27a'],
  lifted: ['vacuum lifted', '#ffd27a'],
  waiting: ['waiting for room', '#ffd27a'],
};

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
