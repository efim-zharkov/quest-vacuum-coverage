import { Matrix4, Vector3 } from 'three';
import { CONFIG } from '../config';
import type { FloorFrame } from '../room/floor-frame';
import type { Hand } from '../settings';
import { computeCalibration, type CalibrationResult } from './calibration';

export type CalibrationMessageKind = 'info' | 'error';

/**
 * The two-touch calibration as a small state machine:
 *   step "first"  → user touches one end of the head (trigger)
 *   step "second" → user touches the other end; the calibration is computed.
 * Errors (vacuum controller not visible, vacuum moved, implausible size)
 * restart at the first step with a message explaining why.
 */
export class CalibrationFlow {
  step: 'first' | 'second' = 'first';
  message: { text: string; kind: CalibrationMessageKind } | null = null;
  /** First touched end (reference space), once recorded. */
  firstTouch: Vector3 | null = null;
  private vacuumAtFirst: Vector3 | null = null;

  /**
   * Records a touch of the controller tip on the head.
   * @returns the finished calibration after a successful second touch, otherwise null
   */
  touch(
    tip: Vector3,
    vacuumPose: Matrix4 | null,
    vacuumTracked: boolean,
    floor: FloorFrame,
    hand: Hand,
  ): Extract<CalibrationResult, { ok: true }> | null {
    if (!vacuumPose || !vacuumTracked) {
      this.message = { text: "Can't see the vacuum controller. Make sure the headset can see it, then touch again.", kind: 'error' };
      return null;
    }
    const vacuumPos = new Vector3().setFromMatrixPosition(vacuumPose);

    if (this.step === 'first') {
      this.firstTouch = tip.clone();
      this.vacuumAtFirst = vacuumPos;
      this.step = 'second';
      this.message = null;
      return null;
    }

    if (this.vacuumAtFirst && vacuumPos.distanceTo(this.vacuumAtFirst) > CONFIG.calibrationMaxDrift) {
      this.restart('The vacuum moved between the two touches. Keep it still and start again with one end.');
      return null;
    }
    const result = computeCalibration(this.firstTouch!, tip, vacuumPose, floor, hand);
    if (!result.ok) {
      this.restart(result.error);
      return null;
    }
    return result;
  }

  private restart(error: string): void {
    this.step = 'first';
    this.firstTouch = null;
    this.vacuumAtFirst = null;
    this.message = { text: error, kind: 'error' };
  }
}
