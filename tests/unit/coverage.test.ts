import { describe, expect, it } from 'vitest';
import { CONFIG } from '../../src/config';
import { CoverageGrid } from '../../src/coverage/coverage-grid';
import { CoveragePainter } from '../../src/coverage/coverage-painter';
import type { HeadFootprint } from '../../src/tracking/vacuum-tracker';

// A 2 × 1 m room with a 0.5 × 0.5 m "couch" in one corner.
const room = [
  { x: 0, z: 0 },
  { x: 2, z: 0 },
  { x: 2, z: 1 },
  { x: 0, z: 1 },
];
const couch = [
  { x: 1.5, z: 0.5 },
  { x: 2, z: 0.5 },
  { x: 2, z: 1 },
  { x: 1.5, z: 1 },
];
const X = { x: 1, z: 0 }; // head width along +x

function head(x: number, z: number, extra: Partial<HeadFootprint> = {}): HeadFootprint {
  return { center: { x, z }, widthAxis: X, width: 0.25, depth: 0.08, heightAboveFloor: 0.1, tracked: true, ...extra };
}

describe('CoverageGrid.fromRoom', () => {
  it('sizes the grid to the room and masks out furniture', () => {
    const grid = CoverageGrid.fromRoom(room, [couch]);
    expect(grid.spec.cols).toBe(40);
    expect(grid.spec.rows).toBe(20);
    // 2 m² of floor minus a 0.25 m² couch = 1.75 m² = 700 cells of 5 cm.
    expect(grid.paintableCount).toBe(700);
    expect(grid.paintableArea).toBeCloseTo(1.75);
    expect(grid.mask[grid.cellIndexAt(1.75, 0.75)]).toBe(0); // under the couch
    expect(grid.mask[grid.cellIndexAt(0.5, 0.5)]).toBe(1);
  });

  it('uses a square around the origin without a room outline', () => {
    const grid = CoverageGrid.fromRoom(null, []);
    expect(grid.spec.cols * CONFIG.cellSize).toBeCloseTo(CONFIG.manualGridSize);
    expect(grid.cellIndexAt(0, 0)).toBeGreaterThanOrEqual(0);
  });
});

describe('CoverageGrid.stampRect', () => {
  it('covers the cells under a 25 × 8 cm head', () => {
    const grid = CoverageGrid.fromRoom(room, []);
    // x on a cell centre: 5 columns within ±12.5 cm; z on a row boundary: 2 rows within ±4 cm.
    const newly = grid.stampRect({ x: 0.525, z: 0.5 }, X, 0.25, 0.08, 0);
    expect(newly).toBe(10);
    expect(grid.coveredCount).toBe(10);
    expect(grid.coverage).toBeCloseTo(10 / 800);
  });

  it('follows the head orientation', () => {
    const grid = CoverageGrid.fromRoom(room, []);
    grid.stampRect({ x: 0.525, z: 0.525 }, { x: 0, z: 1 }, 0.25, 0.08, 0); // turned 90°
    expect(grid.passes[grid.cellIndexAt(0.525, 0.625)]).toBe(1); // 10 cm along the width (z): inside
    expect(grid.passes[grid.cellIndexAt(0.625, 0.525)]).toBe(0); // 10 cm along the depth (x): outside
  });

  it('does not count cells under furniture', () => {
    const grid = CoverageGrid.fromRoom(room, [couch]);
    expect(grid.stampRect({ x: 1.75, z: 0.75 }, X, 0.25, 0.08, 0)).toBe(0);
    expect(grid.coveredCount).toBe(0);
  });

  it('counts a new pass only after the head has left a cell', () => {
    const grid = CoverageGrid.fromRoom(room, []);
    const c = { x: 0.525, z: 0.5 };
    const i = grid.cellIndexAt(0.525, 0.525);
    grid.stampRect(c, X, 0.25, 0.08, 0);
    grid.stampRect(c, X, 0.25, 0.08, 0.1); // resting: same pass
    grid.stampRect(c, X, 0.25, 0.08, 0.2);
    expect(grid.passes[i]).toBe(1);
    grid.stampRect(c, X, 0.25, 0.08, 0.2 + CONFIG.passGapSeconds + 0.1); // came back
    expect(grid.passes[i]).toBe(2);
    expect(grid.coveredCount).toBe(10); // still 10 distinct cells
  });

  it('carries passes over to a grid with the same layout, and resets', () => {
    const a = CoverageGrid.fromRoom(room, []);
    a.stampRect({ x: 0.525, z: 0.5 }, X, 0.25, 0.08, 0);
    const b = CoverageGrid.fromRoom(room, [couch]);
    b.copyPassesFrom(a);
    expect(b.coveredCount).toBe(10);
    b.reset();
    expect(b.coveredCount).toBe(0);
    expect(b.passes.every((p) => p === 0)).toBe(true);
  });
});

describe('CoveragePainter', () => {
  it('fills the path between frames when the head moves fast', () => {
    const grid = CoverageGrid.fromRoom(room, []);
    const painter = new CoveragePainter();
    painter.update(grid, head(0.225, 0.5), 0);
    painter.update(grid, head(0.225, 0.9), 0.016); // 40 cm in one frame, head moving along z
    // The swept strip, z 0.46–0.94, has no holes: every row centre in it is covered.
    for (let z = 0.475; z < 0.94; z += 0.05) {
      expect(grid.passes[grid.cellIndexAt(0.225, z)], `z=${z}`).toBe(1);
    }
    expect(grid.coveredCount).toBe(5 * 10); // 5 columns × 10 rows
  });

  it('does not bridge a tracking jump or a gap in tracking', () => {
    const grid = CoverageGrid.fromRoom(room, []);
    const painter = new CoveragePainter();
    painter.update(grid, head(0.2, 0.2), 0);
    painter.update(grid, head(1.2, 0.2), 0.016); // 1 m jump
    expect(grid.passes[grid.cellIndexAt(0.7, 0.2)]).toBe(0);

    painter.update(grid, head(1.2, 0.8, { tracked: false }), 0.03);
    expect(painter.update(grid, head(0.2, 0.8), 0.05)).toBe('painting');
    expect(grid.passes[grid.cellIndexAt(0.7, 0.8)]).toBe(0);
  });

  it('does not paint while paused, lost or lifted', () => {
    const grid = CoverageGrid.fromRoom(room, []);
    const painter = new CoveragePainter();
    expect(painter.update(grid, head(0.5, 0.5, { tracked: false }), 0)).toBe('lost');
    expect(painter.update(grid, head(0.5, 0.5, { heightAboveFloor: 0.9 }), 0)).toBe('lifted');
    painter.paused = true;
    expect(painter.update(grid, head(0.5, 0.5), 0)).toBe('paused');
    expect(painter.update(null, head(0.5, 0.5), 0)).toBe('waiting');
    expect(grid.coveredCount).toBe(0);
  });
});
