import { Matrix4 } from 'three';
import type { Hand } from '../settings';

/**
 * Indices of the "xr-standard" gamepad mapping used by Touch controllers.
 * https://www.w3.org/TR/webxr-gamepads-module-1/#xr-standard-gamepad-mapping
 */
export const BUTTON = {
  trigger: 0,
  squeeze: 1,
  thumbstick: 3,
  /** A on the right controller, X on the left. */
  primary: 4,
  /** B on the right controller, Y on the left. */
  secondary: 5,
} as const;

/** Quest Browser's (non-standard but widely supported) haptic actuator. */
interface HapticPulser {
  pulse?(value: number, duration: number): Promise<boolean>;
}

/** One Touch controller's state for the current frame. */
export class ControllerState {
  source: XRInputSource | null = null;
  /** Grip pose in reference space; null if the controller isn't connected. */
  pose: Matrix4 | null = null;
  /**
   * Pointer ("target ray") pose in reference space: origin at the controller's
   * tip, pointing along its -z axis. Used for the menu laser and for touching
   * the vacuum head during calibration.
   */
  rayPose: Matrix4 | null = null;
  /**
   * True when the headset cameras actually see the controller. When it's out
   * of view, Quest keeps estimating its position from the IMU for a moment
   * (`emulatedPosition`), which drifts, so we don't trust it for painting.
   */
  tracked = false;
  thumbstick = { x: 0, y: 0 };
  /**
   * Whether to believe the runtime's `emulatedPosition` flag. True on the
   * headset; the desktop emulator flags every pose as emulated, so it's off there.
   */
  trustTrackingFlag = true;

  private readonly matrix = new Matrix4();
  private readonly rayMatrix = new Matrix4();
  private pressed: boolean[] = [];
  private previous: boolean[] = [];

  constructor(readonly hand: Hand) {}

  update(source: XRInputSource | null, frame: XRFrame, refSpace: XRReferenceSpace): void {
    this.source = source;
    this.previous = this.pressed;
    this.pressed = source?.gamepad?.buttons.map((b) => b.pressed) ?? [];
    const axes = source?.gamepad?.axes ?? [];
    this.thumbstick = { x: axes[2] ?? 0, y: axes[3] ?? 0 };

    const pose = source?.gripSpace ? frame.getPose(source.gripSpace, refSpace) : undefined;
    if (pose) {
      this.pose = this.matrix.fromArray(pose.transform.matrix);
      this.tracked = !this.trustTrackingFlag || !pose.emulatedPosition;
    } else {
      this.pose = null;
      this.tracked = false;
    }
    const ray = source ? frame.getPose(source.targetRaySpace, refSpace) : undefined;
    this.rayPose = ray ? this.rayMatrix.fromArray(ray.transform.matrix) : null;
  }

  /** A short vibration, e.g. to confirm a click. Silently does nothing if unsupported. */
  pulse(intensity = 0.4, durationMs = 30): void {
    const actuators = (this.source?.gamepad as (Gamepad & { hapticActuators?: HapticPulser[] }) | undefined)?.hapticActuators;
    try {
      void Promise.resolve(actuators?.[0]?.pulse?.(intensity, durationMs)).catch(() => undefined);
    } catch {
      // Haptics are a nicety; ignore failures.
    }
  }

  /** True while the button is held. */
  isPressed(index: number): boolean {
    return !!this.pressed[index];
  }

  /** True only on the frame the button went down. */
  justPressed(index: number): boolean {
    return !!this.pressed[index] && !this.previous[index];
  }

  /** True only on the frame the button was let go. */
  justReleased(index: number): boolean {
    return !this.pressed[index] && !!this.previous[index];
  }

  /** Display names for the face buttons on this controller. */
  get primaryName(): string {
    return this.hand === 'left' ? 'X' : 'A';
  }
  get secondaryName(): string {
    return this.hand === 'left' ? 'Y' : 'B';
  }
}

/**
 * Splits the two Touch controllers into roles: the one strapped to the vacuum,
 * and the one in your free hand that drives the menu.
 */
export class InputRoles {
  readonly left = new ControllerState('left');
  readonly right = new ControllerState('right');
  vacuumHand: Hand = 'right';

  get vacuum(): ControllerState {
    return this.vacuumHand === 'left' ? this.left : this.right;
  }
  get menu(): ControllerState {
    return this.vacuumHand === 'left' ? this.right : this.left;
  }

  set trustTrackingFlag(value: boolean) {
    this.left.trustTrackingFlag = value;
    this.right.trustTrackingFlag = value;
  }

  update(session: XRSession, frame: XRFrame, refSpace: XRReferenceSpace): void {
    let left: XRInputSource | null = null;
    let right: XRInputSource | null = null;
    for (const source of session.inputSources) {
      if (source.hand) continue; // tracked hands are a later, optional input
      if (source.handedness === 'left') left = source;
      else if (source.handedness === 'right') right = source;
    }
    this.left.update(left, frame, refSpace);
    this.right.update(right, frame, refSpace);
  }
}
