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
   * If the controller's width axis is within this many degrees of vertical, we
   * keep the previous heading instead of trusting a noisy projection.
   */
  minAxisHorizontal: 0.3,
} as const;
