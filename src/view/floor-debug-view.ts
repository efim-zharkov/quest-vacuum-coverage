import { DoubleSide, Group, Mesh, MeshBasicMaterial, type Object3D } from 'three';
import { CONFIG } from '../config';
import type { RoomModel } from '../room/room-model';
import { polygonFillGeometry, ribbonLoopGeometry } from './floor-shapes';

const boundaryMaterial = new MeshBasicMaterial({
  color: 0xffffff,
  transparent: true,
  opacity: 0.55,
  depthWrite: false,
  side: DoubleSide,
});
const obstacleOutlineMaterial = new MeshBasicMaterial({
  color: 0xff7a1a,
  transparent: true,
  opacity: 0.8,
  depthWrite: false,
  side: DoubleSide,
});
const obstacleFillMaterial = new MeshBasicMaterial({
  color: 0xff7a1a,
  transparent: true,
  opacity: 0.18,
  depthWrite: false,
  side: DoubleSide,
});

/**
 * Debug view of what the app understood about the room: the room boundary
 * (white outline) and furniture footprints that will be masked out of the
 * coverage grid (orange). Lives in floor-local space, so add it under the
 * group that carries the floor transform.
 */
export class FloorDebugView {
  readonly object = new Group();
  private builtVersion = -1;

  constructor() {
    this.object.name = 'floor-debug';
    this.object.position.y = CONFIG.overlayLift;
    this.object.renderOrder = 1;
  }

  /** Rebuilds the meshes if the room changed since the last call. */
  sync(room: RoomModel): void {
    if (room.version === this.builtVersion) return;
    this.builtVersion = room.version;
    this.clear();

    if (room.boundary && room.boundary.length >= 3) {
      this.add(new Mesh(ribbonLoopGeometry(room.boundary, 0.02), boundaryMaterial));
    }
    for (const obstacle of room.obstacles) {
      this.add(new Mesh(polygonFillGeometry(obstacle.footprint), obstacleFillMaterial));
      this.add(new Mesh(ribbonLoopGeometry(obstacle.footprint, 0.015), obstacleOutlineMaterial));
    }
  }

  private add(child: Object3D): void {
    child.renderOrder = 1;
    this.object.add(child);
  }

  private clear(): void {
    for (const child of [...this.object.children]) {
      if (child instanceof Mesh) child.geometry.dispose();
      this.object.remove(child);
    }
  }
}
