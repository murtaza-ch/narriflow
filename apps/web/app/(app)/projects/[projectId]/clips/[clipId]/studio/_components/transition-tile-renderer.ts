import { createEffectPass, type EffectPass, type EffectStep, effectPassSteps, type FootageEffects } from "./footage-effect-pass";
import { createTexture, createUnitQuad, deleteUnitQuad, type UnitQuad } from "./webgl-kit";

/**
 * The hover tiles' renderer (parity-plan §1.3, decisions.md D19): one offscreen WebGL2 context shared by every tile on
 * the page (browsers cap live contexts at about 16; the Transition and Animation grids hold 19 tiles). Two real photo
 * stills (small WebP copies of the landing page's podcast frames, `public/studio/transition-stills/`) are loaded once
 * and uploaded as textures; a tile's frame is the Studio's own effect pass (`footage-effect-pass.ts`) on one of them,
 * drawn in the shared canvas and copied into the tile's 2D canvas. Until a still has loaded a draw is a no-op, so the
 * tile keeps its neutral dark fill. Without WebGL2 (a test DOM, a blocked GPU) drawing is a no-op and never throws.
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
  /** Called after a lost context is restored or a still finishes loading: every tile should draw again. */
  onResourcesChange(listener: () => void): () => void;
  /** Gives this handle back; the last one frees the context's resources. */
  release(): void;
}

/**
 * The two stills, 16:9 and 640 px wide (a tile is about 150 to 200 CSS px, so even at 3x a draw stays sharp). A is the
 * outgoing wide two-shot, B the incoming close-up, cover-cropped slightly high so the face stays in frame. Both are
 * derived from `public/landing/source-podcast-wide.webp` and `moment-podcast-2.webp` with `cwebp` (see the README next
 * to them).
 */
export const TILE_STILL_URLS: Record<TileStill, string> = {
  a: "/studio/transition-stills/guest-medium-a.webp",
  b: "/studio/transition-stills/guest-close-b.webp",
};

/** The stills are both this shape: the cover step needs it to fit them to a tile. */
export const TILE_STILL_ASPECT = 16 / 9;

/** The cover-fit of a still of `stillAspect` on a `width` × `height` tile: a centred scale, as the effect pass's geometry. */
export function tileCoverStep(width: number, height: number, stillAspect: number): Extract<EffectStep, { kind: "geometry" }> {
  const relative = width / height / stillAspect;
  return { kind: "geometry", scale: relative >= 1 ? [1, relative] : [1 / relative, 1], offset: [0, 0], outside: "clip", radial: 0 };
}

/** The passes of one tile frame: the still cover-fit to the tile, then the effect (or a plain copy at rest). */
export function tileFrameSteps(frame: Pick<TileFrame, "effects" | "width" | "height">, stillAspect = TILE_STILL_ASPECT): EffectStep[] {
  const effect = effectPassSteps(frame.effects, frame) ?? [{ kind: "finish", reveal: 1, light: null, covers: [] }];
  return [tileCoverStep(frame.width, frame.height, stillAspect), ...effect];
}

interface StillTexture {
  readonly texture: WebGLTexture;
  readonly width: number;
  readonly height: number;
}

interface Resources {
  readonly quad: UnitQuad;
  /** A still's texture once its image has loaded and uploaded; null before. */
  readonly stills: Record<TileStill, StillTexture | null>;
  readonly effect: EffectPass;
}

type LoadedImages = Record<TileStill, HTMLImageElement | null>;

/** Uploads a decoded image as the still's texture, replacing any earlier one. Rows flip so the texture's v = 1 is the top. */
function uploadStill(gl: WebGL2RenderingContext, resources: Resources, still: TileStill, image: HTMLImageElement): void {
  const texture = createTexture(gl);
  try {
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  } catch (error) {
    gl.deleteTexture(texture);
    throw error;
  }
  const previous = resources.stills[still];
  if (previous) gl.deleteTexture(previous.texture);
  resources.stills[still] = { texture, width: image.naturalWidth, height: image.naturalHeight };
}

