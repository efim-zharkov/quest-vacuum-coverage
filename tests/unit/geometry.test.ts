import { describe, expect, it } from 'vitest';
import { boundsOf, cleanPolygon, convexHull, pointInPolygon, polygonArea } from '../../src/room/geometry';

const square = [
  { x: 0, z: 0 },
  { x: 2, z: 0 },
  { x: 2, z: 3 },
  { x: 0, z: 3 },
];

describe('cleanPolygon', () => {
  it('drops a repeated closing vertex and consecutive duplicates', () => {
    const closed = [...square, { x: 0, z: 0 }];
    const withDupes = [square[0], square[1], { x: 2, z: 0.00001 }, square[2], square[3]];
    expect(cleanPolygon(closed)).toEqual(square);
    expect(cleanPolygon(withDupes)).toHaveLength(4);
  });
});

describe('polygonArea', () => {
  it('is orientation independent', () => {
    expect(polygonArea(square)).toBeCloseTo(6);
    expect(polygonArea([...square].reverse())).toBeCloseTo(6);
  });
});

describe('convexHull', () => {
  it('returns the 4 corners of a box footprint given all 8 box vertices', () => {
    const box = [0, 1].flatMap(() => square); // top and bottom faces project onto the same 4 points
    const hull = convexHull([...box, { x: 1, z: 1 }]);
    expect(hull).toHaveLength(4);
    expect(polygonArea(hull)).toBeCloseTo(6);
  });
});

describe('pointInPolygon', () => {
  it('handles concave (L-shaped) rooms', () => {
    const lShape = [
      { x: 0, z: 0 },
      { x: 4, z: 0 },
      { x: 4, z: 2 },
      { x: 2, z: 2 },
      { x: 2, z: 4 },
      { x: 0, z: 4 },
    ];
    expect(pointInPolygon({ x: 1, z: 1 }, lShape)).toBe(true);
    expect(pointInPolygon({ x: 1, z: 3 }, lShape)).toBe(true);
    expect(pointInPolygon({ x: 3, z: 3 }, lShape)).toBe(false);
  });
});

describe('boundsOf', () => {
  it('computes the axis-aligned bounds', () => {
    expect(boundsOf(square)).toEqual({ minX: 0, maxX: 2, minZ: 0, maxZ: 3 });
  });
});
