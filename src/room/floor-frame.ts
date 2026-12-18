import { Matrix4, Vector3 } from 'three';

/**
 * The floor's coordinate frame: origin on the floor, +y pointing up, x/z
 * spanning the floor.
 *
 * When the room comes from Space Setup, this is the pose of the floor plane
 * that the headset stores with the room scan. That pose stays the same from
 * session to session (unless the room is scanned again), so anything stored in
 * floor coordinates, such as the coverage grid, lines up with the real floor
 * again next time.
 */
export class FloorFrame {
  /** Floor-local → reference-space ("local-floor") transform. */
  readonly floorToRef = new Matrix4();
  /** Reference-space → floor-local transform. */
  readonly refToFloor = new Matrix4();

  private readonly tmp = new Vector3();

  /**
   * Uses a plane pose (column-major 4×4 from XRRigidTransform.matrix) as the
   * floor frame. A plane's +y is its normal; if a runtime ever reports the floor
   * normal pointing down, we flip the frame so +y is always "up".
   */
  setFromPlaneMatrix(matrix: ArrayLike<number>): void {
    this.floorToRef.fromArray(matrix as number[]);
    const normal = this.tmp.setFromMatrixColumn(this.floorToRef, 1);
    if (normal.y < 0) {
      // Rotate 180° about the frame's own x axis: y → -y, z → -z.
      this.floorToRef.multiply(new Matrix4().makeRotationX(Math.PI));
    }
    this.refToFloor.copy(this.floorToRef).invert();
  }

  /**
   * A horizontal floor at `height` above a level base pose: the manual floor's
   * persistent anchor, or (without one) the reference-space origin.
   */
  setManual(height: number, base: Matrix4 | null = null): void {
    this.floorToRef.makeTranslation(0, height, 0);
    if (base) this.floorToRef.premultiply(base);
    this.refToFloor.copy(this.floorToRef).invert();
  }

  /** Reference-space point → floor-local point (y = height above the floor). */
  pointToFloor(pRef: Vector3, out = new Vector3()): Vector3 {
    return out.copy(pRef).applyMatrix4(this.refToFloor);
  }

  /** Reference-space direction → floor-local direction (normalised). */
  dirToFloor(dRef: Vector3, out = new Vector3()): Vector3 {
    return out.copy(dRef).transformDirection(this.refToFloor);
  }

  /** Height of the floor origin in reference space (useful for display). */
  get originHeight(): number {
    return this.floorToRef.elements[13];
  }
}
