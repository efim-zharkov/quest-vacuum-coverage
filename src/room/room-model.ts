import { Matrix4, Vector3 } from 'three';
import { CONFIG } from '../config';
import { FloorFrame } from './floor-frame';
import { boundsOf, centroid, cleanPolygon, convexHull, pointInPolygon, polygonArea, type P2 } from './geometry';

/** Where the current floor came from. */
export type FloorSource =
  /** Session just started; waiting for the browser to report the room scan. */
  | 'searching'
  /** Floor plane, boundary and furniture from the headset's Space Setup. */
  | 'scene'
  /** No room scan: a flat floor at a user-adjustable height, no boundary. */
  | 'manual';

/** A piece of furniture's footprint on the floor (floor-local coordinates). */
export interface Obstacle {
  label: string;
  /** Convex footprint polygon, floor-local (x, z). */
  footprint: P2[];
  /** Whether it came from a 3D volume (mesh) or only from a flat surface (plane). */
  source: 'mesh' | 'plane';
}

/**
 * Turns the browser's scene data (XRPlane / XRMesh from the headset's Space
 * Setup) into what the app needs: a floor frame, the room boundary on the
 * floor, and furniture footprints to mask out.
 */
export class RoomModel {
  source: FloorSource = 'searching';
  readonly floor = new FloorFrame();
  /** Room outline on the floor (floor-local), or null in manual mode. */
  boundary: P2[] | null = null;
  obstacles: Obstacle[] = [];
  /** Incremented whenever boundary/obstacles change, so views know to rebuild. */
  version = 0;
  /** Floor height used in manual mode (metres, relative to `manualBase`). */
  manualHeight = 0;
  /**
   * Level pose the manual floor sits on: the persistent floor anchor once it is
   * available (so the grid lands in the same place every visit), otherwise
   * null for the reference-space origin. Set by the app each frame.
   */
  manualBase: Matrix4 | null = null;
  /** True once the browser has granted plane detection (detectedPlanes exists). */
  planeDetectionGranted = false;

  private startTime = -1;
  private signature = '';

  update(frame: XRFrame, refSpace: XRReferenceSpace, timeMs: number): void {
    if (this.startTime < 0) this.startTime = timeMs;

    const planes = frame.detectedPlanes;
    const meshes = frame.detectedMeshes;
    this.planeDetectionGranted = planes !== undefined;

    const floorPlane = planes ? pickFloorPlane(planes, frame, refSpace) : null;
    const floorPose = floorPlane ? frame.getPose(floorPlane.planeSpace, refSpace) : undefined;

    if (floorPlane && floorPose) {
      this.floor.setFromPlaneMatrix(floorPose.transform.matrix);
      const sig = sceneSignature(planes, meshes);
      if (this.source !== 'scene' || sig !== this.signature) {
        this.source = 'scene';
        this.signature = sig;
        this.rebuildScene(floorPlane, planes!, meshes, frame, refSpace);
      }
      return;
    }

    if (this.source === 'scene') {
      // Planes can briefly drop out (e.g. while the system re-localises).
      // Keep the last known floor rather than flickering to manual.
      return;
    }

    // No room scan (yet): keep a usable floor so the marker still works.
    this.floor.setManual(this.manualHeight, this.manualBase);
    if (this.source === 'searching' && timeMs - this.startTime > CONFIG.sceneWaitMs) {
      this.source = 'manual';
      this.boundary = null;
      this.obstacles = [];
      this.version++;
    }
  }

  /** Nudges the manual floor height (only meaningful without a room scan). */
  adjustManualHeight(delta: number): void {
    if (this.source === 'scene') return;
    this.manualHeight = Math.max(-0.5, Math.min(0.5, this.manualHeight + delta));
    this.floor.setManual(this.manualHeight, this.manualBase);
  }

  /** Size of the room boundary's bounding box (m), for display. */
  get boundarySize(): { width: number; depth: number } | null {
    if (!this.boundary) return null;
    const b = boundsOf(this.boundary);
    return { width: b.maxX - b.minX, depth: b.maxZ - b.minZ };
  }

