import { CONFIG } from '../config';
import { boundsOf, pointInPolygon, type Bounds2, type P2 } from '../room/geometry';

/** Placement and size of a coverage grid in floor-local space. */
export interface GridSpec {
  /** Floor-local x/z of the grid's minimum corner. */
  originX: number;
  originZ: number;
  cols: number;
  rows: number;
  cellSize: number;
}

/**
 * The floor divided into small square cells, tracking which ones the vacuum
 * head has passed over.
 *
 * Plain typed arrays, no rendering: cell (col, row) is index `row * cols + col`,
 * with columns along floor x and rows along floor z. CoverageView turns these
 * arrays into a texture.
 */
export class CoverageGrid {
  /** 1 = floor that counts (inside the room and not under furniture), 0 = ignored. */
  readonly mask: Uint8Array;
  /** How many separate passes the head made over each cell (saturates at 255). */
  readonly passes: Uint8Array;
  /** When each cell was last under the head (s), to tell a new pass from a resting head. */
  private readonly lastHit: Float32Array;

  /** Number of cells that count (mask = 1). */
  readonly paintableCount: number;
  /** Number of counting cells with at least one pass. */
  coveredCount = 0;
  /** Set whenever cells change; the view clears it after uploading the texture. */
  dirty = true;

  constructor(
    readonly spec: GridSpec,
    mask: Uint8Array,
  ) {
    const n = spec.cols * spec.rows;
    if (mask.length !== n) throw new Error('mask size does not match grid');
    this.mask = mask;
    this.passes = new Uint8Array(n);
    this.lastHit = new Float32Array(n).fill(-1e9);
    let paintable = 0;
    for (let i = 0; i < n; i++) paintable += mask[i];
    this.paintableCount = paintable;
  }

  /**
   * Builds a grid covering the room outline (or a square around the origin if
   * there is none), with furniture footprints masked out.
   */
  static fromRoom(boundary: readonly P2[] | null, obstacles: readonly (readonly P2[])[], cellSize = CONFIG.cellSize): CoverageGrid {
    const half = CONFIG.manualGridSize / 2;
    const b: Bounds2 = boundary && boundary.length >= 3 ? boundsOf(boundary) : { minX: -half, maxX: half, minZ: -half, maxZ: half };

    const cols = Math.min(CONFIG.maxGridCells, Math.max(1, Math.ceil((b.maxX - b.minX) / cellSize)));
    const rows = Math.min(CONFIG.maxGridCells, Math.max(1, Math.ceil((b.maxZ - b.minZ) / cellSize)));
    const spec: GridSpec = { originX: b.minX, originZ: b.minZ, cols, rows, cellSize };

    const obstacleBounds = obstacles.map((o) => boundsOf(o));
    const mask = new Uint8Array(cols * rows);
    const p = { x: 0, z: 0 };
    for (let row = 0; row < rows; row++) {
      p.z = spec.originZ + (row + 0.5) * cellSize;
      for (let col = 0; col < cols; col++) {
        p.x = spec.originX + (col + 0.5) * cellSize;
        if (boundary && boundary.length >= 3 && !pointInPolygon(p, boundary)) continue;
        let blocked = false;
        for (let i = 0; i < obstacles.length && !blocked; i++) {
          const ob = obstacleBounds[i];
          if (p.x < ob.minX || p.x > ob.maxX || p.z < ob.minZ || p.z > ob.maxZ) continue;
          blocked = pointInPolygon(p, obstacles[i]);
        }
        if (!blocked) mask[row * cols + col] = 1;
      }
    }
    return new CoverageGrid(spec, mask);
  }

  /** Fraction (0–1) of the counting floor that has been covered. */
  get coverage(): number {
    return this.paintableCount ? this.coveredCount / this.paintableCount : 0;
  }

  /** Floor area that counts, in m². */
  get paintableArea(): number {
    return this.paintableCount * this.spec.cellSize ** 2;
  }

