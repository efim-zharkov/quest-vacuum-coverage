import { Group, Matrix4, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { CONFIG } from './config';
import { CoverageGrid } from './coverage/coverage-grid';
import { CoveragePainter, type PaintState } from './coverage/coverage-painter';
import { FloorAnchor } from './room/floor-anchor';
import { centroid, polygonArea } from './room/geometry';
import { RoomModel } from './room/room-model';
import {
  canResume,
  decodePasses,
  encodePasses,
  formatDuration,
  loadHistory,
  loadRun,
  newRunId,
  recordHistory,
  saveRun,
  type HistoryEntry,
  type SavedRun,
} from './session/store';
import { HEAD_LIMITS, saveSettings, type Settings } from './settings';
import { CalibrationFlow } from './tracking/calibration-flow';
import { VacuumTracker, type HeadFootprint } from './tracking/vacuum-tracker';
import { LaserPointer } from './ui/laser';
import { Menu, type MenuAction, type MenuModel, type MenuPage } from './ui/menu';
import { CoverageView } from './view/coverage-view';
import { FloorDebugView } from './view/floor-debug-view';
import { HeadMarker } from './view/head-marker';
import { Hud, type HudLine } from './view/hud';
import { TouchMarkers } from './view/touch-markers';
import { BUTTON, InputRoles } from './xr/input';
import { requestArSession, setBestFrameRate } from './xr/session';

/** How long "Reset coverage" waits for the confirming second tap (ms). */
const RESET_CONFIRM_MS = 4000;

/**
 * The mixed-reality app: owns the renderer and the XR session, and runs the
 * per-frame loop that ties input, room understanding, tracking, coverage
 * painting, the menu and the calibration together.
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
  private readonly touchMarkers = new TouchMarkers();
  private readonly hud = new Hud();
  private readonly menu = new Menu();
  private readonly laser = new LaserPointer();
  private readonly fps = new FpsMeter();
  private readonly floorAnchor = new FloorAnchor();

  private session: XRSession | null = null;
  private grid: CoverageGrid | null = null;
  /** RoomModel.version the grid was built from. */
  private gridRoomVersion = -1;
  private paintState: PaintState = 'waiting';
  private footprint: HeadFootprint | null = null;
  /**
   * The vacuuming run in progress: null until Start or Continue. A run can
   * span several visits (Continue), so it has its own id and active time.
   */
  private run: { id: string; startedAt: string; activeSeconds: number } | null = null;
  /** The run saved last time, while it may still be offered as "Continue". */
  private savedRun: SavedRun | null = null;
  /** `savedRun` if it can be continued in the room as currently detected. */
  private resumable: SavedRun | null = null;
  private history: HistoryEntry[] = [];
  private menuPage: MenuPage = 'main';
  /** performance.now() of the last save. */
  private lastSaveAt = 0;
  /** XR time (ms) of the previous frame, for the run timer. */
  private prevFrameTime = 0;
  /** Non-null while calibrating. */
  private calibration: CalibrationFlow | null = null;
  /** Whether painting was paused before calibration started (restored afterwards). */
  private pausedBeforeCalibration = false;
  private resetArmedUntil = 0;
  private openMenuOnNextFrame = false;

  private roomCaptureRequested = false;
  private toast: { text: string; until: number } | null = null;
  private lastTime = 0;
  /** XR time (ms) of the previous input update, for frame-rate independent stick movement. */
  private prevInputTime = 0;
  /** XR time (ms) when the menu thumbstick went down, for hold-to-reset; null when not held. */
  private stickDownAt: number | null = null;
  private stickHoldUsed = false;
  private frameCount = 0;

  private readonly viewer = new Matrix4();
  private readonly tmp = new Vector3();

  /**
   * @param settings user settings (shared object; changes are saved to localStorage)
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
    this.floorGroup.add(this.coverageView.object, this.floorView.object, this.headMarker.object, this.touchMarkers.object);
    // Draw order. three.js sorts a Group's descendants as one block by the group's
    // renderOrder (floor views use 0–3), so the UI goes in groups ordered after them.
    const ui = new Group();
    ui.renderOrder = 100;
    ui.add(this.hud.object, this.menu.panel.object);
    this.laser.object.renderOrder = 101; // the laser on top of the menu
    this.scene.add(this.floorGroup, ui, this.laser.object);

    // Save the run if the page is closed or hidden (e.g. the browser tab is closed from the system menu).
    window.addEventListener('pagehide', () => this.persist());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.persist();
    });
  }

  /** True once the user pressed Start (or Continue) this session. */
  private get started(): boolean {
    return this.run !== null;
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
    this.run = null;
    this.savedRun = loadRun();
    this.resumable = null;
    this.history = loadHistory();
    this.menuPage = 'main';
    this.prevFrameTime = 0;
    this.floorAnchor.begin(session);
    this.room.manualHeight = this.floorAnchor.storedHeight;
    this.painter.paused = true; // until Start
    this.calibration = null;
    this.roomCaptureRequested = false;
    this.lastTime = 0;
    this.prevInputTime = 0;
    this.stickDownAt = null;
    this.resetArmedUntil = 0;
    this.input.vacuumHand = this.settings.vacuumHand;
    this.tracker.applyCalibration(this.settings.calibration, this.settings.vacuumHand);
    this.openMenuOnNextFrame = true;

    session.addEventListener('visibilitychange', () => {
      // Headset taken off or the system menu opened: a good moment to save.
      if (session.visibilityState !== 'visible') this.persist();
    });
    session.addEventListener('end', () => {
      this.persist();
      this.renderer.setAnimationLoop(null);
      this.session = null;
      this.menu.close();
      this.onSessionEnd();
    });
    await this.renderer.xr.setSession(session);
    void setBestFrameRate(session);
    this.renderer.setAnimationLoop((time, frame) => this.onFrame(time, frame));
  }

  stop(): void {
    void this.session?.end();
  }

  // ---------------------------------------------------------------------------
  // Frame loop
  // ---------------------------------------------------------------------------

  private onFrame(time: number, frame: XRFrame | undefined): void {
    const session = this.session;
    const refSpace = this.renderer.xr.getReferenceSpace();
    if (!frame || !session || !refSpace) return;

    this.lastTime = time;
    const timeS = time / 1000;
    this.frameCount++;
    this.fps.tick(time);

    const viewerPose = frame.getViewerPose(refSpace);
    if (viewerPose) this.viewer.fromArray(viewerPose.transform.matrix);
    if (this.openMenuOnNextFrame && viewerPose) {
      this.openMenuOnNextFrame = false;
      this.menu.open(this.viewer);
    }

    // 1. Inputs and room understanding. Without a room scan, the manual floor
    //    sits on a persistent anchor so it's in the same place every visit.
    this.input.update(session, frame, refSpace);
    this.room.manualBase = this.floorAnchor.update(frame, refSpace);
    this.room.update(frame, refSpace, time);
    if (this.room.source === 'manual') this.floorAnchor.require();
    this.syncGrid();
    this.updateRun(time);
    const menuHit = this.menu.pointer(this.input.menu.rayPose);
    this.handleInput(time, menuHit?.buttonId ?? null, menuHit !== null);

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
    const maxHeight = this.tracker.calibrated ? CONFIG.maxPaintHeightCalibrated : CONFIG.maxPaintHeight;
    this.paintState = this.painter.update(this.grid, this.footprint, timeS, maxHeight);
    this.coverageView.update(this.grid, timeS);

    const controllerOnFloor = vacuum.pose ? this.room.floor.pointToFloor(this.tmp.setFromMatrixPosition(vacuum.pose)) : null;
    this.headMarker.update(this.footprint, controllerOnFloor);
    this.updateTouchMarkers();

    // 4. Menu, laser and status panel.
    if (this.menu.isOpen) this.menu.update(this.menuModel(), this.viewer);
    this.laser.update(this.menu.isOpen ? this.input.menu.rayPose : null, menuHit?.distance ?? null);
    this.hud.object.visible = !this.menu.isOpen;
    if (this.hud.object.visible) {
      this.hud.place(this.input.menu.pose, this.viewer);
      this.hud.setLines(this.statusLines());
    }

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

  // ---------------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------------

  /**
   * Buttons on the menu-hand controller (the one not on the vacuum):
   *   Y/B             open / close the menu
   *   trigger         click the menu button under the laser; during calibration,
   *                   record a touch of the head
   *   X/A             show missed spots on/off
   *   thumbstick      click: start / pause; hold: reset coverage
   *   thumbstick ↕    manual floor height (only without a room scan)
   */
  private handleInput(time: number, hoveredButton: string | null, pointingAtMenu: boolean): void {
    const menu = this.input.menu;
    const dt = this.lastFrameDt(time);

    if (menu.justPressed(BUTTON.secondary)) {
      if (this.menu.isOpen) this.closeMenu();
      else this.menu.open(this.viewer);
    }
    if (menu.justPressed(BUTTON.primary)) this.runAction('toggleMissed');

    if (menu.justPressed(BUTTON.trigger)) {
      if (hoveredButton) this.runAction(hoveredButton as MenuAction);
      else if (this.calibration && !pointingAtMenu) this.recordCalibrationTouch();
    }

    // Thumbstick click: start/pause. Hold it down: reset coverage.
    if (menu.justPressed(BUTTON.thumbstick)) {
      this.stickDownAt = time;
      this.stickHoldUsed = false;
    }
    if (this.stickDownAt !== null && !this.stickHoldUsed && time - this.stickDownAt >= CONFIG.resetHoldSeconds * 1000) {
      this.stickHoldUsed = true;
      this.resetCoverage();
    }
    if (menu.justReleased(BUTTON.thumbstick)) {
      if (!this.stickHoldUsed) this.runAction('startPause');
      this.stickDownAt = null;
    }

    // Thumbstick up/down adjusts the manual floor height (forward is negative y).
    if (this.room.source !== 'scene' && Math.abs(menu.thumbstick.y) > 0.4) {
      this.room.adjustManualHeight(-menu.thumbstick.y * CONFIG.manualFloorSpeed * dt);
    }
  }

  private lastFrameDt(time: number): number {
    const dt = this.prevInputTime ? Math.min((time - this.prevInputTime) / 1000, 0.1) : 0;
    this.prevInputTime = time;
    return dt;
  }

  /** Performs a menu action (from a menu button or a shortcut). */
  private runAction(action: MenuAction): void {
    this.input.menu.pulse(0.3, 25);
    switch (action) {
      case 'startPause':
        if (!this.run) {
          if (this.resumable) this.continueRun();
          else this.startNewRun();
          this.go();
        } else if (this.painter.paused) {
          this.go();
        } else {
          this.painter.paused = true;
          this.persist();
        }
        break;
      case 'continue':
        if (!this.run && this.resumable) this.continueRun();
        this.go();
        break;
      case 'startNew':
        if (!this.run) this.startNewRun();
        this.go();
        break;
      case 'showHistory':
        this.menuPage = 'history';
        break;
      case 'back':
        this.menuPage = 'main';
        break;
      case 'reset':
        if (performance.now() < this.resetArmedUntil) this.resetCoverage();
        else this.resetArmedUntil = performance.now() + RESET_CONFIRM_MS;
        break;
      case 'calibrate':
        this.calibration = new CalibrationFlow();
        this.pausedBeforeCalibration = this.painter.paused;
        this.painter.paused = true; // don't paint while the head is being measured
        break;
      case 'cancelCalibration':
        this.endCalibration();
        break;
      case 'toggleMissed':
        this.coverageView.showMissed = !this.coverageView.showMissed;
        break;
      case 'toggleOutline':
        this.floorView.object.visible = !this.floorView.object.visible;
        break;
      case 'spaceSetup':
        this.requestRoomCapture();
        break;
      case 'widthMinus':
      case 'widthPlus':
        this.settings.headWidth = stepCm(this.settings.headWidth, action === 'widthPlus' ? 1 : -1, HEAD_LIMITS.width);
        saveSettings(this.settings);
        break;
      case 'depthMinus':
      case 'depthPlus':
        this.settings.headDepth = stepCm(this.settings.headDepth, action === 'depthPlus' ? 1 : -1, HEAD_LIMITS.depth);
        saveSettings(this.settings);
        break;
      case 'close':
        this.closeMenu();
        break;
    }
  }

  private closeMenu(): void {
    if (this.calibration) this.endCalibration();
    this.menuPage = 'main';
    this.menu.close();
  }

  /** Unpauses painting and gets the menu out of the way. */
  private go(): void {
    this.painter.paused = false;
    this.closeMenu();
  }

  /** Clears the coverage. During a run, that run ends (it stays in the history) and a new one begins. */
  private resetCoverage(): void {
    if (this.run) {
      this.persist(); // final state of the old run, for the history
      this.grid?.reset();
      this.startNewRun();
    } else {
      this.grid?.reset();
    }
    this.resetArmedUntil = 0;
    this.showToast('Coverage reset.');
    this.input.menu.pulse(0.6, 60);
  }

  // ---------------------------------------------------------------------------
  // Runs: timer, saving, continuing
  // ---------------------------------------------------------------------------

  /** Per frame: advances the run timer, saves now and then, and works out whether "Continue" is possible. */
  private updateRun(time: number): void {
    // Real time between frames, capped so a gap (headset off, frames stalled) doesn't count.
    const dt = this.prevFrameTime ? Math.min(Math.max((time - this.prevFrameTime) / 1000, 0), CONFIG.maxTimerStepSeconds) : 0;
    this.prevFrameTime = time;

    if (this.run) {
      if (!this.painter.paused) this.run.activeSeconds += dt;
      if (performance.now() - this.lastSaveAt > CONFIG.saveIntervalSeconds * 1000) this.persist();
      this.resumable = null;
      return;
    }
    const grid = this.grid;
    const saved = this.savedRun;
    this.resumable = saved && grid && canResume(saved, { spec: grid.spec, frameKey: this.frameKey() }) ? saved : null;
  }

  /** Which floor frame the grid lives in, for matching saved coverage to the room. */
  private frameKey(): string {
    if (this.room.source === 'scene') return 'scene';
    return this.floorAnchor.frameKey ?? 'manual';
  }

  private startNewRun(): void {
    this.grid?.reset();
    this.run = { id: newRunId(), startedAt: new Date().toISOString(), activeSeconds: 0 };
    this.savedRun = null; // superseded; it stays in the history
    this.persist();
  }

  private continueRun(): void {
    const saved = this.resumable;
    const grid = this.grid;
    const passes = saved && grid ? decodePasses(saved.passes, grid.passes.length) : null;
    if (!saved || !grid || !passes) {
      this.startNewRun();
      this.showToast('The saved run could not be loaded; starting a new one.');
      return;
    }
    grid.loadPasses(passes);
    this.run = { id: saved.id, startedAt: saved.startedAt, activeSeconds: saved.activeSeconds };
    this.savedRun = null;
    this.showToast(`Continuing: ${Math.floor(grid.coverage * 100)} % covered in ${formatDuration(saved.activeSeconds)}`);
    this.persist();
  }

  /**
   * Saves the run (coverage, time) for "Continue" next time and updates its
   * history entry. Cheap enough to call every few seconds: a few KB.
   */
  private persist(): void {
    if (this.room.source === 'manual') this.floorAnchor.saveHeight(this.room.manualHeight);
    const run = this.run;
    if (!run) return;
    this.lastSaveAt = performance.now();
    const grid = this.grid;
    if (!grid) return;
    const percent = grid.coverage * 100;
    saveRun({
      v: 1,
      id: run.id,
      startedAt: run.startedAt,
      savedAt: new Date().toISOString(),
      activeSeconds: run.activeSeconds,
      frameKey: this.frameKey(),
      spec: grid.spec,
      passes: encodePasses(grid.passes),
      percent,
      areaM2: grid.paintableArea,
    });
    this.history = recordHistory({ id: run.id, startedAt: run.startedAt, durationSeconds: run.activeSeconds, percent, areaM2: grid.paintableArea });
  }

  // ---------------------------------------------------------------------------
  // Calibration
  // ---------------------------------------------------------------------------

  private recordCalibrationTouch(): void {
    const flow = this.calibration;
    const tipPose = this.input.menu.rayPose;
    if (!flow || !tipPose) return;
    const tip = new Vector3().setFromMatrixPosition(tipPose);
    const vacuum = this.input.vacuum;
    const result = flow.touch(tip, vacuum.pose, vacuum.tracked, this.room.floor, this.settings.vacuumHand);
    this.input.menu.pulse(flow.message?.kind === 'error' ? 0.8 : 0.5, flow.message?.kind === 'error' ? 150 : 50);
    if (!result) return;

    this.settings.calibration = result.calibration;
    this.settings.headWidth = Math.min(HEAD_LIMITS.width.max, Math.max(HEAD_LIMITS.width.min, result.headWidth));
    saveSettings(this.settings);
    this.tracker.applyCalibration(this.settings.calibration, this.settings.vacuumHand);
    this.endCalibration();
    this.showToast(`Calibrated ✓ head ${Math.round(this.settings.headWidth * 100)} cm wide`);
  }

  private endCalibration(): void {
    if (!this.calibration) return;
    this.calibration = null;
    this.painter.paused = this.pausedBeforeCalibration;
  }

  private updateTouchMarkers(): void {
    const flow = this.calibration;
    const tipPose = this.input.menu.rayPose;
    const tip = flow && tipPose ? this.room.floor.pointToFloor(new Vector3().setFromMatrixPosition(tipPose)) : null;
    const first = flow?.firstTouch ? this.room.floor.pointToFloor(flow.firstTouch) : null;
    this.touchMarkers.update(flow !== null, tip && { x: tip.x, z: tip.z }, first && { x: first.x, z: first.z });
  }

  // ---------------------------------------------------------------------------
  // Room capture, status text
  // ---------------------------------------------------------------------------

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

  private get activeToast(): string | null {
    return this.toast && performance.now() < this.toast.until ? this.toast.text : null;
  }

  /** One-line coverage status, shared by the status panel and the menu. */
  private coverageStatus(): { text: string; color: string } {
    if (!this.grid) return { text: 'Waiting for the room…', color: '#ffd27a' };
    const pct = Math.floor(this.grid.coverage * 100);
    const [label, color] =
      this.paintState === 'paused' && !this.started
        ? [this.resumable ? 'ready: Continue or Start new' : 'ready, press Start', '#7fe3ff']
        : this.paintState === 'paused' && this.calibration
          ? ['calibrating', '#7fe3ff']
          : PAINT_STATE_TEXT[this.paintState];
    const time = this.run ? ` · ${formatDuration(this.run.activeSeconds)}` : '';
    return { text: `Covered ${pct} % of ${this.grid.paintableArea.toFixed(1)} m²${time} · ${label}`, color };
  }

  private menuModel(): MenuModel {
    const toast = this.activeToast;
    return {
      started: this.started,
      paused: this.painter.paused,
      status: toast ? { text: toast, color: '#9df5a8' } : this.coverageStatus(),
      showMissed: this.coverageView.showMissed,
      outlineVisible: this.floorView.object.visible,
      noScan: this.room.source !== 'scene',
      headWidth: this.settings.headWidth,
      headDepth: this.settings.headDepth,
      calibrated: this.tracker.calibrated,
      resetArmed: performance.now() < this.resetArmedUntil,
      menuButtonName: this.input.menu.secondaryName,
      calibration: this.calibration ? { step: this.calibration.step, message: this.calibration.message } : null,
      resumable: this.resumable ? { percent: this.resumable.percent, activeSeconds: this.resumable.activeSeconds } : null,
      page: this.menuPage,
      history: this.history,
    };
  }

  private statusLines(): HudLine[] {
    const menu = this.input.menu;
    const vacuum = this.input.vacuum;
    const lines: HudLine[] = [{ text: 'Vacuum Coverage', bold: true, color: '#7fe3ff' }];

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
      const anchored = this.floorAnchor.frameKey ? ' · anchored' : '';
      lines.push({ text: `Floor: manual (${why}) ${formatCm(room.manualHeight, true)}${anchored}`, color: '#ffb36b' });
    }

    const status = this.coverageStatus();
    lines.push({ ...status, bold: true });

    // Vacuum controller and head.
    const hand = this.settings.vacuumHand === 'left' ? 'LEFT' : 'RIGHT';
    const size = `${Math.round(this.settings.headWidth * 100)} × ${Math.round(this.settings.headDepth * 100)} cm`;
    if (!vacuum.source) {
      lines.push({ text: `Vacuum controller (${hand}): not connected`, color: '#ff8a8a' });
    } else if (this.tracker.calibrated) {
      lines.push({ text: `Head ${size}, calibrated ✓`, color: '#aab4c0' });
    } else {
      lines.push({ text: `Head ${size}, not calibrated (menu › Calibrate)`, color: '#ffd27a' });
    }

    const stick = room.source !== 'scene' ? 'stick ↕ floor · ' : '';
    lines.push({ text: `${menu.secondaryName}: menu · ${menu.primaryName}: missed spots · ${stick}${this.fps.value} fps`, color: '#aab4c0' });
    lines.push({ text: 'stick click: start/pause · hold: reset', color: '#aab4c0' });

    const holding = this.stickDownAt !== null && !this.stickHoldUsed && this.lastTime - this.stickDownAt > 300;
    if (holding) lines.push({ text: 'Keep holding to reset coverage…', color: '#ffd27a' });
    else if (this.activeToast) lines.push({ text: this.activeToast, color: '#9df5a8' });
    return lines;
  }

  // ---------------------------------------------------------------------------
  // Test and debugging hooks (window.__vc)
  // ---------------------------------------------------------------------------

  /** Frames rendered this session (a cheap test hook; debugState has everything else). */
  get frame(): number {
    return this.frameCount;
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
      footprintAxisRef: fp ? new Vector3(fp.widthAxis.x, 0, fp.widthAxis.z).transformDirection(this.room.floor.floorToRef) : null,
      vacuumTracked: this.input.vacuum.tracked,
      vacuumGripRef: this.input.vacuum.pose ? new Vector3().setFromMatrixPosition(this.input.vacuum.pose) : null,
      menuTipRef: this.input.menu.rayPose ? new Vector3().setFromMatrixPosition(this.input.menu.rayPose) : null,
      frame: this.frameCount,
      started: this.started,
      run: this.run ? { ...this.run } : null,
      resumable: this.resumable ? { percent: this.resumable.percent, activeSeconds: this.resumable.activeSeconds } : null,
      frameKey: this.frameKey(),
      floorAnchor: { state: this.floorAnchor.state, uuid: this.floorAnchor.uuid },
      manualHeight: this.room.manualHeight,
      menuPage: this.menuPage,
      historyCount: this.history.length,
      paintState: this.paintState,
      calibrated: this.tracker.calibrated,
      calibration: this.calibration ? { step: this.calibration.step, message: this.calibration.message?.text ?? null } : null,
      head: { width: this.settings.headWidth, depth: this.settings.headDepth },
      menuOpen: this.menu.isOpen,
      toast: this.activeToast,
      coverage: this.grid
        ? {
            cols: this.grid.spec.cols,
            rows: this.grid.spec.rows,
            paintableCells: this.grid.paintableCount,
            coveredCells: this.grid.coveredCount,
            percent: this.grid.coverage * 100,
            showMissed: this.coverageView.showMissed,
            /** Number of cells with exactly 1, 2, 3 and 4+ passes. */
            passHistogram: passHistogram(this.grid.passes),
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

  /** Test helper: the open menu's buttons with their world-space centres, plus the panel orientation. */
  debugMenu() {
    const obj = this.menu.panel.object;
    return {
      open: this.menu.isOpen,
      quaternion: obj.quaternion.toArray(),
      buttons: this.menu.panel.buttons.map((b) => {
        const c = this.menu.panel.buttonCenterWorld(b.id)!;
        return { id: b.id, label: b.label, center: { x: c.x, y: c.y, z: c.z } };
      }),
    };
  }
}

function passHistogram(passes: Uint8Array): number[] {
  const h = [0, 0, 0, 0];
  for (const p of passes) if (p) h[Math.min(p, 4) - 1]++;
  return h;
}

/** Steps a size by ±1 cm within limits, rounding to whole centimetres. */
function stepCm(value: number, direction: 1 | -1, limits: { min: number; max: number }): number {
  const cm = Math.round(value * 100) + direction;
  return Math.min(limits.max, Math.max(limits.min, cm / 100));
}

/** Status wording and colour for each painting state. */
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
