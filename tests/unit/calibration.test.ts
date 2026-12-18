import { Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { FloorFrame } from '../../src/room/floor-frame';
import { computeCalibration } from '../../src/tracking/calibration';
import { CalibrationFlow } from '../../src/tracking/calibration-flow';
import { VacuumTracker } from '../../src/tracking/vacuum-tracker';

const Y = new Vector3(0, 1, 0);

function pose(position: Vector3, rotation = new Quaternion()): Matrix4 {
  return new Matrix4().compose(position, rotation, new Vector3(1, 1, 1));
}

/** A floor 2 cm above the reference origin, turned 20° (scene floors are rarely axis-aligned). */
function sceneFloor(): FloorFrame {
  const floor = new FloorFrame();
  floor.setFromPlaneMatrix(pose(new Vector3(0.3, 0.02, -0.4), new Quaternion().setFromAxisAngle(Y, 0.35)).elements);
  return floor;
}

/** Vacuum controller strapped to the wand: 70 cm up, pitched back 50°, yawed 30°. */
function wandPose(position = new Vector3(0.2, 0.72, -1.1), yaw = Math.PI / 6): Matrix4 {
  const rot = new Quaternion().setFromAxisAngle(Y, yaw).multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -0.87));
  return pose(position, rot);
}

describe('computeCalibration', () => {
  it('puts the head centre at the midpoint of the two touches, on the floor', () => {
    const floor = sceneFloor();
    const vacuum = wandPose();
    // Touches 1 cm above the floor (the tip rests on the top of the head), 28 cm apart.
    const a = new Vector3(0.05, 0.03, -0.75);
    const b = new Vector3(0.33, 0.03, -0.75);
    const res = computeCalibration(a, b, vacuum, floor, 'right');
    if (!res.ok) throw new Error(res.error);

    expect(res.headWidth).toBeCloseTo(0.28);
    expect(res.calibration.hand).toBe('right');

    // Running the tracker with that calibration at the same pose reproduces the touches.
    const tracker = new VacuumTracker();
    tracker.applyCalibration(res.calibration, 'right');
    const fp = tracker.update(vacuum, true, floor, { width: res.headWidth, depth: 0.08 })!;
    const centerRef = new Vector3(fp.center.x, 0, fp.center.z).applyMatrix4(floor.floorToRef);
    expect(centerRef.x).toBeCloseTo(0.19, 3);
    expect(centerRef.z).toBeCloseTo(-0.75, 3);
    expect(centerRef.y).toBeCloseTo(0.02, 3);
    expect(fp.heightAboveFloor).toBeCloseTo(0, 3);
    const axisRef = new Vector3(fp.widthAxis.x, 0, fp.widthAxis.z).transformDirection(floor.floorToRef);
    expect(Math.abs(axisRef.x)).toBeCloseTo(1, 3);
  });

  it('makes the head follow the vacuum when it is pushed and turned', () => {
    const floor = new FloorFrame();
    floor.setManual(0);
    const start = wandPose(new Vector3(0, 0.7, -1), 0);
    const res = computeCalibration(new Vector3(-0.15, 0, -0.6), new Vector3(0.15, 0, -0.6), start, floor, 'left');
    if (!res.ok) throw new Error(res.error);

    // Turn the whole vacuum 90° about a point on the floor and move it.
    const move = pose(new Vector3(1, 0, -2), new Quaternion().setFromAxisAngle(Y, Math.PI / 2));
    const moved = move.clone().multiply(start);
    const tracker = new VacuumTracker();
    tracker.applyCalibration(res.calibration, 'left');
    const fp = tracker.update(moved, true, floor, { width: 0.3, depth: 0.08 })!;

    const expected = new Vector3(0, 0, -0.6).applyMatrix4(move);
    expect(fp.center.x).toBeCloseTo(expected.x, 4);
    expect(fp.center.z).toBeCloseTo(expected.z, 4);
    // Width ran along x; after a 90° turn about +y it runs along z.
    expect(Math.abs(fp.widthAxis.z)).toBeCloseTo(1, 4);
  });

  it('rejects touches that are too close together or too far apart', () => {
    const floor = new FloorFrame();
    floor.setManual(0);
    const vacuum = wandPose();
    const close = computeCalibration(new Vector3(0, 0, -1), new Vector3(0.03, 0, -1), vacuum, floor, 'right');
    expect(close.ok).toBe(false);
    const far = computeCalibration(new Vector3(-0.5, 0, -1), new Vector3(0.5, 0, -1), vacuum, floor, 'right');
    expect(far.ok).toBe(false);
  });

  it('rejects a head that is implausibly far from the vacuum controller', () => {
    const floor = new FloorFrame();
    floor.setManual(0);
    const res = computeCalibration(new Vector3(3, 0, -1), new Vector3(3.3, 0, -1), wandPose(), floor, 'right');
    expect(res.ok).toBe(false);
  });
});

describe('VacuumTracker.applyCalibration', () => {
  it('ignores a calibration made with the other controller', () => {
    const floor = new FloorFrame();
    floor.setManual(0);
    const res = computeCalibration(new Vector3(-0.15, 0, -0.6), new Vector3(0.15, 0, -0.6), wandPose(), floor, 'left');
    if (!res.ok) throw new Error(res.error);
    const tracker = new VacuumTracker();
    tracker.applyCalibration(res.calibration, 'right');
    expect(tracker.calibrated).toBe(false);
    expect(tracker.headOffset.length()).toBe(0);
  });
});

describe('CalibrationFlow', () => {
  const floor = new FloorFrame();
  floor.setManual(0);

  it('needs two touches and then returns the calibration', () => {
    const flow = new CalibrationFlow();
    const vacuum = wandPose();
    expect(flow.touch(new Vector3(0, 0, -0.7), vacuum, true, floor, 'right')).toBeNull();
    expect(flow.step).toBe('second');
    expect(flow.firstTouch).not.toBeNull();
    const res = flow.touch(new Vector3(0.25, 0, -0.7), vacuum, true, floor, 'right');
    expect(res?.headWidth).toBeCloseTo(0.25);
  });

  it('asks again when the vacuum controller is not tracked', () => {
    const flow = new CalibrationFlow();
    expect(flow.touch(new Vector3(0, 0, -0.7), wandPose(), false, floor, 'right')).toBeNull();
    expect(flow.step).toBe('first');
    expect(flow.message?.kind).toBe('error');
  });

  it('starts over when the vacuum moved between the touches', () => {
    const flow = new CalibrationFlow();
    flow.touch(new Vector3(0, 0, -0.7), wandPose(), true, floor, 'right');
    const moved = wandPose(new Vector3(0.3, 0.72, -1.1));
    expect(flow.touch(new Vector3(0.25, 0, -0.7), moved, true, floor, 'right')).toBeNull();
    expect(flow.step).toBe('first');
    expect(flow.firstTouch).toBeNull();
    expect(flow.message?.text).toMatch(/moved/);
  });

  it('starts over with the reason when the touches are implausible', () => {
    const flow = new CalibrationFlow();
    flow.touch(new Vector3(0, 0, -0.7), wandPose(), true, floor, 'right');
    expect(flow.touch(new Vector3(0.02, 0, -0.7), wandPose(), true, floor, 'right')).toBeNull();
    expect(flow.step).toBe('first');
    expect(flow.message?.text).toMatch(/apart/);
  });
});
