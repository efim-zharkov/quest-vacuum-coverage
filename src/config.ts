/**
 * Fixed tuning constants. Anything the user can change at runtime lives in
 * `settings.ts` instead.
 */
export const CONFIG = {
  /**
   * How long to wait after the session starts for the browser to report scene
   * planes before falling back to a manual floor. Meta recommends 2–3 s.
   */
  sceneWaitMs: 3000,

  /** Overlays float this far above the floor so they never z-fight with it. */
  overlayLift: 0.004,

  /**
   * Scene labels that describe the room's structure. Everything else (couch,
   * bed, table, shelf, plant, other, ...) is treated as a potential obstacle.
   */
  structuralLabels: new Set([
    'floor',
    'ceiling',
    'wall',
    'wall art',
    'window',
    'door',
    'door frame',
    'global mesh',
    'invisible wall face',
    'inner wall face',
  ]),

  /**
   * A furniture volume only masks the floor if its lowest point is at most this
   * high. Keeps wall-mounted things (TV, shelves) from hiding floor you can
   * vacuum under.
   */
  obstacleMaxBottom: 0.3,

  /** Footprints smaller than this (m²) are ignored as noise. */
  obstacleMinArea: 0.01,

  /** Preferred display refresh rates, best first. */
  preferredFrameRates: [90, 72],

  /** Manual floor height adjustment speed with the thumbstick (m/s). */
  manualFloorSpeed: 0.05,

  /**
   * If the controller's width axis is this close to vertical (its horizontal
   * part is shorter than this fraction of its length, 0.3 ≈ within 17° of
   * vertical), keep the previous heading instead of trusting a noisy projection.
   */
  minAxisHorizontal: 0.3,

  // --- Coverage painting -------------------------------------------------

  /** Size of one coverage cell (m). 5 cm ≈ the bristle strip of a floor head. */
  cellSize: 0.05,

  /** Without a room outline (manual floor), paint inside a square this big (m) around the start point. */
  manualGridSize: 10,

  /** Hard cap on grid size per side (cells), so a huge scan can't eat memory. */
  maxGridCells: 400,

  /**
   * A cell counts a new pass only if the head left it for at least this long
   * (s). Stops a resting or jittering head from inflating the pass count.
   */
  passGapSeconds: 0.6,

  /**
   * Movements bigger than this between two frames (m) are treated as a
   * tracking jump: we don't paint the straight line in between.
   */
  teleportDistance: 0.5,

  /**
   * Don't paint while the tracked point is higher than this above the floor
   * (m): vacuum lifted or carried. Before calibration the tracked point is the
   * controller itself, which sits somewhere up the wand, hence the generous limit.
   */
  maxPaintHeight: 0.5,
  /** Same, once calibrated: the tracked point is then the head itself, on the floor. */
  maxPaintHeightCalibrated: 0.15,

  // --- Calibration ---------------------------------------------------------

  /** Accepted distance between the two touched head ends (m). */
  calibrationWidthRange: { min: 0.08, max: 0.7 },
  /** The vacuum controller may move at most this much between the two touches (m). */
  calibrationMaxDrift: 0.03,
  /** Reject calibrations where the head is further than this from the vacuum controller (m). */
  calibrationMaxOffset: 1.5,

  // --- Runs and saving ------------------------------------------------------

  /** Save the run (coverage + time) this often while vacuuming (s). */
  saveIntervalSeconds: 10,
  /** The run timer adds at most this much per frame (s), so gaps (headset off) don't count. */
  maxTimerStepSeconds: 0.5,

  /** Holding the menu thumbstick down this long (s) resets the coverage. */
  resetHoldSeconds: 1.5,
} as const;
