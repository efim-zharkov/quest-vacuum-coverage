/**
 * User settings persisted in the browser's localStorage (on the headset).
 */
export type Hand = 'left' | 'right';

export interface Settings {
  /** Which Touch controller is strapped to the vacuum. The other one is the menu hand. */
  vacuumHand: Hand;
  /** Vacuum head size in metres (side to side). */
  headWidth: number;
  /** Vacuum head size in metres (front to back). */
  headDepth: number;
}

export const DEFAULT_SETTINGS: Settings = {
  vacuumHand: 'right',
  headWidth: 0.25,
  headDepth: 0.08,
};

const STORAGE_KEY = 'vacuum-coverage.settings.v1';

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
  } catch {
    // Corrupt or unavailable storage: fall back to defaults.
  }
  return { ...DEFAULT_SETTINGS };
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
