import { Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { FloorFrame } from '../../src/room/floor-frame';
import { footprintCorners, VacuumTracker } from '../../src/tracking/vacuum-tracker';

const SIZE = { width: 0.25, depth: 0.08 };

function pose(position: Vector3, rotation = new Quaternion()): Matrix4 {
  return new Matrix4().compose(position, rotation, new Vector3(1, 1, 1));
}

describe('FloorFrame', () => {
  it('flips a downward-facing plane so +y is up', () => {
    const down = pose(new Vector3(0, 0.02, 0), new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI));
    const floor = new FloorFrame();
    floor.setFromPlaneMatrix(down.elements);
    expect(floor.pointToFloor(new Vector3(0, 1.02, 0)).y).toBeCloseTo(1);
  });
});

describe('FloorFrame manual mode', () => {
  it('sits the manual floor on its anchor pose, at the adjusted height', () => {
    // Anchor 2 m to the right, turned 90°: as if this session's origin is elsewhere.
    const anchor = pose(new Vector3(2, 0, -1), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2));
    const floor = new FloorFrame();
    floor.setManual(0.03, anchor);
    // Floor-local (1, 0, 0) is 1 m along the anchor's x axis, which now points along -z.
    const p = new Vector3(1, 0, 0).applyMatrix4(floor.floorToRef);
    expect(p.x).toBeCloseTo(2);
    expect(p.y).toBeCloseTo(0.03);
    expect(p.z).toBeCloseTo(-2);
    expect(floor.pointToFloor(new Vector3(2, 0.13, -1)).y).toBeCloseTo(0.1);
  });
});

describe('VacuumTracker', () => {
  it('projects the controller straight down onto a tilted-axis scene floor', () => {
    // Scene floor 2 cm above local-floor origin, rotated 30° about +y, offset in x/z.
    const floorPose = pose(new Vector3(1, 0.02, -2), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 6));
    const floor = new FloorFrame();
    floor.setFromPlaneMatrix(floorPose.elements);

    const controller = pose(new Vector3(0.5, 0.3, -1));
    const fp = new VacuumTracker().update(controller, true, floor, SIZE)!;

    // Back in reference space, the head centre is directly below the controller, on the floor.
    const centerRef = new Vector3(fp.center.x, 0, fp.center.z).applyMatrix4(floorPose);
    expect(centerRef.x).toBeCloseTo(0.5);
    expect(centerRef.y).toBeCloseTo(0.02);
    expect(centerRef.z).toBeCloseTo(-1);
    expect(fp.heightAboveFloor).toBeCloseTo(0.28);
  });

  it('follows the controller yaw and holds it when the axis points straight down', () => {
    const floor = new FloorFrame();
    floor.setManual(0);
    const tracker = new VacuumTracker();

    const yaw90 = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2);
    let fp = tracker.update(pose(new Vector3(), yaw90), true, floor, SIZE)!;
    // Controller +x rotated 90° about +y points along -z.
    expect(fp.widthAxis.x).toBeCloseTo(0);
    expect(fp.widthAxis.z).toBeCloseTo(-1);

    const rollDown = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -Math.PI / 2); // +x now points down
    fp = tracker.update(pose(new Vector3(), rollDown), true, floor, SIZE)!;
    expect(fp.widthAxis.z).toBeCloseTo(-1); // unchanged
  });

  it('builds a rectangle of the configured size', () => {
    const floor = new FloorFrame();
    floor.setManual(0);
    const fp = new VacuumTracker().update(pose(new Vector3(1, 0.1, 1)), true, floor, SIZE)!;
    const [a, b, c] = footprintCorners(fp);
    expect(Math.hypot(b.x - a.x, b.z - a.z)).toBeCloseTo(0.25);
    expect(Math.hypot(c.x - b.x, c.z - b.z)).toBeCloseTo(0.08);
  });

  it('keeps the last footprint, marked untracked, when the controller disappears', () => {
    const floor = new FloorFrame();
    floor.setManual(0);
    const tracker = new VacuumTracker();
    tracker.update(pose(new Vector3(1, 0.1, 1)), true, floor, SIZE);
    const fp = tracker.update(null, false, floor, SIZE)!;
    expect(fp.tracked).toBe(false);
    expect(fp.center.x).toBeCloseTo(1);
  });
});
