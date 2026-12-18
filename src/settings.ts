/**
 * User settings persisted in the browser's localStorage (on the headset).
 */
export type Hand = 'left' | 'right';
type Vec3Tuple = [number, number, number];

/**
 * How the vacuum head sits relative to the controller strapped to it,
 * measured by the calibration (see tracking/calibration.ts).
 */
export interface Calibration {
  /** Controller the calibration was made with; ignored if a different one is on the vacuum. */
  hand: Hand;
  /** Head centre on the floor, in the controller's grip space (m). */
  headOffset: Vec3Tuple;
  /** Unit vector along the head's width, in the controller's grip space. */
  widthAxisLocal: Vec3Tuple;
  /** When it was made (ISO date), for display. */
  date: string;
}

export interface Settings {
  /** Which Touch controller is strapped to the vacuum. The other one is the menu hand. */
  vacuumHand: Hand;
  /** Vacuum head size in metres (side to side). */
  headWidth: number;
  /** Vacuum head size in metres (front to back). */
  headDepth: number;
  /** Controller-to-head calibration, or null if not calibrated yet. */
  calibration: Calibration | null;
}

export const DEFAULT_SETTINGS: Settings = {
  vacuumHand: 'right',
  headWidth: 0.25,
  headDepth: 0.08,
  calibration: null,
};

/** Limits for the head size controls (m). */
export const HEAD_LIMITS = {
  width: { min: 0.1, max: 0.6 },
  depth: { min: 0.03, max: 0.3 },
};

const STORAGE_KEY = 'vacuum-coverage.settings.v1';

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return sanitize({ ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) });
  } catch {
    // Corrupt or unavailable storage: fall back to defaults.
  }
  return { ...DEFAULT_SETTINGS };
}

/** Replaces anything malformed in stored settings with the default. */
function sanitize(s: Settings): Settings {
  const isHand = (h: unknown): h is Hand => h === 'left' || h === 'right';
  const inRange = (v: unknown, r: { min: number; max: number }) => typeof v === 'number' && v >= r.min && v <= r.max;
  const isVec3 = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));
  const c = s.calibration;
  return {
    vacuumHand: isHand(s.vacuumHand) ? s.vacuumHand : DEFAULT_SETTINGS.vacuumHand,
    headWidth: inRange(s.headWidth, HEAD_LIMITS.width) ? s.headWidth : DEFAULT_SETTINGS.headWidth,
    headDepth: inRange(s.headDepth, HEAD_LIMITS.depth) ? s.headDepth : DEFAULT_SETTINGS.headDepth,
    calibration: c && isHand(c.hand) && isVec3(c.headOffset) && isVec3(c.widthAxisLocal) ? c : null,
  };
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Private mode / storage full: settings just won't persist.
  }
}

export function otherHand(hand: Hand): Hand {
  return hand === 'left' ? 'right' : 'left';
}
