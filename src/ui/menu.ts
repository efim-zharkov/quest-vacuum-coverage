import { Matrix4, Vector3 } from 'three';
import { formatDate, formatDuration, type HistoryEntry } from '../session/store';
import { CanvasPanel, type PanelButton, type PanelContent, type PanelHit, type PanelText } from './canvas-panel';

/** Everything the menu displays, taken from the app each frame. */
export interface MenuModel {
  started: boolean;
  paused: boolean;
  /** e.g. "Covered 37 % of 18.4 m² · painting" */
  status: { text: string; color: string };
  showMissed: boolean;
  outlineVisible: boolean;
  /** No room scan: offer Space Setup instead of the outline toggle. */
  noScan: boolean;
  headWidth: number;
  headDepth: number;
  calibrated: boolean;
  /** Reset was tapped once and waits for confirmation. */
  resetArmed: boolean;
  /** Name of the button that opens/closes the menu on this controller (Y or B). */
  menuButtonName: string;
  /** Non-null while the calibration is running. */
  calibration: { step: 'first' | 'second'; message: { text: string; kind: 'info' | 'error' } | null } | null;
  /** A saved run that can be continued (only before starting). */
  resumable: { percent: number; activeSeconds: number } | null;
  /** Which page is showing. */
  page: MenuPage;
  /** Past runs, newest first (for the history page). */
  history: readonly HistoryEntry[];
}

export type MenuPage = 'main' | 'history';

export type MenuAction =
  | 'startPause'
  | 'continue'
  | 'startNew'
  | 'showHistory'
  | 'back'
  | 'reset'
  | 'calibrate'
  | 'cancelCalibration'
  | 'toggleMissed'
  | 'toggleOutline'
  | 'spaceSetup'
  | 'widthMinus'
  | 'widthPlus'
  | 'depthMinus'
  | 'depthPlus'
  | 'close';

const CANVAS_W = 1024;
const CANVAS_H = 1280;
const PANEL_WIDTH_M = 0.34;
/** Distance from the viewer at which the menu appears (m), and how far you can walk before it follows. */
const MENU_DISTANCE = 0.55;
const MENU_FOLLOW_DISTANCE = 1.3;

/**
 * The floating menu. Opens in front of you, stays put while open (so you
 * can aim at it), and is operated with the free-hand controller's laser and
 * trigger.
 */
export class Menu {
  readonly panel = new CanvasPanel(PANEL_WIDTH_M, CANVAS_W, CANVAS_H);
  private readonly head = new Vector3();
  private readonly tmp = new Vector3();

  constructor() {
    this.panel.object.name = 'menu';
    this.panel.object.visible = false;
  }

  get isOpen(): boolean {
    return this.panel.object.visible;
  }

  /** Opens the menu in front of the viewer, a little below eye level. */
  open(viewer: Matrix4): void {
    this.place(viewer);
    this.panel.object.visible = true;
  }

  close(): void {
    this.panel.object.visible = false;
    this.panel.setHover(null);
  }

  /** Call every frame: refreshes content and follows you if you walked away. */
  update(model: MenuModel, viewer: Matrix4): void {
    if (!this.isOpen) return;
    this.head.setFromMatrixPosition(viewer);
    if (this.head.distanceTo(this.panel.object.position) > MENU_FOLLOW_DISTANCE) this.place(viewer);
    this.panel.setContent(model.calibration ? calibrationContent(model) : model.page === 'history' ? historyContent(model) : mainContent(model));
  }

  /** Hit-tests the pointer ray and highlights the button under it. */
  pointer(rayPose: Matrix4 | null): PanelHit | null {
    if (!this.isOpen || !rayPose) {
      this.panel.setHover(null);
      return null;
    }
    const origin = new Vector3().setFromMatrixPosition(rayPose);
    const direction = new Vector3(0, 0, -1).transformDirection(rayPose);
    const hit = this.panel.raycast(origin, direction);
    this.panel.setHover(hit?.buttonId ?? null);
    return hit;
  }

  private place(viewer: Matrix4): void {
    this.head.setFromMatrixPosition(viewer);
    const forward = this.tmp.set(0, 0, -1).transformDirection(viewer);
    forward.y = 0;
    if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1); // looking straight down
    forward.normalize();
    const obj = this.panel.object;
    obj.position.copy(this.head).addScaledVector(forward, MENU_DISTANCE);
    obj.position.y -= 0.2;
    obj.lookAt(this.head);
  }
}

// --- Layouts (canvas pixels on a 1024 × 1280 canvas) -------------------------

const COL_L = { x: 40, w: 462 };
const COL_R = { x: 522, w: 462 };
const FULL = { x: 40, w: 944 };

