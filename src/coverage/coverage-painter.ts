import { CONFIG } from '../config';
import type { P2 } from '../room/geometry';
import type { HeadFootprint } from '../tracking/vacuum-tracker';
import type { CoverageGrid } from './coverage-grid';

/** Why the painter is or isn't painting this frame (shown on the status panel). */
export type PaintState =
  | 'painting'
  /** Paused by the user. */
  | 'paused'
  /** Vacuum controller not visible to the headset cameras. */
  | 'lost'
  /** Tracked point is too high above the floor (vacuum lifted or carried). */
  | 'lifted'
  /** No grid yet (still looking for the room). */
  | 'waiting';

/**
 * Feeds the head footprint into the coverage grid every frame.
 *
 * At walking speed the head moves a few cm per frame, and when the headset
 * drops frames it can move more. Stamping only the current rectangle would
 * leave gaps, so the painter also stamps intermediate rectangles along the
 * straight path from the previous frame, interpolating position and heading.
 */
export class CoveragePainter {
  paused = false;
  private prev: { center: P2; axis: P2 } | null = null;

  /**
   * @param maxHeight don't paint while the head is higher than this above the floor (m)
   */
  update(grid: CoverageGrid | null, fp: HeadFootprint | null, timeS: number, maxHeight: number = CONFIG.maxPaintHeight): PaintState {
    const state = this.stateFor(grid, fp, maxHeight);
    if (state !== 'painting' || !grid || !fp) {
      this.prev = null; // never bridge across a gap in painting
      return state;
    }

    const cur = { center: fp.center, axis: fp.widthAxis };
    let prev = this.prev;
    const dist = prev ? Math.hypot(cur.center.x - prev.center.x, cur.center.z - prev.center.z) : 0;
    if (dist > CONFIG.teleportDistance) prev = null; // tracking jump: don't paint a line across the room

    if (!prev) {
      grid.stampRect(cur.center, cur.axis, fp.width, fp.depth, timeS);
    } else {
      // The rectangle looks the same rotated by 180°, so take the shorter way round.
      let pa = prev.axis;
      if (pa.x * cur.axis.x + pa.z * cur.axis.z < 0) pa = { x: -pa.x, z: -pa.z };
      // Enough steps that consecutive stamps overlap: by position and by how far the head's ends swing.
      const swing = Math.hypot(cur.axis.x - pa.x, cur.axis.z - pa.z) * (fp.width / 2);
      const step = grid.spec.cellSize / 2;
      const steps = Math.min(64, Math.max(1, Math.ceil(Math.max(dist, swing) / step)));
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const ax = pa.x + (cur.axis.x - pa.x) * t;
        const az = pa.z + (cur.axis.z - pa.z) * t;
        const len = Math.hypot(ax, az) || 1;
        grid.stampRect(
          { x: prev.center.x + (cur.center.x - prev.center.x) * t, z: prev.center.z + (cur.center.z - prev.center.z) * t },
          { x: ax / len, z: az / len },
          fp.width,
          fp.depth,
          timeS,
        );
      }
    }
    this.prev = cur;
    return 'painting';
  }

  private stateFor(grid: CoverageGrid | null, fp: HeadFootprint | null, maxHeight: number): PaintState {
    if (!grid) return 'waiting';
    if (this.paused) return 'paused';
    if (!fp || !fp.tracked) return 'lost';
    if (fp.heightAboveFloor > maxHeight) return 'lifted';
    return 'painting';
  }
}
