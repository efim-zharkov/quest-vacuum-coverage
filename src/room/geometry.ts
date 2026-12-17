/**
 * Small, dependency-free 2D geometry helpers for shapes on the floor plane.
 *
 * Floor coordinates use (x, z): the floor frame's x and z axes, in metres.
 * Keeping the 3D axis names avoids mixing up "y" (height) with a 2D y.
 */
export interface P2 {
  x: number;
  z: number;
}

export interface Bounds2 {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * Removes the repeated closing vertex that some runtimes include, and any
 * consecutive near-duplicate vertices.
 */
export function cleanPolygon(points: readonly P2[], epsilon = 1e-4): P2[] {
  const out: P2[] = [];
  for (const p of points) {
    const prev = out[out.length - 1];
    if (!prev || Math.abs(prev.x - p.x) > epsilon || Math.abs(prev.z - p.z) > epsilon) {
      out.push({ x: p.x, z: p.z });
    }
  }
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.abs(first.x - last.x) <= epsilon && Math.abs(first.z - last.z) <= epsilon) out.pop();
  }
  return out;
}

/** Absolute polygon area (m²), via the shoelace formula. */
export function polygonArea(points: readonly P2[]): number {
  let twice = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    twice += a.x * b.z - b.x * a.z;
  }
  return Math.abs(twice) / 2;
}

/** Axis-aligned bounds of a point set. */
export function boundsOf(points: readonly P2[]): Bounds2 {
  const b: Bounds2 = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const p of points) {
    if (p.x < b.minX) b.minX = p.x;
    if (p.x > b.maxX) b.maxX = p.x;
    if (p.z < b.minZ) b.minZ = p.z;
    if (p.z > b.maxZ) b.maxZ = p.z;
  }
  return b;
}

/** Arithmetic mean of the vertices; good enough as an "inside point" for convex shapes. */
export function centroid(points: readonly P2[]): P2 {
  let x = 0;
  let z = 0;
  for (const p of points) {
    x += p.x;
    z += p.z;
  }
  return { x: x / points.length, z: z / points.length };
}

/**
 * Convex hull (Andrew's monotone chain). Returns vertices counter-clockwise
 * when viewed with +x right and +z down, without a repeated closing point.
 */
export function convexHull(points: readonly P2[]): P2[] {
  const pts = [...points].sort((a, b) => a.x - b.x || a.z - b.z);
  if (pts.length <= 2) return pts;
  const cross = (o: P2, a: P2, b: P2) => (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);
  const lower: P2[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: P2[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** Even-odd point-in-polygon test. Works for convex and concave polygons. */
export function pointInPolygon(p: P2, poly: readonly P2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}