interface Shared {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;
  resources: Resources | null;
  /** The stills' decoded images, kept so a restored context can upload them again. */
  readonly images: LoadedImages;
  disposed: boolean;
  handles: number;
  readonly listeners: Set<() => void>;
  readonly onLost: (event: Event) => void;
  readonly onRestored: () => void;
}

let shared: Shared | null = null;
/** A context was created but its programs failed: never try again on this page (each try would cost a context). */
let initFailed = false;

function createResources(gl: WebGL2RenderingContext, images: LoadedImages): Resources {
  let quad: UnitQuad | null = null;
  let resources: Resources | null = null;
  try {
    quad = createUnitQuad(gl);
    const effect = createEffectPass(gl, quad.vao);
    resources = { quad, stills: { a: null, b: null }, effect };
    for (const still of ["a", "b"] as const) {
      const image = images[still];
      if (image) uploadStill(gl, resources, still, image);
    }
    return resources;
  } catch (error) {
    if (resources) deleteResources(gl, resources);
    else if (quad) deleteUnitQuad(gl, quad);
    throw error;
  }
}

function deleteResources(gl: WebGL2RenderingContext, resources: Resources): void {
  resources.effect.dispose();
  deleteUnitQuad(gl, resources.quad);
  for (const still of Object.values(resources.stills)) if (still) gl.deleteTexture(still.texture);
}

/** Starts both stills loading. Same-origin files, but `crossOrigin` keeps a CDN-hosted copy usable as a texture. */
function loadStills(state: Shared): void {
  if (typeof Image === "undefined") return;
  for (const still of ["a", "b"] as const) {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => {
      if (state.disposed) return;
      state.images[still] = image;
      const resources = state.resources;
      if (!resources || state.gl.isContextLost()) return;
      try {
        uploadStill(state.gl, resources, still, image);
      } catch (error) {
        console.warn(JSON.stringify({ level: "warn", message: "transition_tile_still_upload_failed", still, error: String(error) }));
        return;
      }
      for (const listener of [...state.listeners]) listener();
    };
    image.onerror = () => {
      console.warn(JSON.stringify({ level: "warn", message: "transition_tile_still_load_failed", still }));
    };
    image.src = TILE_STILL_URLS[still];
  }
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
  const images: LoadedImages = { a: null, b: null };
  let resources: Resources;
  try {
    resources = createResources(context, images);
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
    images,
    disposed: false,
    handles: 0,
    listeners: new Set(),
    onLost: (event) => {
      event.preventDefault();
      state.resources = null;
    },
    onRestored: () => {
      try {
        state.resources = createResources(context, state.images);
      } catch {
        return;
      }
      for (const listener of [...state.listeners]) listener();
    },
  };
  canvas.addEventListener("webglcontextlost", state.onLost);
  canvas.addEventListener("webglcontextrestored", state.onRestored);
  loadStills(state);
  return state;
}

function freeShared(state: Shared): void {
  state.disposed = true;
  state.canvas.removeEventListener("webglcontextlost", state.onLost);
  state.canvas.removeEventListener("webglcontextrestored", state.onRestored);
  if (state.resources && !state.gl.isContextLost()) deleteResources(state.gl, state.resources);
  loseContext(state.gl);
  state.canvas.width = 0;
  state.canvas.height = 0;
  state.resources = null;
  state.images.a = null;
  state.images.b = null;
  state.listeners.clear();
}

const NOOP_RENDERER: TileRenderer = {
  available: false,
  draw: () => false,
  onResourcesChange: () => () => undefined,
  release: () => undefined,
};

function drawFrame(state: Shared, target: HTMLCanvasElement, frame: TileFrame): boolean {
  const { gl, canvas } = state;
  const resources = state.resources;
  const width = Math.round(frame.width);
  const height = Math.round(frame.height);
  const still = resources?.stills[frame.still];
  // A still that has not loaded draws nothing: the tile keeps its dark fill rather than a blank or half-drawn canvas.
  if (!resources || !still || gl.isContextLost() || !(width > 0 && height > 0)) return false;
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
    { texture: still.texture, width: still.width, height: still.height },
    tileFrameSteps({ effects: frame.effects, width, height }, still.width / still.height),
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
    onResourcesChange(listener) {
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
