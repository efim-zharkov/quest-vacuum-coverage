import {
  BufferGeometry,
  CircleGeometry,
  Color,
  DoubleSide,
  Float32BufferAttribute,
  Group,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  type Vector3,
} from 'three';
import { CONFIG } from '../config';
import type { HeadFootprint } from '../tracking/vacuum-tracker';
import { ribbonLoopGeometry } from './floor-shapes';

const TRACKED = new Color(0x29d4ff);
const LOST = new Color(0x8a8a8a);

/**
 * Shows the vacuum head's footprint on the floor (a rectangle following the
 * controller) plus a plumb line from the controller down to the floor.
 * Lives in floor-local space.
 */
export class HeadMarker {
  readonly object = new Group();

  private readonly fillMaterial = new MeshBasicMaterial({
    color: TRACKED,
    transparent: true,
    opacity: 0.25,
    depthWrite: false,
    side: DoubleSide,
  });
  private readonly lineMaterial = new MeshBasicMaterial({
    color: TRACKED,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    side: DoubleSide,
  });
  private readonly plumbMaterial = new LineBasicMaterial({ color: TRACKED, transparent: true, opacity: 0.7 });

  /** Rotated + positioned to the head pose; children are in head-local space. */
  private readonly head = new Group();
  private readonly fill: Mesh;
  private outline: Mesh;
  private readonly plumb: Line;
  private builtSize = '';

  constructor() {
    this.object.name = 'head-marker';
    this.object.visible = false;
    this.object.renderOrder = 3;

    const unitPlane = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2); // lies in x/z, faces up
    this.fill = new Mesh(unitPlane, this.fillMaterial);
    this.outline = new Mesh(new BufferGeometry(), this.lineMaterial);
    const dot = new Mesh(new CircleGeometry(0.012, 16).rotateX(-Math.PI / 2), this.lineMaterial);
    for (const m of [this.fill, this.outline, dot]) m.renderOrder = 3;
    this.head.add(this.fill, this.outline, dot);
    this.head.position.y = CONFIG.overlayLift * 2; // above the coverage layer

    const plumbGeometry = new BufferGeometry();
    plumbGeometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(6), 3));
    this.plumb = new Line(plumbGeometry, this.plumbMaterial);
    this.plumb.frustumCulled = false;

    this.object.add(this.head, this.plumb);
  }

  /**
   * @param fp current head footprint (floor-local), or null to hide
   * @param controllerFloorPos controller position in floor-local space, for the plumb line
   */
  update(fp: HeadFootprint | null, controllerFloorPos: Vector3 | null): void {
    this.object.visible = fp !== null;
    if (!fp) return;

    const color = fp.tracked ? TRACKED : LOST;
    this.fillMaterial.color.copy(color);
    this.lineMaterial.color.copy(color);
    this.plumbMaterial.color.copy(color);

    this.rebuildOutlineIfNeeded(fp.width, fp.depth);
    this.fill.scale.set(fp.width, 1, fp.depth);

    // Rotate head-local +x onto the width axis: rotation about +y by θ maps
    // (1, 0, 0) to (cos θ, 0, −sin θ).
    this.head.position.x = fp.center.x;
    this.head.position.z = fp.center.z;
    this.head.rotation.set(0, Math.atan2(-fp.widthAxis.z, fp.widthAxis.x), 0);

    this.plumb.visible = controllerFloorPos !== null;
    if (controllerFloorPos) {
      const pos = this.plumb.geometry.getAttribute('position') as Float32BufferAttribute;
      pos.setXYZ(0, controllerFloorPos.x, controllerFloorPos.y, controllerFloorPos.z);
      pos.setXYZ(1, fp.center.x, CONFIG.overlayLift * 2, fp.center.z);
      pos.needsUpdate = true;
    }
  }

  private rebuildOutlineIfNeeded(width: number, depth: number): void {
    const key = `${width}x${depth}`;
    if (key === this.builtSize) return;
    this.builtSize = key;
    const hw = width / 2;
    const hd = depth / 2;
    this.outline.geometry.dispose();
    this.outline.geometry = ribbonLoopGeometry(
      [
        { x: -hw, z: -hd },
        { x: hw, z: -hd },
        { x: hw, z: hd },
        { x: -hw, z: hd },
      ],
      0.008,
    );
  }
}
