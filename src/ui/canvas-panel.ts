import { CanvasTexture, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, Vector3 } from 'three';

/** Canvas-pixel rectangle. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ButtonKind = 'primary' | 'normal' | 'on' | 'danger' | 'armed';

export interface PanelButton {
  id: string;
  label: string;
  rect: Rect;
  kind?: ButtonKind;
  disabled?: boolean;
}

export interface PanelText {
  text: string;
  x: number;
  y: number;
  size: number;
  color?: string;
  bold?: boolean;
  align?: CanvasTextAlign;
  /** Wrap onto several lines at this width (px). */
  wrap?: number;
}

export interface PanelContent {
  texts: PanelText[];
  buttons: PanelButton[];
}

export interface PanelHit {
  /** Hit point in world (reference) space. */
  point: Vector3;
  /** Distance along the ray (m). */
  distance: number;
  /** Button under the hit point, if any (disabled buttons don't count). */
  buttonId: string | null;
}

const BUTTON_COLORS: Record<ButtonKind, { fill: string; hover: string; text: string }> = {
  primary: { fill: '#29d4ff', hover: '#7fe3ff', text: '#0b1015' },
  normal: { fill: '#26303b', hover: '#36475a', text: '#e8eef5' },
  on: { fill: '#1f7a43', hover: '#2a9a56', text: '#eafff0' },
  danger: { fill: '#4a2a2a', hover: '#6a3535', text: '#ffd9d9' },
  armed: { fill: '#d0412f', hover: '#e8553f', text: '#ffffff' },
};

/**
 * A flat panel in the scene whose face is a 2D canvas with text and buttons.
 * Content is described declaratively; the canvas is redrawn only when the
 * content or the hovered button changes. Supports ray hit-testing for a laser
 * pointer.
 */
export class CanvasPanel {
  readonly object: Mesh<PlaneGeometry, MeshBasicMaterial>;
  readonly widthM: number;
  readonly heightM: number;

  private readonly canvas = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: CanvasTexture;
  private content: PanelContent = { texts: [], buttons: [] };
  private hover: string | null = null;
  private drawnKey = '';
  private readonly inverse = new Matrix4();

  constructor(
    widthM: number,
    readonly canvasWidth: number,
    readonly canvasHeight: number,
  ) {
    this.widthM = widthM;
    this.heightM = (widthM * canvasHeight) / canvasWidth;
    this.canvas.width = canvasWidth;
    this.canvas.height = canvasHeight;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = 4;
    const material = new MeshBasicMaterial({ map: this.texture, transparent: true, depthTest: false });
    this.object = new Mesh(new PlaneGeometry(this.widthM, this.heightM), material);
    this.object.renderOrder = 20; // UI draws over everything else
  }

  setContent(content: PanelContent): void {
    this.content = content;
    this.redrawIfNeeded();
  }

  setHover(id: string | null): void {
    this.hover = id;
    this.redrawIfNeeded();
  }

  /**
   * Intersects a world-space ray with the panel's front face.
   * Returns null if the ray misses or comes from behind.
   */
  raycast(origin: Vector3, direction: Vector3): PanelHit | null {
    if (!this.object.visible) return null;
    this.object.updateMatrixWorld();
    this.inverse.copy(this.object.matrixWorld).invert();
    const o = origin.clone().applyMatrix4(this.inverse);
    const d = direction.clone().transformDirection(this.inverse);
    if (d.z >= -1e-6 || o.z <= 0) return null; // pointing away, or behind the panel
    const t = -o.z / d.z;
    const local = o.addScaledVector(d, t);
    if (Math.abs(local.x) > this.widthM / 2 || Math.abs(local.y) > this.heightM / 2) return null;

    const px = (local.x / this.widthM + 0.5) * this.canvasWidth;
    const py = (0.5 - local.y / this.heightM) * this.canvasHeight;
    const button = this.content.buttons.find((b) => !b.disabled && inside(px, py, b.rect)) ?? null;
    return { point: local.applyMatrix4(this.object.matrixWorld), distance: t, buttonId: button?.id ?? null };
  }

  /** World position of a button's centre (for tests and debugging). */
  buttonCenterWorld(id: string): Vector3 | null {
    const b = this.content.buttons.find((btn) => btn.id === id);
    if (!b) return null;
    this.object.updateMatrixWorld();
    const x = ((b.rect.x + b.rect.w / 2) / this.canvasWidth - 0.5) * this.widthM;
    const y = (0.5 - (b.rect.y + b.rect.h / 2) / this.canvasHeight) * this.heightM;
    return new Vector3(x, y, 0).applyMatrix4(this.object.matrixWorld);
  }

  get buttons(): readonly PanelButton[] {
    return this.content.buttons;
  }

  private redrawIfNeeded(): void {
    const key = JSON.stringify(this.content) + '|' + this.hover;
    if (key === this.drawnKey) return;
    this.drawnKey = key;
    const ctx = this.ctx;
    const W = this.canvasWidth;
    const H = this.canvasHeight;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(12, 16, 22, 0.9)';
    roundRect(ctx, 4, 4, W - 8, H - 8, 40);
    ctx.fill();

    for (const t of this.content.texts) {
      ctx.font = `${t.bold ? 700 : 500} ${t.size}px system-ui, sans-serif`;
      ctx.fillStyle = t.color ?? '#e8eef5';
      ctx.textAlign = t.align ?? 'left';
      ctx.textBaseline = 'alphabetic';
      const lines = t.wrap ? wrapText(ctx, t.text, t.wrap) : [t.text];
      lines.forEach((line, i) => ctx.fillText(line, t.x, t.y + i * t.size * 1.25));
    }

    for (const b of this.content.buttons) {
      const colors = BUTTON_COLORS[b.kind ?? 'normal'];
      const hovered = b.id === this.hover && !b.disabled;
      ctx.globalAlpha = b.disabled ? 0.4 : 1;
      ctx.fillStyle = hovered ? colors.hover : colors.fill;
      roundRect(ctx, b.rect.x, b.rect.y, b.rect.w, b.rect.h, 24);
      ctx.fill();
      if (hovered) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 6;
        ctx.stroke();
      }
      ctx.fillStyle = colors.text;
      ctx.font = `700 ${Math.min(52, b.rect.h * 0.4)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.label, b.rect.x + b.rect.w / 2, b.rect.y + b.rect.h / 2 + 2, b.rect.w - 24);
      ctx.globalAlpha = 1;
    }
    this.texture.needsUpdate = true;
  }
}

function inside(x: number, y: number, r: Rect): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width > width && line) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    lines.push(line);
  }
  return lines;
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
