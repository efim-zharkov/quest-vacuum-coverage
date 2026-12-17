import { BufferGeometry, Float32BufferAttribute, ShapeUtils, Vector2 } from 'three';
import type { P2 } from '../room/geometry';

/**
 * Geometry builders for flat shapes lying in the floor plane (y = 0, normal +y).
 * WebGL lines are 1 px wide on Quest and hard to see, so outlines are built as
 * thin ribbons of triangles instead.
 */

/** A closed outline of the polygon, `width` metres wide. */
export function ribbonLoopGeometry(points: readonly P2[], width: number): BufferGeometry {
  const positions: number[] = [];
  const half = width / 2;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (len < 1e-6) continue;
    // Edge normal in the floor plane, and a small extension so corners overlap.
    const nx = (-(b.z - a.z) / len) * half;
    const nz = ((b.x - a.x) / len) * half;
    const ex = ((b.x - a.x) / len) * half;
    const ez = ((b.z - a.z) / len) * half;
    const a0 = [a.x - ex + nx, 0, a.z - ez + nz];
    const a1 = [a.x - ex - nx, 0, a.z - ez - nz];
    const b0 = [b.x + ex + nx, 0, b.z + ez + nz];
    const b1 = [b.x + ex - nx, 0, b.z + ez - nz];
    positions.push(...a0, ...a1, ...b0, ...b0, ...a1, ...b1);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  return geometry;
}

/** A filled polygon (convex or concave, no holes). */
export function polygonFillGeometry(points: readonly P2[]): BufferGeometry {
  const contour = points.map((p) => new Vector2(p.x, p.z));
  const triangles = ShapeUtils.triangulateShape(contour, []);
  const positions: number[] = [];
  for (const p of points) positions.push(p.x, 0, p.z);
  const index: number[] = [];
  for (const [a, b, c] of triangles) index.push(a, b, c);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setIndex(index);
  return geometry;
}
