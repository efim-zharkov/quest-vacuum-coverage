import type { GridSpec } from '../coverage/coverage-grid';

/**
 * What survives between visits, in the browser's localStorage (on the headset):
 *  - the current vacuuming run (coverage + time), so you can continue it;
 *  - a short history of past runs (date, % covered, duration).
 *
 * The coverage is stored in floor-local coordinates together with the key of
 * the floor frame it was painted in ("scene", or the persistent anchor's id),
 * so it is only offered again when it will land on the same physical floor.
 */

const RUN_KEY = 'vacuum-coverage.run.v1';
const HISTORY_KEY = 'vacuum-coverage.history.v1';

/** How many runs the history keeps. */
export const HISTORY_LIMIT = 30;
/** Runs below this coverage aren't worth a history entry (e.g. a quick test, or reset at once). */
export const HISTORY_MIN_PERCENT = 1;
/** A saved run is offered for "Continue" for this long after it was last saved. */
export const RESUME_MAX_AGE_HOURS = 12;

/** The run in progress (or the last one), as saved. */
export interface SavedRun {
  v: 1;
  /** Random id; the matching history entry has the same id. */
  id: string;
  /** ISO dates. */
  startedAt: string;
  savedAt: string;
  /** Vacuuming time so far (paused time excluded), seconds. */
  activeSeconds: number;
  /** Floor frame the coverage was painted in: "scene" or "anchor:<uuid>". */
  frameKey: string;
  spec: GridSpec;
  /** Pass count per cell, run-length encoded (see encodePasses). */
  passes: string;
  percent: number;
  areaM2: number;
}

/** One past run, for the history list. */
export interface HistoryEntry {
  id: string;
  /** ISO date the run started. */
  startedAt: string;
  durationSeconds: number;
  percent: number;
  /** Floor area that counts, m². */
  areaM2: number;
}

// ---------------------------------------------------------------------------
// Pass-count encoding
// ---------------------------------------------------------------------------

/**
 * Run-length encodes pass counts (most cells are 0, and painted ones come in
 * strips), then base64 for storage. Each run is the value (1 byte) followed by
 * its length as a LEB128 varint. A 5 × 6 m room typically stores in a few KB.
 */
export function encodePasses(passes: Uint8Array): string {
  const bytes: number[] = [];
  let i = 0;
  while (i < passes.length) {
    const value = passes[i];
    let run = 1;
    while (i + run < passes.length && passes[i + run] === value) run++;
    bytes.push(value);
    for (let n = run; ; ) {
      const low = n & 0x7f;
      n >>>= 7;
      if (n === 0) {
        bytes.push(low);
        break;
      }
      bytes.push(low | 0x80);
    }
    i += run;
  }
  let binary = '';
  for (let j = 0; j < bytes.length; j += 0x8000) binary += String.fromCharCode(...bytes.slice(j, j + 0x8000));
  return btoa(binary);
}

/** Inverse of encodePasses. Returns null if the data is corrupt or not `length` cells long. */
export function decodePasses(encoded: string, length: number): Uint8Array | null {
  let binary: string;
  try {
    binary = atob(encoded);
  } catch {
    return null;
  }
  const out = new Uint8Array(length);
  let o = 0;
  let i = 0;
  while (i < binary.length) {
    const value = binary.charCodeAt(i++);
    let run = 0;
    let shift = 0;
    for (;;) {
      if (i >= binary.length || shift > 28) return null;
      const b = binary.charCodeAt(i++);
      run |= (b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7;
    }
    if (run <= 0 || o + run > length) return null;
    out.fill(value, o, o + run);
    o += run;
  }
  return o === length ? out : null;
}

// ---------------------------------------------------------------------------
// Current run
// ---------------------------------------------------------------------------

export function loadRun(): SavedRun | null {
  const run = readJson(RUN_KEY) as Partial<SavedRun> | null;
  if (!run || run.v !== 1 || typeof run.id !== 'string' || typeof run.passes !== 'string' || typeof run.frameKey !== 'string') return null;
  const s = run.spec;
  if (!s || ![s.originX, s.originZ, s.cellSize].every(Number.isFinite) || !(s.cols > 0) || !(s.rows > 0)) return null;
  if (!Number.isFinite(run.activeSeconds) || typeof run.savedAt !== 'string' || typeof run.startedAt !== 'string') return null;
  return run as SavedRun;
}

export function saveRun(run: SavedRun): void {
  writeJson(RUN_KEY, run);
}

export function clearRun(): void {
  try {
    localStorage.removeItem(RUN_KEY);
  } catch {
    // ignore
  }
}

/**
 * Whether a saved run can be continued now: it must have some coverage, be
 * recent, painted in the same floor frame, and on a grid with exactly the same layout.
 */
export function canResume(run: SavedRun, current: { spec: GridSpec; frameKey: string }, now = Date.now()): boolean {
  if (!(run.percent > 0)) return false;
  const ageHours = (now - Date.parse(run.savedAt)) / 3.6e6;
  if (!(ageHours >= 0 && ageHours <= RESUME_MAX_AGE_HOURS)) return false;
  if (run.frameKey !== current.frameKey || current.frameKey === 'manual') return false;
  const a = run.spec;
  const b = current.spec;
  const eps = 1e-3; // 1 mm: the same scan gives the same outline, up to float noise
  return a.cols === b.cols && a.rows === b.rows && a.cellSize === b.cellSize && Math.abs(a.originX - b.originX) < eps && Math.abs(a.originZ - b.originZ) < eps;
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

/** Past runs, newest first. */
export function loadHistory(): HistoryEntry[] {
  const list = readJson(HISTORY_KEY);
  if (!Array.isArray(list)) return [];
  return list.filter(
    (e: Partial<HistoryEntry>) =>
      e && typeof e.id === 'string' && typeof e.startedAt === 'string' && Number.isFinite(e.durationSeconds) && Number.isFinite(e.percent) && Number.isFinite(e.areaM2),
  );
}

/**
 * Adds or updates a run's history entry (matched by id), keeping the list
 * newest first and at most HISTORY_LIMIT long. Runs below
 * HISTORY_MIN_PERCENT are left out (and removed if they were in).
 */
export function recordHistory(entry: HistoryEntry): HistoryEntry[] {
  let list = loadHistory().filter((e) => e.id !== entry.id);
  if (entry.percent >= HISTORY_MIN_PERCENT) list.push(entry);
  list.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  list = list.slice(0, HISTORY_LIMIT);
  writeJson(HISTORY_KEY, list);
  return list;
}

// ---------------------------------------------------------------------------
// Formatting helpers (shared by the menu and the landing page)
// ---------------------------------------------------------------------------

/** 75 → "1:15", 3725 → "1:02:05". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** e.g. "Fri 18 Dec, 14:05" in the headset's locale. */
export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '?';
  return d.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** A random id for a new run. */
export function newRunId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `run-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// ---------------------------------------------------------------------------

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode / storage full: this run just won't persist.
  }
}