  private rebuildScene(
    floorPlane: XRPlane,
    planes: XRPlaneSet,
    meshes: XRMeshSet | undefined,
    frame: XRFrame,
    refSpace: XRReferenceSpace,
  ): void {
    const toFloor = this.floor.refToFloor;

    // Room outline: the floor plane's polygon, moved into floor-local space.
    const floorPose = frame.getPose(floorPlane.planeSpace, refSpace)!;
    this.boundary = cleanPolygon(
      transformPoints(floorPlane.polygon, floorPose.transform.matrix, toFloor).map(({ x, z }) => ({ x, z })),
    );

    // Furniture volumes (Quest 3 reports these as bounded meshes with labels).
    const obstacles: Obstacle[] = [];
    const allMeshHulls: P2[][] = [];
    for (const mesh of meshes ?? []) {
      const label = mesh.semanticLabel ?? 'other';
      if (CONFIG.structuralLabels.has(label)) continue;
      const pose = frame.getPose(mesh.meshSpace, refSpace);
      if (!pose) continue;
      const pts = transformFlat(mesh.vertices, pose.transform.matrix, toFloor);
      if (pts.length < 3) continue;
      const hull = convexHull(pts);
      allMeshHulls.push(hull);
      const bottom = Math.min(...pts.map((p) => p.y));
      if (bottom > CONFIG.obstacleMaxBottom) continue; // wall-mounted, floor below is reachable
      if (polygonArea(hull) < CONFIG.obstacleMinArea) continue;
      obstacles.push({ label, footprint: hull, source: 'mesh' });
    }

    // Flat furniture surfaces (table tops, couch seats). Only used when no
    // volume already covers them, e.g. on runtimes without mesh detection.
    for (const plane of planes) {
      if (plane === floorPlane || plane.orientation !== 'horizontal') continue;
      const label = plane.semanticLabel ?? 'other';
      if (CONFIG.structuralLabels.has(label)) continue;
      const pose = frame.getPose(plane.planeSpace, refSpace);
      if (!pose) continue;
      const hull = convexHull(transformPoints(plane.polygon, pose.transform.matrix, toFloor));
      if (polygonArea(hull) < CONFIG.obstacleMinArea) continue;
      const c = centroid(hull);
      if (allMeshHulls.some((h) => pointInPolygon(c, h))) continue;
      obstacles.push({ label, footprint: hull, source: 'plane' });
    }

    this.obstacles = obstacles;
    this.version++;
  }
}

/**
 * Picks the floor: the largest plane labelled "floor". If the runtime reports
 * no labels at all, falls back to the lowest horizontal plane.
 */
function pickFloorPlane(planes: XRPlaneSet, frame: XRFrame, refSpace: XRReferenceSpace): XRPlane | null {
  let best: XRPlane | null = null;
  let bestArea = 0;
  let anyLabels = false;
  for (const plane of planes) {
    if (plane.semanticLabel) anyLabels = true;
    if (plane.semanticLabel !== 'floor') continue;
    const area = polygonArea(plane.polygon);
    if (area > bestArea) {
      best = plane;
      bestArea = area;
    }
  }
  if (best || anyLabels) return best;

  let lowestY = Infinity;
  for (const plane of planes) {
    if (plane.orientation !== 'horizontal') continue;
    const y = frame.getPose(plane.planeSpace, refSpace)?.transform.position.y ?? Infinity;
    if (y < lowestY) {
      lowestY = y;
      best = plane;
    }
  }
  return best;
}

/** Cheap change detector: plane/mesh count plus their last-changed times. */
function sceneSignature(planes: XRPlaneSet | undefined, meshes: XRMeshSet | undefined): string {
  let sum = 0;
  for (const p of planes ?? []) sum += p.lastChangedTime;
  for (const m of meshes ?? []) sum += m.lastChangedTime;
  return `${planes?.size ?? 0}/${meshes?.size ?? 0}/${sum}`;
}

const tmpM = new Matrix4();
const tmpV = new Vector3();

/** Transforms points from an XR space (given by its pose) into floor-local space. */
function transformPoints(points: Iterable<DOMPointReadOnly>, spaceToRef: Float32Array, refToFloor: Matrix4): Array<P2 & { y: number }> {
  tmpM.multiplyMatrices(refToFloor, new Matrix4().fromArray(spaceToRef));
  const out: Array<P2 & { y: number }> = [];
  for (const p of points) {
    tmpV.set(p.x, p.y, p.z).applyMatrix4(tmpM);
    out.push({ x: tmpV.x, y: tmpV.y, z: tmpV.z });
  }
  return out;
}

/** Same as transformPoints, for a flat [x, y, z, x, y, z, ...] vertex array. */
function transformFlat(vertices: Float32Array, spaceToRef: Float32Array, refToFloor: Matrix4): Array<P2 & { y: number }> {
  tmpM.multiplyMatrices(refToFloor, new Matrix4().fromArray(spaceToRef));
  const out: Array<P2 & { y: number }> = [];
  for (let i = 0; i + 2 < vertices.length; i += 3) {
    tmpV.set(vertices[i], vertices[i + 1], vertices[i + 2]).applyMatrix4(tmpM);
    out.push({ x: tmpV.x, y: tmpV.y, z: tmpV.z });
  }
  return out;
}
