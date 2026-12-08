import { createEffectPass, type EffectPass, type EffectStep, effectPassSteps, type FootageEffects } from "./footage-effect-pass";
import { createTexture, createUnitQuad, deleteUnitQuad, type UnitQuad } from "./webgl-kit";

/**
 * The hover tiles' renderer (parity-plan §1.3, decisions.md D19): one offscreen WebGL2 context shared by every tile on
 * the page (browsers cap live contexts at about 16; the Transition and Animation grids hold 19 tiles). Two procedural
 * stills are uploaded once; a tile's frame is the Studio's own effect pass (`footage-effect-pass.ts`) on one of them,
 * drawn in the shared canvas and copied into the tile's 2D canvas. Without WebGL2 (a test DOM, a blocked GPU) drawing
 * is a no-op and never throws.
 */

export type TileStill = "a" | "b";

export interface TileFrame {
  /** Still A is the outgoing picture (and an Animation's only one), still B the incoming one. */
  readonly still: TileStill;
  readonly effects: FootageEffects | null;
  /** The tile's backing size in device pixels. */
  readonly width: number;
  readonly height: number;
}

export interface TileRenderer {
  /** False when there is no WebGL2: every draw is a no-op. */
  readonly available: boolean;
  /** Draws `frame` into `target` (resizing its backing store to the frame). Returns whether it drew. */
  draw(target: HTMLCanvasElement, frame: TileFrame): boolean;
  /** Called after a lost context is restored: every tile should draw again. */
  onRestore(listener: () => void): () => void;
  /** Gives this handle back; the last one frees the context's resources. */
  release(): void;
}

/** Each still's side, in pixels. A tile is at most about 200 device pixels wide. */
export const TILE_STILL_SIZE = 192;

type Rgb = readonly [number, number, number];

const hex = (value: string): Rgb => [0, 2, 4].map((index) => Number.parseInt(value.slice(index + 1, index + 3), 16)) as unknown as Rgb;

/** A still's recipe: a 160° linear gradient (CSS's direction) and a soft white ellipse. */
const STILLS: Record<TileStill, { from: Rgb; to: Rgb; centre: readonly [number, number]; radii: readonly [number, number]; alpha: number }> = {
  a: { from: hex("#4a5d8a"), to: hex("#1d2742"), centre: [0.5, 0.38], radii: [0.11, 0.11], alpha: 0.55 },
  b: { from: hex("#d19a63"), to: hex("#7a3b45"), centre: [0.5, 0.62], radii: [0.16, 0.12], alpha: 0.5 },
};

/**
 * A still's pixels: RGBA, opaque, rows bottom to top (the GL texture's v runs up), so the texture's v = 1 is the top.
 * Pure: the stills are the same on every page and every GPU.
 */
export function tileStillPixels(still: TileStill, size = TILE_STILL_SIZE): Uint8Array {
  const recipe = STILLS[still];
  const pixels = new Uint8Array(size * size * 4);
  // CSS `linear-gradient(160deg, …)`: the gradient runs along (sin 160°, -cos 160°) in y-down coordinates.
  const angle = (160 * Math.PI) / 180;
  const dx = Math.sin(angle);
  const dy = -Math.cos(angle);
  const length = Math.abs(dx) + Math.abs(dy);
  const feather = 1.5 / size;
  for (let row = 0; row < size; row += 1) {
    const y = (size - 1 - row + 0.5) / size;
    for (let column = 0; column < size; column += 1) {
      const x = (column + 0.5) / size;
      const t = Math.min(1, Math.max(0, ((x - 0.5) * dx + (y - 0.5) * dy) / length + 0.5));
      const distance = Math.hypot((x - recipe.centre[0]) / recipe.radii[0], (y - recipe.centre[1]) / recipe.radii[1]);
      const inside = Math.min(1, Math.max(0, (1 - distance) / (feather / Math.min(...recipe.radii)) + 0.5));
      const glow = recipe.alpha * inside;
      const offset = (row * size + column) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        const base = recipe.from[channel]! + (recipe.to[channel]! - recipe.from[channel]!) * t;
        pixels[offset + channel] = Math.round(base + (255 - base) * glow);
      }
      pixels[offset + 3] = 255;
    }
  }
  return pixels;
}

/** The cover-fit of a square still on a `width` × `height` tile: a centred scale, as the effect pass's geometry. */
export function tileCoverStep(width: number, height: number): Extract<EffectStep, { kind: "geometry" }> {
  const aspect = width / height;
  return { kind: "geometry", scale: aspect >= 1 ? [1, aspect] : [1 / aspect, 1], offset: [0, 0], outside: "clip", radial: 0 };
}

/** The passes of one tile frame: the still cover-fit to the tile, then the effect (or a plain copy at rest). */
export function tileFrameSteps(frame: Pick<TileFrame, "effects" | "width" | "height">): EffectStep[] {
  const effect = effectPassSteps(frame.effects, frame) ?? [{ kind: "finish", reveal: 1, light: null, covers: [] }];
  return [tileCoverStep(frame.width, frame.height), ...effect];
}

interface Resources {
  readonly quad: UnitQuad;
  readonly stills: Record<TileStill, WebGLTexture>;
  readonly effect: EffectPass;
}

interface Shared {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;
  resources: Resources | null;
  handles: number;
  readonly listeners: Set<() => void>;
  readonly onLost: (event: Event) => void;
  readonly onRestored: () => void;
}

