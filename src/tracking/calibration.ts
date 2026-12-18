import { Matrix4, Vector3 } from 'three';
import { CONFIG } from '../config';
import type { FloorFrame } from '../room/floor-frame';
import type { Calibration, Hand } from '../settings';

export type CalibrationResult =
  | { ok: true; calibration: Calibration; headWidth: number }
  | { ok: false; error: string };

/**
 * Works out where the vacuum head is relative to the controller strapped to it.
 *
 * The user puts the head flat on the floor and touches its two ends with the
 * tip of the other controller. From the two touch points (projected onto the
 * floor) we get the head's centre, its width axis and its width. Expressing
 * the centre and the width axis in the vacuum controller's own space makes them
 * follow the vacuum from then on.
 *
 * The width axis is also the axis the wand pivots around when you push and
 * pull. A vector along it stays horizontal however steeply the wand is held,
 * which keeps the heading stable.
 *
 * @param endA first touched end of the head (reference space)
 * @param endB second touched end of the head (reference space)
 * @param vacuumPose vacuum controller grip pose at the time of the touches
 */
export function computeCalibration(
  endA: Vector3,
  endB: Vector3,
  vacuumPose: Matrix4,
  floor: FloorFrame,
  hand: Hand,
): CalibrationResult {
  const a = floor.pointToFloor(endA);
  const b = floor.pointToFloor(endB);
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const width = Math.hypot(dx, dz);
  const { min, max } = CONFIG.calibrationWidthRange;
  if (width < min) return { ok: false, error: `The two ends are only ${cm(width)} apart. Touch the two far ends of the head.` };
  if (width > max) return { ok: false, error: `The two ends are ${cm(width)} apart, wider than a vacuum head. Try again.` };

  // Head centre on the floor, and the width direction, in reference space.
  const centerRef = new Vector3((a.x + b.x) / 2, 0, (a.z + b.z) / 2).applyMatrix4(floor.floorToRef);
  const axisRef = new Vector3(dx / width, 0, dz / width).transformDirection(floor.floorToRef);

  // ...and in the vacuum controller's space.
  const toController = vacuumPose.clone().invert();
  const offset = centerRef.applyMatrix4(toController);
  if (offset.length() > CONFIG.calibrationMaxOffset) {
    return {
      ok: false,
      error: `The head is ${offset.length().toFixed(1)} m from the vacuum controller. Is the right controller set as the vacuum one?`,
    };
  }
  const axisLocal = axisRef.transformDirection(toController);

  return {
    ok: true,
    headWidth: Math.round(width * 100) / 100,
    calibration: {
      hand,
      headOffset: offset.toArray() as [number, number, number],
      widthAxisLocal: axisLocal.toArray() as [number, number, number],
      date: new Date().toISOString(),
    },
  };
}

function cm(m: number): string {
  return `${Math.round(m * 100)} cm`;
}