  /** True if both grids cover exactly the same cells (so passes can be carried over). */
  sameLayout(other: CoverageGrid): boolean {
    const a = this.spec;
    const b = other.spec;
    const eps = 1e-6;
    return a.cols === b.cols && a.rows === b.rows && a.cellSize === b.cellSize && Math.abs(a.originX - b.originX) < eps && Math.abs(a.originZ - b.originZ) < eps;
  }

  /** Copies pass counts from a grid with the same layout (e.g. after furniture changed). */
  copyPassesFrom(other: CoverageGrid): void {
    if (!this.sameLayout(other)) return;
    this.passes.set(other.passes);
    this.recount();
  }

  /** Replaces all pass counts (e.g. with a saved run's), and recounts the coverage. */
  loadPasses(passes: Uint8Array): void {
    if (passes.length !== this.passes.length) throw new Error('pass data does not match grid');
    this.passes.set(passes);
    this.lastHit.fill(-1e9);
    this.recount();
  }

  /** Index of the cell containing a floor-local point, or -1 if outside the grid. */
  cellIndexAt(x: number, z: number): number {
    const { originX, originZ, cols, rows, cellSize } = this.spec;
    const col = Math.floor((x - originX) / cellSize);
    const row = Math.floor((z - originZ) / cellSize);
    if (col < 0 || row < 0 || col >= cols || row >= rows) return -1;
    return row * cols + col;
  }

  /**
   * Marks every cell whose centre lies under an oriented rectangle (the vacuum
   * head) as hit at time `timeS`.
   *
   * @param center rectangle centre (floor-local)
   * @param widthAxis unit vector along the rectangle's width
   * @returns how many counting cells became covered for the first time
   */
  stampRect(center: P2, widthAxis: P2, width: number, depth: number, timeS: number): number {
    const { originX, originZ, cols, rows, cellSize } = this.spec;
    const hw = width / 2;
    const hd = depth / 2;
    const dx = -widthAxis.z; // depth axis = width axis turned 90°
    const dz = widthAxis.x;

    // Axis-aligned bounds of the rotated rectangle, in cells.
    const ex = Math.abs(widthAxis.x) * hw + Math.abs(dx) * hd;
    const ez = Math.abs(widthAxis.z) * hw + Math.abs(dz) * hd;
    const col0 = Math.max(0, Math.floor((center.x - ex - originX) / cellSize));
    const col1 = Math.min(cols - 1, Math.floor((center.x + ex - originX) / cellSize));
    const row0 = Math.max(0, Math.floor((center.z - ez - originZ) / cellSize));
    const row1 = Math.min(rows - 1, Math.floor((center.z + ez - originZ) / cellSize));

    let newlyCovered = 0;
    for (let row = row0; row <= row1; row++) {
      const pz = originZ + (row + 0.5) * cellSize - center.z;
      for (let col = col0; col <= col1; col++) {
        const px = originX + (col + 0.5) * cellSize - center.x;
        // Cell centre in rectangle coordinates: inside if within half-width and half-depth.
        if (Math.abs(px * widthAxis.x + pz * widthAxis.z) > hw) continue;
        if (Math.abs(px * dx + pz * dz) > hd) continue;
        newlyCovered += this.hit(row * cols + col, timeS);
      }
    }
    return newlyCovered;
  }

  /** Clears all coverage. */
  reset(): void {
    this.passes.fill(0);
    this.lastHit.fill(-1e9);
    this.coveredCount = 0;
    this.dirty = true;
  }

  private hit(i: number, timeS: number): number {
    const isNewPass = timeS - this.lastHit[i] > CONFIG.passGapSeconds;
    this.lastHit[i] = timeS;
    if (!isNewPass) return 0;
    const first = this.passes[i] === 0;
    if (this.passes[i] < 255) this.passes[i]++;
    this.dirty = true;
    if (first && this.mask[i]) {
      this.coveredCount++;
      return 1;
    }
    return 0;
  }

  private recount(): void {
    let covered = 0;
    for (let i = 0; i < this.passes.length; i++) if (this.passes[i] && this.mask[i]) covered++;
    this.coveredCount = covered;
    this.dirty = true;
  }
}