let shared: Shared | null = null;
/** A context was created but its programs failed: never try again on this page (each try would cost a context). */
let initFailed = false;

function createResources(gl: WebGL2RenderingContext): Resources {
  let quad: UnitQuad | null = null;
  const textures: WebGLTexture[] = [];
  try {
    quad = createUnitQuad(gl);
    for (const still of ["a", "b"] as const) {
      const texture = createTexture(gl);
      textures.push(texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TILE_STILL_SIZE, TILE_STILL_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, tileStillPixels(still));
    }
    const effect = createEffectPass(gl, quad.vao);
    return { quad, stills: { a: textures[0]!, b: textures[1]! }, effect };
  } catch (error) {
    if (quad) deleteUnitQuad(gl, quad);
    for (const texture of textures) gl.deleteTexture(texture);
    throw error;
  }
}

function deleteResources(gl: WebGL2RenderingContext, resources: Resources): void {
  resources.effect.dispose();
  deleteUnitQuad(gl, resources.quad);
  gl.deleteTexture(resources.stills.a);
  gl.deleteTexture(resources.stills.b);
}

function loseContext(gl: WebGL2RenderingContext): void {
  if (gl.isContextLost()) return;
  (gl.getExtension("WEBGL_lose_context") as { loseContext?: () => void } | null)?.loseContext?.();
}

function createShared(): Shared | null {
  if (initFailed || typeof document === "undefined") return null;
  let gl: WebGL2RenderingContext | null = null;
  let canvas: HTMLCanvasElement;
  try {
    canvas = document.createElement("canvas");
    gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    }) as WebGL2RenderingContext | null;
  } catch {
    return null;
  }
  if (!gl) return null;
  const context = gl;
  let resources: Resources;
  try {
    resources = createResources(context);
  } catch (error) {
    initFailed = true;
    loseContext(context);
    console.warn(JSON.stringify({ level: "warn", message: "transition_tile_renderer_init_failed", error: String(error) }));
    return null;
  }
  const state: Shared = {
    canvas,
    gl: context,
    resources,
    handles: 0,
    listeners: new Set(),
    onLost: (event) => {
      event.preventDefault();
      state.resources = null;
    },
    onRestored: () => {
      try {
        state.resources = createResources(context);
      } catch {
        return;
      }
      for (const listener of [...state.listeners]) listener();
    },
  };
  canvas.addEventListener("webglcontextlost", state.onLost);
  canvas.addEventListener("webglcontextrestored", state.onRestored);
  return state;
}

function freeShared(state: Shared): void {
  state.canvas.removeEventListener("webglcontextlost", state.onLost);
  state.canvas.removeEventListener("webglcontextrestored", state.onRestored);
  if (state.resources && !state.gl.isContextLost()) deleteResources(state.gl, state.resources);
  loseContext(state.gl);
  state.canvas.width = 0;
  state.canvas.height = 0;
  state.resources = null;
  state.listeners.clear();
}

const NOOP_RENDERER: TileRenderer = {
  available: false,
  draw: () => false,
  onRestore: () => () => undefined,
  release: () => undefined,
};

function drawFrame(state: Shared, target: HTMLCanvasElement, frame: TileFrame): boolean {
  const { gl, canvas } = state;
  const resources = state.resources;
  const width = Math.round(frame.width);
  const height = Math.round(frame.height);
  if (!resources || gl.isContextLost() || !(width > 0 && height > 0)) return false;
  let context: CanvasRenderingContext2D | null = null;
  try {
    context = target.getContext("2d");
  } catch {
    context = null;
  }
  if (!context) return false;
  // The shared canvas only grows; each tile draws into its bottom-left corner (the GL viewport's origin).
  if (canvas.width < width || canvas.height < height) {
    canvas.width = Math.max(canvas.width, width);
    canvas.height = Math.max(canvas.height, height);
  }
  resources.effect.run(
    { texture: resources.stills[frame.still], width: TILE_STILL_SIZE, height: TILE_STILL_SIZE },
    tileFrameSteps({ effects: frame.effects, width, height }),
    { framebuffer: null, width, height },
  );
  if (target.width !== width) target.width = width;
  if (target.height !== height) target.height = height;
  context.clearRect(0, 0, width, height);
  context.drawImage(canvas, 0, canvas.height - height, width, height, 0, 0, width, height);
  return true;
}

/** A handle on the page's shared tile renderer, creating it on first use. Call `release` when the tile unmounts. */
export function acquireTileRenderer(): TileRenderer {
  if (!shared) shared = createShared();
  const state = shared;
  if (!state) return NOOP_RENDERER;
  state.handles += 1;
  const own = new Set<() => void>();
  let released = false;
  return {
    available: true,
    draw: (target, frame) => (released ? false : drawFrame(state, target, frame)),
    onRestore(listener) {
      own.add(listener);
      state.listeners.add(listener);
      return () => {
        own.delete(listener);
        state.listeners.delete(listener);
      };
    },
    release() {
      if (released) return;
      released = true;
      for (const listener of own) state.listeners.delete(listener);
      state.handles -= 1;
      if (state.handles === 0) {
        freeShared(state);
        if (shared === state) shared = null;
      }
    },
  };
}

/** Tests only: forget the shared renderer and any failed init, so each test starts from a page without one. */
export function resetTileRendererForTests(): void {
  if (shared) freeShared(shared);
  shared = null;
  initFailed = false;
}
