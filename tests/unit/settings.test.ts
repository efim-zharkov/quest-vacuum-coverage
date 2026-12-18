import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, loadSettings } from '../../src/settings';

const KEY = 'vacuum-coverage.settings.v1';

function stubStorage(stored: unknown): void {
  const data = new Map<string, string>([[KEY, typeof stored === 'string' ? stored : JSON.stringify(stored)]]);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('loadSettings', () => {
  it('fills in fields that older versions did not store', () => {
    stubStorage({ vacuumHand: 'left', headWidth: 0.3, headDepth: 0.09 }); // v0.2.0: no calibration
    expect(loadSettings()).toEqual({ vacuumHand: 'left', headWidth: 0.3, headDepth: 0.09, calibration: null });
  });

  it('keeps a valid calibration', () => {
    const calibration = { hand: 'right', headOffset: [0, -0.6, 0.3], widthAxisLocal: [1, 0, 0], date: '2026-12-18T10:00:00Z' };
    stubStorage({ ...DEFAULT_SETTINGS, calibration });
    expect(loadSettings().calibration).toEqual(calibration);
  });

  it('drops malformed values instead of using them', () => {
    stubStorage({ vacuumHand: 'both', headWidth: 5, headDepth: 'x', calibration: { hand: 'right', headOffset: [0, null, 0], widthAxisLocal: [1, 0, 0] } });
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });

  it('falls back to defaults on corrupt JSON', () => {
    stubStorage('{not json');
    expect(loadSettings()).toEqual(DEFAULT_SETTINGS);
  });
});
