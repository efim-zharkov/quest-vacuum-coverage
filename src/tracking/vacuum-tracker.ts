import { Matrix4, Vector3 } from 'three';
import { CONFIG } from '../config';
import type { FloorFrame } from '../room/floor-frame';
import type { P2 } from '../room/geometry';
import type { Calibration, Hand } from '../settings';

/** Where the vacuum head is on the floor this frame (floor-local coordinates). */
export interface HeadFootprint {
  /** Centre of the head on the floor. */
  center: P2;
  /** Unit vector along the head's width (side to side), in the floor plane. */
  widthAxis: P2;
  width: number;
  depth: number;
  /** Height of the tracked point above the floor (m), for diagnostics. */
  heightAboveFloor: number;
  /** False when the controller is lost or only estimated (out of camera view). */
  tracked: boolean;
}

/**
 * Projects the vacuum-mounted controller onto the floor and models the vacuum
 * head as a rectangle there.
 *
 * Two parameters describe how the controller sits on the vacuum. The
 * calibration sets them; without one they assume the controller sits right
 * above the head:
 *  - `headOffset`: the head centre, in the controller's own (grip) space.
 *  - `widthAxisLocal`: the controller-space direction that runs along the head's
 *    width. Defaults to the controller's +x ("right"), which points sideways for
 *    most ways of strapping it to a vacuum wand.
 */
export class VacuumTracker {
  readonly headOffset = new Vector3(0, 0, 0);
  readonly widthAxisLocal = new Vector3(1, 0, 0);

  /** True when a calibration for the current vacuum controller is applied. */
  calibrated = false;

  private axis: P2 = { x: 1, z: 0 };
  private last: HeadFootprint | null = null;
  private readonly tmpP = new Vector3();
  private readonly tmpD = new Vector3();

  /**
   * Uses a stored calibration, or the uncalibrated defaults if there is none
   * or it was made with the other controller.
   */
  applyCalibration(calibration: Calibration | null, vacuumHand: Hand): void {
    if (calibration && calibration.hand === vacuumHand) {
      this.headOffset.fromArray(calibration.headOffset);
      this.widthAxisLocal.fromArray(calibration.widthAxisLocal).normalize();
      this.calibrated = true;
    } else {
      this.headOffset.set(0, 0, 0);
      this.widthAxisLocal.set(1, 0, 0);
      this.calibrated = false;
    }
  }

  /**
   * @param controllerPose grip pose in reference space, or null if not available
   * @param tracked whether the pose is optically tracked (not emulated/IMU-only)
   */
  update(
    controllerPose: Matrix4 | null,
    tracked: boolean,
    floor: FloorFrame,
    size: { width: number; depth: number },
  ): HeadFootprint | null {
    if (!controllerPose) {
      if (this.last) this.last = { ...this.last, tracked: false };
      return this.last;
    }

    // Head centre: offset in controller space → reference space → floor space.
    const head = floor.pointToFloor(this.tmpP.copy(this.headOffset).applyMatrix4(controllerPose), this.tmpP);

    // Heading: the head's width axis, flattened onto the floor. If that axis is
    // close to vertical its projection is unreliable, so keep the last heading.
    const dir = floor.dirToFloor(this.tmpD.copy(this.widthAxisLocal).transformDirection(controllerPose), this.tmpD);
    const horizontal = Math.hypot(dir.x, dir.z);
    if (horizontal > CONFIG.minAxisHorizontal) {
      this.axis = { x: dir.x / horizontal, z: dir.z / horizontal };
    }

    this.last = {
      center: { x: head.x, z: head.z },
      widthAxis: this.axis,
      width: size.width,
      depth: size.depth,
      heightAboveFloor: head.y,
      tracked,
    };
    return this.last;
  }
}

/** The four corners of a head footprint, in order around the rectangle. */
export function footprintCorners(fp: HeadFootprint): P2[] {
  const w = fp.widthAxis;
  const d = { x: -w.z, z: w.x }; // perpendicular: front-to-back
  const hw = fp.width / 2;
  const hd = fp.depth / 2;
  const c = fp.center;
  return [
    { x: c.x - w.x * hw - d.x * hd, z: c.z - w.z * hw - d.z * hd },
    { x: c.x + w.x * hw - d.x * hd, z: c.z + w.z * hw - d.z * hd },
    { x: c.x + w.x * hw + d.x * hd, z: c.z + w.z * hw + d.z * hd },
    { x: c.x - w.x * hw + d.x * hd, z: c.z - w.z * hw + d.z * hd },
  ];
}
