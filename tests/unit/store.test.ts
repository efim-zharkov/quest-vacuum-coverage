import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  canResume,
  decodePasses,
  encodePasses,
  formatDuration,
  HISTORY_LIMIT,
  loadHistory,
  loadRun,
  recordHistory,
  saveRun,
  type HistoryEntry,
  type SavedRun,
} from '../../src/session/store';

/** In-memory localStorage. */
function stubStorage(): Map<string, string> {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  });
  return data;
}

const SPEC = { originX: -2.5, originZ: -3, cols: 100, rows: 117, cellSize: 0.05 };

function run(overrides: Partial<SavedRun> = {}): SavedRun {
  return {
    v: 1,
    id: 'r1',
    startedAt: '2026-12-18T10:00:00.000Z',
    savedAt: '2026-12-18T10:20:00.000Z',
    activeSeconds: 754,
    frameKey: 'scene',
    spec: SPEC,
    passes: encodePasses(new Uint8Array(SPEC.cols * SPEC.rows)),
    percent: 37.2,
    areaM2: 21.9,
    ...overrides,
  };
}

describe('pass encoding', () => {
  it('round-trips typical coverage compactly', () => {
    const passes = new Uint8Array(100 * 117);
    for (let row = 20; row < 60; row++) for (let col = 30; col < 45; col++) passes[row * 100 + col] = row % 3 ? 1 : 2;
    const encoded = encodePasses(passes);
    expect(decodePasses(encoded, passes.length)).toEqual(passes);
    expect(encoded.length).toBeLessThan(800);
  });

  it('round-trips long runs, the full value range and random data', () => {
    const passes = new Uint8Array(200_000);
    passes.fill(255, 1000, 150_000); // run length needs a 3-byte varint
    for (let i = 150_000; i < 151_000; i++) passes[i] = (i * 7919) % 256;
    expect(decodePasses(encodePasses(passes), passes.length)).toEqual(passes);
  });

  it('rejects corrupt data or the wrong length', () => {
    const encoded = encodePasses(new Uint8Array(50).fill(1));
    expect(decodePasses(encoded, 49)).toBeNull();
    expect(decodePasses(encoded, 51)).toBeNull();
    expect(decodePasses('!!!not base64', 50)).toBeNull();
    expect(decodePasses(btoa('\u0001'), 50)).toBeNull(); // value without a run length
  });
});

describe('saved run', () => {
  beforeEach(() => stubStorage());
  afterEach(() => vi.unstubAllGlobals());

  it('saves and loads', () => {
    saveRun(run());
    expect(loadRun()).toEqual(run());
  });

  it('ignores malformed data', () => {
    localStorage.setItem('vacuum-coverage.run.v1', JSON.stringify({ ...run(), spec: { cols: 3 } }));
    expect(loadRun()).toBeNull();
    localStorage.setItem('vacuum-coverage.run.v1', '{oops');
    expect(loadRun()).toBeNull();
  });
});

describe('canResume', () => {
  const now = Date.parse('2026-12-18T12:00:00.000Z');

  it('accepts a recent run on the same floor frame and grid', () => {
    expect(canResume(run(), { spec: { ...SPEC, originX: SPEC.originX + 1e-5 }, frameKey: 'scene' }, now)).toBe(true);
  });

  it('refuses a run with nothing painted', () => {
    expect(canResume(run({ percent: 0 }), { spec: SPEC, frameKey: 'scene' }, now)).toBe(false);
  });

  it('refuses an old run', () => {
    expect(canResume(run({ savedAt: '2026-12-17T20:00:00.000Z' }), { spec: SPEC, frameKey: 'scene' }, now)).toBe(false);
  });

  it('refuses a different floor frame or an unanchored manual floor', () => {
    expect(canResume(run({ frameKey: 'anchor:a' }), { spec: SPEC, frameKey: 'anchor:b' }, now)).toBe(false);
    expect(canResume(run({ frameKey: 'manual' }), { spec: SPEC, frameKey: 'manual' }, now)).toBe(false);
    expect(canResume(run({ frameKey: 'anchor:a' }), { spec: SPEC, frameKey: 'anchor:a' }, now)).toBe(true);
  });

  it('refuses a different room layout (e.g. after a new room scan)', () => {
    expect(canResume(run(), { spec: { ...SPEC, rows: 118 }, frameKey: 'scene' }, now)).toBe(false);
    expect(canResume(run(), { spec: { ...SPEC, originZ: -3.1 }, frameKey: 'scene' }, now)).toBe(false);
  });
});

describe('history', () => {
  beforeEach(() => stubStorage());
  afterEach(() => vi.unstubAllGlobals());

  const entry = (id: string, day: number, percent = 50): HistoryEntry => ({
    id,
    startedAt: new Date(Date.UTC(2026, 11, day, 10)).toISOString(),
    durationSeconds: 600,
    percent,
    areaM2: 20,
  });

  it('keeps entries newest first and updates a run in place', () => {
    recordHistory(entry('a', 10));
    recordHistory(entry('b', 12));
    recordHistory(entry('c', 11));
    recordHistory({ ...entry('b', 12), percent: 80 });
    const list = loadHistory();
    expect(list.map((e) => e.id)).toEqual(['b', 'c', 'a']);
    expect(list[0].percent).toBe(80);
  });

  it('leaves out runs with almost no coverage', () => {
    recordHistory(entry('tiny', 10, 0.4));
    expect(loadHistory()).toEqual([]);
    recordHistory(entry('x', 10, 30));
    recordHistory({ ...entry('x', 10), percent: 0 }); // e.g. reset straight away
    expect(loadHistory()).toEqual([]);
  });

  it(`keeps at most ${HISTORY_LIMIT} entries`, () => {
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) recordHistory({ ...entry(`r${i}`, 1), startedAt: new Date(Date.UTC(2026, 0, 1) + i * 864e5).toISOString() });
    const list = loadHistory();
    expect(list).toHaveLength(HISTORY_LIMIT);
    expect(list[0].id).toBe(`r${HISTORY_LIMIT + 4}`);
  });
});

describe('formatDuration', () => {
  it('formats minutes and hours', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(75.9)).toBe('1:15');
    expect(formatDuration(3725)).toBe('1:02:05');
  });
});
