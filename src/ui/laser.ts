import { CylinderGeometry, Group, Mesh, MeshBasicMaterial, SphereGeometry, type Matrix4 } from 'three';

const DEFAULT_LENGTH = 0.6;

/**
 * A thin beam from the controller tip along its pointing direction, with a
 * dot where it hits the menu. Built from meshes because WebGL lines are only
 * 1 px wide on Quest.
 */
export class LaserPointer {
  readonly object = new Group();
  private readonly beam: Mesh;
  private readonly cursor: Mesh;

  constructor() {
    const material = new MeshBasicMaterial({ color: 0x7fe3ff, transparent: true, opacity: 0.7, depthTest: false });
    // A unit-length cylinder running from the origin along -z.
    const geometry = new CylinderGeometry(0.0015, 0.0015, 1, 6).rotateX(-Math.PI / 2).translate(0, 0, -0.5);
    this.beam = new Mesh(geometry, material);
    this.cursor = new Mesh(new SphereGeometry(0.006, 12, 8), new MeshBasicMaterial({ color: 0xffffff, depthTest: false }));
    this.beam.renderOrder = 21;
    this.cursor.renderOrder = 22;
    this.object.add(this.beam, this.cursor);
    this.object.matrixAutoUpdate = false;
    this.object.visible = false;
  }

  /**
   * @param rayPose pointer pose (origin + -z direction), or null to hide
   * @param hitDistance distance to the menu if the ray hits it
   */
  update(rayPose: Matrix4 | null, hitDistance: number | null): void {
    this.object.visible = rayPose !== null;
    if (!rayPose) return;
    this.object.matrix.copy(rayPose);
    this.object.matrixWorldNeedsUpdate = true;
    const length = hitDistance ?? DEFAULT_LENGTH;
    this.beam.scale.set(1, 1, length);
    this.cursor.visible = hitDistance !== null;
    this.cursor.position.set(0, 0, -length);
  }
}
