import {
  Color,
  DataTexture,
  LinearFilter,
  Mesh,
  PlaneGeometry,
  RGFormat,
  ShaderMaterial,
  UnsignedByteType,
  Vector2,
} from 'three';
import { CONFIG } from '../config';
import type { CoverageGrid } from '../coverage/coverage-grid';

/** Colours of the coverage layer (sRGB hex). */
const COLORS = {
  /** One pass: a light, soft green. */
  fresh: 0x8ee6a0,
  /** Three or more passes: a deep, saturated green. */
  deep: 0x12b84a,
  /** "Show missed spots": pulsing orange on cells not covered yet. */
  missed: 0xff8a1f,
};

const vertexShader = /* glsl */ `
  uniform vec2 uMin;
  uniform vec2 uSize;
  varying vec2 vUv;
  void main() {
    // Texture coordinates from the floor-local position: u along x, v along z.
    vUv = (position.xz - uMin) / uSize;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D uGrid;  // r = passes (0..255), g = mask (255 = counts)
  uniform float uTime;
  uniform float uShowMissed;
  uniform vec3 uFresh;
  uniform vec3 uDeep;
  uniform vec3 uMissed;
  varying vec2 vUv;

  void main() {
    // Bilinear filtering softens the cell edges into smooth strokes.
    vec2 cell = texture2D(uGrid, vUv).rg;
    if (cell.g < 0.5) discard;              // outside the room or under furniture
    float passes = cell.r * 255.0;

    if (passes >= 0.5) {
      float t = clamp((passes - 1.0) / 2.0, 0.0, 1.0);  // 1 pass → fresh, 2 → halfway, 3+ → deep
      gl_FragColor = vec4(mix(uFresh, uDeep, t), mix(0.32, 0.62, t));
    } else if (uShowMissed > 0.5) {
      float pulse = 0.5 + 0.5 * sin(uTime * 4.0);
      gl_FragColor = vec4(uMissed, 0.2 + 0.38 * pulse);
    } else {
      discard;
    }
    #include <colorspace_fragment>
  }
`;

/**
 * Draws the coverage grid on the floor as a single quad with a small
 * two-channel texture (one texel per 5 cm cell). The texture is re-uploaded
 * only on frames where cells actually changed: at most 2 bytes × cells
 * (≈ 80 KB for a 10 × 10 m room). There's no per-cell geometry.
 *
 * Lives in floor-local space (add it under the floor group).
 */
export class CoverageView {
  readonly object: Mesh<PlaneGeometry, ShaderMaterial>;
  showMissed = false;

  private texture: DataTexture | null = null;
  private data = new Uint8Array(0);
  private grid: CoverageGrid | null = null;

  constructor() {
    const material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uGrid: { value: null },
        uTime: { value: 0 },
        uShowMissed: { value: 0 },
        uMin: { value: new Vector2() },
        uSize: { value: new Vector2(1, 1) },
        uFresh: { value: new Color(COLORS.fresh) },
        uDeep: { value: new Color(COLORS.deep) },
        uMissed: { value: new Color(COLORS.missed) },
      },
    });
    this.object = new Mesh(new PlaneGeometry(1, 1), material);
    this.object.name = 'coverage';
    this.object.position.y = CONFIG.overlayLift * 0.5; // below the outlines and the head marker
    this.object.renderOrder = 0;
    this.object.visible = false;
  }

  /** Call every frame. Rebuilds for a new grid and uploads changed cells. */
  update(grid: CoverageGrid | null, timeS: number): void {
    this.object.visible = grid !== null;
    if (!grid) return;
    if (grid !== this.grid) this.attach(grid);

    const uniforms = this.object.material.uniforms;
    uniforms.uTime.value = timeS;
    uniforms.uShowMissed.value = this.showMissed ? 1 : 0;

    if (grid.dirty && this.texture) {
      const { mask, passes } = grid;
      const data = this.data;
      for (let i = 0; i < passes.length; i++) {
        data[2 * i] = passes[i];
        data[2 * i + 1] = mask[i] ? 255 : 0;
      }
      this.texture.needsUpdate = true;
      grid.dirty = false;
    }
  }

  private attach(grid: CoverageGrid): void {
    this.grid = grid;
    const { originX, originZ, cols, rows, cellSize } = grid.spec;
    const width = cols * cellSize;
    const depth = rows * cellSize;

    // A quad exactly covering the grid, lying in the floor plane.
    this.object.geometry.dispose();
    this.object.geometry = new PlaneGeometry(width, depth)
      .rotateX(-Math.PI / 2)
      .translate(originX + width / 2, 0, originZ + depth / 2);

    this.texture?.dispose();
    this.data = new Uint8Array(cols * rows * 2);
    const texture = new DataTexture(this.data, cols, rows, RGFormat, UnsignedByteType);
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearFilter;
    texture.generateMipmaps = false;
    texture.unpackAlignment = 1; // rows are 2 × cols bytes, not always a multiple of 4
    this.texture = texture;

    const uniforms = this.object.material.uniforms;
    uniforms.uGrid.value = texture;
    uniforms.uMin.value.set(originX, originZ);
    uniforms.uSize.value.set(width, depth);
    grid.dirty = true; // force a first upload
  }
}
