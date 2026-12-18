import { Matrix4, Vector3 } from 'three';

const STORAGE_KEY = 'vacuum-coverage.floor-anchor.v1';

/** What we remember about the manual floor between visits. */
interface StoredAnchor {
  /** Persistent anchor handle from XRAnchor.requestPersistentHandle(). */
  uuid: string;
  /** Manual floor height relative to the anchor (m), as adjusted with the thumbstick. */
  height: number;
}

export type FloorAnchorState =
  /** Nothing stored and nothing requested yet. */
  | 'none'
  /** Looking up the anchor stored last time. */
  | 'restoring'
  /** Making a new anchor. */
  | 'creating'
  /** Anchor available (see `persistent` for whether it will survive the session). */
  | 'ready'
  /** The stored anchor could not be found (e.g. a different space); a new one gets made when needed. */
  | 'lost'
  /** This browser can't make anchors, or making one failed. */
  | 'unavailable';

/**
 * A persistent spatial anchor that pins the manual floor (used when there is
 * no room scan) to the real room.
 *
 * Without a room scan, the floor frame would be the session's own "local-floor"
 * origin, which is wherever you happened to stand when the session started.
 * So the first time the manual floor is used, an anchor is created at that
 * origin and persisted; later sessions restore it and put the floor frame
 * (and with it the coverage grid) back in the same physical place.
 *
 * With a room scan this isn't needed: the scan's floor plane already is a
 * spatial anchor that the headset keeps for us.
 */
export class FloorAnchor {
  state: FloorAnchorState = 'none';
  /** Handle of the anchor in use, once it is persistent. */
  uuid: string | null = null;
  /** Manual floor height relative to the anchor, as stored last time (m). */
  storedHeight = 0;

  private session: XRSession | null = null;
  private anchor: XRAnchor | null = null;
  private wanted = false;
  private located = false;
  private savedHeight = 0;
  private readonly pose = new Matrix4();
  private readonly pos = new Vector3();
  private readonly fwd = new Vector3();

  /** Call when a session starts: begins restoring the anchor stored last time, if any. */
  begin(session: XRSession): void {
    this.session = session;
    this.anchor = null;
    this.uuid = null;
    this.wanted = false;
    this.located = false;
    this.state = 'none';
    const stored = loadStored();
    this.storedHeight = this.savedHeight = stored?.height ?? 0;
    if (!stored) return;
    if (!session.restorePersistentAnchor) {
      this.state = 'unavailable';
      return;
    }
    this.state = 'restoring';
    session.restorePersistentAnchor(stored.uuid).then(
      (anchor) => {
        if (this.session !== session) return;
        this.anchor = anchor;
        this.uuid = stored.uuid;
        this.state = 'ready';
      },
      (err: unknown) => {
        if (this.session !== session) return;
        console.warn('Stored floor anchor not found', err);
        this.state = 'lost';
      },
    );
  }

  /** The manual floor is in use: make sure an anchor exists (created on the next frame if needed). */
  require(): void {
    this.wanted = true;
  }

  /** Key of the floor frame the anchor defines, for matching saved coverage. */
  get frameKey(): string | null {
    return this.state === 'ready' && this.uuid ? `anchor:${this.uuid}` : null;
  }

  /**
   * Call every frame. Creates the anchor if one is needed, and returns its
   * current pose in reference space, kept level (position + heading only), or
   * null while there is none or it isn't located this frame.
   */
  update(frame: XRFrame, refSpace: XRReferenceSpace): Matrix4 | null {
    if (this.wanted && (this.state === 'none' || this.state === 'lost')) this.create(frame, refSpace);
    if (!this.anchor) return null;
    const pose = frame.getPose(this.anchor.anchorSpace, refSpace);
    if (!pose) return this.located ? this.pose : null; // briefly not located: keep the last pose
    this.located = true;
    const m = this.pose.fromArray(pose.transform.matrix);
    // Level it: keep the position and the heading of its -z axis, drop any tilt.
    this.pos.setFromMatrixPosition(m);
    this.fwd.set(-m.elements[8], 0, -m.elements[10]);
    const yaw = this.fwd.lengthSq() > 1e-8 ? Math.atan2(-this.fwd.x, -this.fwd.z) : 0;
    return m.makeRotationY(yaw).setPosition(this.pos);
  }

  /** Remembers the manual floor height for next time (written only when it changed). */
  saveHeight(height: number): void {
    if (!this.uuid || Math.abs(height - this.savedHeight) < 0.001) return;
    this.savedHeight = height;
    saveStored({ uuid: this.uuid, height });
  }

  private create(frame: XRFrame, refSpace: XRReferenceSpace): void {
    const session = this.session;
    if (!frame.createAnchor || !session) {
      this.state = 'unavailable';
      return;
    }
    this.state = 'creating';
    const previous = loadStored();
    // At the reference-space origin: that's where the manual floor frame is now, so nothing moves.
    const created = frame.createAnchor(new XRRigidTransform(), refSpace);
    if (!created) {
      this.state = 'unavailable';
      return;
    }
    created
      .then(async (anchor) => {
        if (this.session !== session) return anchor.delete();
        this.anchor = anchor;
        if (!anchor.requestPersistentHandle) {
          this.state = 'ready'; // usable this session, but won't persist
          return;
        }
        const uuid = await anchor.requestPersistentHandle();
        if (this.session !== session) return;
        // Keep just one anchor for the app (Quest allows only a few per app).
        if (previous && previous.uuid !== uuid) session.deletePersistentAnchor?.(previous.uuid).catch(() => undefined);
        this.uuid = uuid;
        this.savedHeight = 0;
        this.storedHeight = 0;
        saveStored({ uuid, height: 0 });
        this.state = 'ready';
      })
      .catch((err: unknown) => {
        console.warn('Could not create a floor anchor', err);
        if (this.session === session && !this.anchor) this.state = 'unavailable';
        else if (this.session === session) this.state = 'ready';
      });
  }
}

function loadStored(): StoredAnchor | null {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<StoredAnchor> | null;
    if (s && typeof s.uuid === 'string' && s.uuid) return { uuid: s.uuid, height: Number.isFinite(s.height) ? s.height! : 0 };
  } catch {
    // ignore corrupt data
  }
  return null;
}

function saveStored(s: StoredAnchor): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // storage unavailable: the anchor just won't be found next time
  }
}
