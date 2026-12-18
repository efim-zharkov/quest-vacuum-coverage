import { DoubleSide, Group, Mesh, MeshBasicMaterial, RingGeometry } from 'three';
import { CONFIG } from '../config';
import type { P2 } from '../room/geometry';

/**
 * Calibration helpers on the floor: a cyan ring under the controller tip
 * (where a touch would register), and a white ring at the first touched end.
 * Lives in floor-local space.
 */
export class TouchMarkers {
  readonly object = new Group();
  private readonly tip: Mesh;
  private readonly first: Mesh;

  constructor() {
    const ring = new RingGeometry(0.012, 0.02, 24).rotateX(-Math.PI / 2);
    const make = (color: number) => {
      const m = new Mesh(ring, new MeshBasicMaterial({ color, side: DoubleSide, transparent: true, depthWrite: false }));
      m.position.y = CONFIG.overlayLift * 3;
      m.renderOrder = 4;
      return m;
    };
    this.tip = make(0x29d4ff);
    this.first = make(0xffffff);
    this.object.add(this.tip, this.first);
    this.object.visible = false;
  }

  /** @param tip floor point under the controller tip; @param first first touched end; null hides each */
  update(visible: boolean, tip: P2 | null, first: P2 | null): void {
    this.object.visible = visible;
    this.tip.visible = tip !== null;
    if (tip) this.tip.position.set(tip.x, this.tip.position.y, tip.z);
    this.first.visible = first !== null;
    if (first) this.first.position.set(first.x, this.first.position.y, first.z);
  }
}
