import { CanvasTexture, DoubleSide, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, Vector3 } from 'three';

const CANVAS_W = 1024;
const CANVAS_H = 512;
const PANEL_W = 0.24; // metres
const PANEL_H = (PANEL_W * CANVAS_H) / CANVAS_W;

export interface HudLine {
  text: string;
  color?: string;
  bold?: boolean;
}

/**
 * A small text panel that floats just above the menu-hand controller, like a
 * watch face, and turns to face you. If that controller isn't tracked, it
 * floats in front of you instead.
 *
 * The texture is only redrawn when the text actually changes, so updating it
 * every frame costs nothing.
 */
export class Hud {
  readonly object: Mesh;
  private readonly canvas = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly texture: CanvasTexture;
  private lastKey = '';
  private readonly tmp = new Vector3();
  private readonly headPos = new Vector3();

  constructor() {
    this.canvas.width = CANVAS_W;
    this.canvas.height = CANVAS_H;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = 4;
    const material = new MeshBasicMaterial({ map: this.texture, transparent: true, side: DoubleSide, depthTest: false });
    this.object = new Mesh(new PlaneGeometry(PANEL_W, PANEL_H), material);
    this.object.name = 'hud';
    this.object.renderOrder = 10; // always drawn on top
  }

  setLines(lines: HudLine[]): void {
    const key = JSON.stringify(lines);
    if (key === this.lastKey) return;
    this.lastKey = key;

    const ctx = this.ctx;
    ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    ctx.fillStyle = 'rgba(12, 16, 22, 0.82)';
    roundRect(ctx, 8, 8, CANVAS_W - 16, CANVAS_H - 16, 36);
    ctx.fill();

    const lineHeight = Math.min(64, (CANVAS_H - 48) / Math.max(lines.length, 1));
    let y = 24 + lineHeight * 0.78;
    for (const line of lines) {
      ctx.font = `${line.bold ? '700' : '500'} ${Math.round(lineHeight * 0.68)}px system-ui, sans-serif`;
      ctx.fillStyle = line.color ?? '#e8eef5';
      ctx.fillText(line.text, 40, y, CANVAS_W - 80);
      y += lineHeight;
    }
    this.texture.needsUpdate = true;
  }

  /**
   * Places the panel above the menu controller (if tracked) or in front of the
   * viewer, and turns it to face the viewer.
   */
  place(menuController: Matrix4 | null, viewer: Matrix4): void {
    this.headPos.setFromMatrixPosition(viewer);
    if (menuController) {
      this.object.position.setFromMatrixPosition(menuController).add(this.tmp.set(0, 0.11, 0));
    } else {
      // 55 cm ahead of the viewer, a bit below eye level.
      const forward = this.tmp.set(0, 0, -1).transformDirection(viewer);
      forward.y = 0;
      forward.normalize();
      this.object.position.copy(this.headPos).addScaledVector(forward, 0.55);
      this.object.position.y -= 0.25;
    }
    this.object.lookAt(this.headPos);
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