function mainContent(m: MenuModel): PanelContent {
  const texts: PanelText[] = [
    { text: 'Vacuum Coverage', x: 48, y: 92, size: 58, bold: true },
    {
      text: m.calibrated ? 'Head calibrated ✓' : 'Not calibrated',
      x: 976,
      y: 88,
      size: 34,
      align: 'right',
      color: m.calibrated ? '#9df5a8' : '#ffd27a',
    },
    { text: m.status.text, x: 48, y: 160, size: 40, color: m.status.color, bold: true },
    { text: 'Head width', x: 48, y: 772, size: 46 },
    { text: `${Math.round(m.headWidth * 100)} cm`, x: 772, y: 772, size: 50, bold: true, align: 'center' },
    { text: 'Head depth', x: 48, y: 912, size: 46 },
    { text: `${Math.round(m.headDepth * 100)} cm`, x: 772, y: 912, size: 50, bold: true, align: 'center' },
  ];
  if (!m.calibrated) {
    texts.push({ text: 'Tip: calibrate once so the paint lines up with the vacuum head.', x: 48, y: 1030, size: 36, color: '#ffd27a', wrap: 928 });
  }

  const startLabel = !m.started ? '▶  Start' : m.paused ? '▶  Resume' : '❚❚  Pause';
  const startRow: PanelButton[] =
    !m.started && m.resumable
      ? [
          { id: 'continue', label: `↻  Continue (${Math.floor(m.resumable.percent)} %)`, rect: { ...COL_L, y: 200, h: 150 }, kind: 'primary' },
          { id: 'startNew', label: '▶  Start new', rect: { ...COL_R, y: 200, h: 150 } },
        ]
      : [{ id: 'startPause', label: startLabel, rect: { ...FULL, y: 200, h: 150 }, kind: m.started && !m.paused ? 'normal' : 'primary' }];
  const buttons: PanelButton[] = [
    ...startRow,
    {
      id: 'reset',
      label: m.resetArmed ? 'Tap again to reset' : 'Reset coverage',
      rect: { ...COL_L, y: 380, h: 130 },
      kind: m.resetArmed ? 'armed' : 'danger',
    },
    { id: 'calibrate', label: 'Calibrate head', rect: { ...COL_R, y: 380, h: 130 } },
    {
      id: 'toggleMissed',
      label: `Missed spots: ${m.showMissed ? 'on' : 'off'}`,
      rect: { ...COL_L, y: 540, h: 130 },
      kind: m.showMissed ? 'on' : 'normal',
    },
    m.noScan
      ? { id: 'spaceSetup', label: 'Run Space Setup', rect: { ...COL_R, y: 540, h: 130 }, kind: 'primary' }
      : {
          id: 'toggleOutline',
          label: `Room outline: ${m.outlineVisible ? 'on' : 'off'}`,
          rect: { ...COL_R, y: 540, h: 130 },
          kind: m.outlineVisible ? 'on' : 'normal',
        },
    { id: 'widthMinus', label: '–', rect: { x: 560, y: 705, w: 130, h: 110 } },
    { id: 'widthPlus', label: '+', rect: { x: 854, y: 705, w: 130, h: 110 } },
    { id: 'depthMinus', label: '–', rect: { x: 560, y: 845, w: 130, h: 110 } },
    { id: 'depthPlus', label: '+', rect: { x: 854, y: 845, w: 130, h: 110 } },
    { id: 'showHistory', label: 'History', rect: { ...COL_L, y: 1120, h: 120 } },
    { id: 'close', label: `Close menu (${m.menuButtonName})`, rect: { ...COL_R, y: 1120, h: 120 } },
  ];
  return { texts, buttons };
}

/** Past runs: date, % covered, vacuuming time, floor area. */
function historyContent(m: MenuModel): PanelContent {
  const texts: PanelText[] = [{ text: 'History', x: 48, y: 92, size: 58, bold: true }];
  const rows = m.history.slice(0, 12);
  if (rows.length === 0) {
    texts.push({ text: 'No sessions yet. Runs appear here once they cover at least 1 % of the floor.', x: 48, y: 200, size: 42, wrap: 928, color: '#aab4c0' });
  } else {
    const head = { y: 175, size: 34, color: '#aab4c0' };
    texts.push(
      { text: 'Started', x: 48, ...head },
      { text: 'Covered', x: 640, ...head, align: 'right' },
      { text: 'Time', x: 830, ...head, align: 'right' },
      { text: 'Area', x: 976, ...head, align: 'right' },
    );
    rows.forEach((e, i) => {
      const y = 245 + i * 72;
      const color = e.percent >= 95 ? '#9df5a8' : '#e8eef5';
      texts.push(
        { text: formatDate(e.startedAt), x: 48, y, size: 40 },
        { text: `${Math.floor(e.percent)} %`, x: 640, y, size: 40, bold: true, align: 'right', color },
        { text: formatDuration(e.durationSeconds), x: 830, y, size: 40, align: 'right' },
        { text: `${e.areaM2.toFixed(0)} m²`, x: 976, y, size: 40, align: 'right', color: '#aab4c0' },
      );
    });
  }
  return { texts, buttons: [{ id: 'back', label: '‹  Back', rect: { ...FULL, y: 1120, h: 120 } }] };
}

function calibrationContent(m: MenuModel): PanelContent {
  const c = m.calibration!;
  const instructions =
    c.step === 'first'
      ? 'Stand the vacuum with its head flat on the floor, its controller in view.\n\nTouch one END of the head with the tip of this controller (the cyan ring marks the point) and pull the trigger.'
      : 'Now touch the OTHER END of the head and pull the trigger.\n\nKeep the vacuum still.';
  const texts: PanelText[] = [
    { text: 'Calibrate the vacuum head', x: 48, y: 92, size: 58, bold: true },
    { text: `Step ${c.step === 'first' ? 1 : 2} of 2`, x: 48, y: 165, size: 42, color: '#7fe3ff', bold: true },
    { text: instructions, x: 48, y: 260, size: 50, wrap: 928 },
  ];
  if (c.message) {
    texts.push({ text: c.message.text, x: 48, y: 900, size: 42, wrap: 928, color: c.message.kind === 'error' ? '#ff9b8a' : '#9df5a8' });
  }
  return { texts, buttons: [{ id: 'cancelCalibration', label: 'Cancel', rect: { ...FULL, y: 1120, h: 120 } }] };
}
