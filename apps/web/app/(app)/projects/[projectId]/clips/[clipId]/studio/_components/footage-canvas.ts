import { type FootageDrawList, type FootageUvRect, coverUvRect, footageUsesVideo, sameFootageDrawList } from "./footage-layers";

/**
 * The Studio's source-footage canvas (parity-plan §3.2, decisions.md D19): one WebGL2 context draws the background and
 * every source tile from the active deck's current frame. The compose pass renders a `FootageDrawList` into a
 * canvas-sized framebuffer; at rest that texture is copied to the screen unchanged (P5's effect pass reads the same
 * texture). Drawing is on demand: the owner calls `draw` on a display tick or a media event, and a call with the same
 * list and the same frame does nothing, so a paused preview costs nothing.
 */

/** Largest Gaussian sigma, in pixels, a blur pass runs at; a larger sigma blurs a proportionally smaller copy. */
export const MAX_BLUR_SIGMA_PX = 8;
/** Taps on each side of the centre: three sigmas of the largest sigma. */
export const MAX_BLUR_RADIUS = 3 * MAX_BLUR_SIGMA_PX;
/** A sigma below this is no blur. */
const MIN_BLUR_SIGMA_PX = 0.01;

/** One axis of a separable Gaussian: `weights[i]` for the taps at ±i, normalized so the whole kernel sums to 1. */
export interface GaussianKernel {
  readonly radius: number;
  /** Length `MAX_BLUR_RADIUS + 1`; entries past `radius` are 0. */
  readonly weights: Float32Array;
}

export function gaussianKernel(sigmaPx: number): GaussianKernel {
  const weights = new Float32Array(MAX_BLUR_RADIUS + 1);
  if (!(sigmaPx >= MIN_BLUR_SIGMA_PX)) {
    weights[0] = 1;
    return { radius: 0, weights };
  }
  const radius = Math.min(MAX_BLUR_RADIUS, Math.ceil(3 * sigmaPx));
  let sum = 0;
  for (let index = 0; index <= radius; index += 1) {
    const weight = Math.exp(-(index * index) / (2 * sigmaPx * sigmaPx));
    weights[index] = weight;
    sum += index === 0 ? weight : 2 * weight;
  }
  for (let index = 0; index <= radius; index += 1) weights[index] = weights[index]! / sum;
  return { radius, weights };
}

/** How a separable blur of an area runs: the size of the copy it blurs and each axis's kernel in that copy's pixels. */
export interface GaussianBlurPlan {
  readonly width: number;
  readonly height: number;
  readonly horizontal: GaussianKernel;
  readonly vertical: GaussianKernel;
}

/**
 * A blur of `sigmaPx` device pixels over an area of `size` device pixels. Past `MAX_BLUR_SIGMA_PX` the area is blurred
 * as a smaller copy (sigma scaled with it) and stretched back with linear filtering: at that sigma the copy's pixels
 * are far finer than the blur, so the result is the same Gaussian. Null when there is nothing to blur.
 */
export function gaussianBlurPlan(sigmaPx: number, size: { readonly width: number; readonly height: number }): GaussianBlurPlan | null {
  if (!(sigmaPx >= MIN_BLUR_SIGMA_PX) || !(size.width >= 1 && size.height >= 1)) return null;
  const scale = Math.min(1, MAX_BLUR_SIGMA_PX / sigmaPx);
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  return {
    width,
    height,
    horizontal: gaussianKernel((sigmaPx * width) / size.width),
    vertical: gaussianKernel((sigmaPx * height) / size.height),
  };
}

/** The canvas's backing store for a CSS box at a device pixel ratio: crisp at HiDPI. */
export function canvasBackingSize(cssWidth: number, cssHeight: number, dpr: number): { width: number; height: number } {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const side = (css: number) => (Number.isFinite(css) && css > 0 ? Math.max(1, Math.round(css * ratio)) : 0);
  return { width: side(cssWidth), height: side(cssHeight) };
}

export interface FootageCanvas {
  /** False when the browser gave no WebGL2 context: every call is a no-op. */
  readonly available: boolean;
  /** Sizes the backing store to a CSS box; a change redraws on the next `draw`. */
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  /**
   * Draws `list` with `video`'s current frame. Uploads the frame only when it may have changed (another element, another
   * decoded-frame serial / media time, or after `invalidateFrame`) and skips the whole draw when neither the frame nor
   * the list changed. Returns whether it drew.
   */
  draw(list: FootageDrawList | null, video: HTMLVideoElement | null, frameKey?: number): boolean;
  /** The deck presented a new frame at the same media time (`seeked`, `loadeddata`): upload it on the next draw. */
  invalidateFrame(): void;
  dispose(): void;
}

export interface FootageCanvasOptions {
  /** Something the canvas waited on arrived (the background image, a restored context): draw again. */
  onInvalidate?: () => void;
}

const NOOP_CANVAS: FootageCanvas = {
  available: false,
  resize: () => undefined,
  draw: () => false,
  invalidateFrame: () => undefined,
  dispose: () => undefined,
};

// ─── Shaders ─────────────────────────────────────────────────────────────────

/** A unit quad placed at `u_dest` in a y-down target of `u_target` units, sampling the `u_uv` window. */
const QUAD_VERTEX = `#version 300 es
in vec2 a_unit;
uniform vec4 u_dest;
uniform vec2 u_target;
uniform vec4 u_uv;
out vec2 v_uv;
out vec2 v_local;
void main() {
  vec2 p = u_dest.xy + a_unit * u_dest.zw;
  v_uv = u_uv.xy + a_unit * u_uv.zw;
  v_local = (a_unit - 0.5) * u_dest.zw;
  gl_Position = vec4(p.x / u_target.x * 2.0 - 1.0, 1.0 - p.y / u_target.y * 2.0, 0.0, 1.0);
}`;

/** A textured quad with an anti-aliased rounded-rectangle mask; output premultiplied. */
const TILE_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_half;
uniform float u_radius;
uniform float u_devicePx;
uniform float u_opacity;
in vec2 v_uv;
in vec2 v_local;
out vec4 outColor;
float roundedBox(vec2 p, vec2 halfSize, float r) {
  vec2 q = abs(p) - halfSize + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
void main() {
  vec4 color = texture(u_tex, v_uv);
  float coverage = 1.0;
  if (u_radius > 0.0) {
    coverage = clamp(0.5 - roundedBox(v_local, u_half, u_radius) * u_devicePx, 0.0, 1.0);
  }
  outColor = color * (coverage * u_opacity);
}`;

/** One axis of a separable Gaussian; the texture clamps to its edge, repeating edge pixels as FFmpeg's gblur does. */
const BLUR_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_step;
uniform float u_weights[${MAX_BLUR_RADIUS + 1}];
uniform int u_radius;
in vec2 v_uv;
out vec4 outColor;
void main() {
  vec4 sum = texture(u_tex, v_uv) * u_weights[0];
  for (int i = 1; i <= ${MAX_BLUR_RADIUS}; i++) {
    if (i > u_radius) break;
    vec2 offset = u_step * float(i);
    sum += (texture(u_tex, v_uv + offset) + texture(u_tex, v_uv - offset)) * u_weights[i];
  }
  outColor = sum;
}`;

// ─── GL resources ────────────────────────────────────────────────────────────

interface Program {
  readonly program: WebGLProgram;
  readonly uniforms: Record<string, WebGLUniformLocation | null>;
}

interface RenderTarget {
  readonly texture: WebGLTexture;
  readonly framebuffer: WebGLFramebuffer;
  width: number;
  height: number;
}

interface Resources {
  readonly tile: Program;
  readonly blur: Program;
  readonly quad: WebGLVertexArrayObject;
  readonly quadBuffer: WebGLBuffer;
  readonly video: WebGLTexture;
  readonly image: WebGLTexture;
  readonly compose: RenderTarget;
  readonly scratch: readonly [RenderTarget, RenderTarget];
}

const TILE_UNIFORMS = ["u_dest", "u_target", "u_uv", "u_tex", "u_half", "u_radius", "u_devicePx", "u_opacity"] as const;
const BLUR_UNIFORMS = ["u_dest", "u_target", "u_uv", "u_tex", "u_step", "u_weights", "u_radius"] as const;

/** Samples a y-up framebuffer texture whole: its top row is at v = 1. */
const FRAMEBUFFER_UV: FootageUvRect = { x: 0, y: 1, width: 1, height: -1 };

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("footage_canvas_shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`footage_canvas_shader: ${log ?? ""}`);
  }
  return shader;
}

function link(gl: WebGL2RenderingContext, fragment: string, uniforms: readonly string[]): Program {
  const program = gl.createProgram();
  if (!program) throw new Error("footage_canvas_program");
  let vertexShader: WebGLShader | null = null;
  let fragmentShader: WebGLShader | null = null;
  try {
    vertexShader = compile(gl, gl.VERTEX_SHADER, QUAD_VERTEX);
    fragmentShader = compile(gl, gl.FRAGMENT_SHADER, fragment);
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.bindAttribLocation(program, 0, "a_unit");
    gl.linkProgram(program);
    gl.deleteShader(vertexShader);
    vertexShader = null;
    gl.deleteShader(fragmentShader);
    fragmentShader = null;
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      const log = gl.getProgramInfoLog(program);
      throw new Error(`footage_canvas_program: ${log ?? ""}`);
    }
    return { program, uniforms: Object.fromEntries(uniforms.map((name) => [name, gl.getUniformLocation(program, name)])) };
  } catch (error) {
    if (vertexShader) gl.deleteShader(vertexShader);
    if (fragmentShader) gl.deleteShader(fragmentShader);
    gl.deleteProgram(program);
    throw error;
  }
}

function createTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error("footage_canvas_texture");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

function createRenderTarget(gl: WebGL2RenderingContext): RenderTarget {
  const texture = createTexture(gl);
  const framebuffer = gl.createFramebuffer();
  if (!framebuffer) {
    gl.deleteTexture(texture);
    throw new Error("footage_canvas_framebuffer");
  }
  return { texture, framebuffer, width: 0, height: 0 };
}

/** (Re)allocates a render target's storage when its size changes. */
function sizeRenderTarget(gl: WebGL2RenderingContext, target: RenderTarget, width: number, height: number): void {
  if (target.width === width && target.height === height) return;
  target.width = width;
  target.height = height;
  gl.bindTexture(gl.TEXTURE_2D, target.texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
}

function createResources(gl: WebGL2RenderingContext): Resources {
  let tile: Program | null = null;
  let blur: Program | null = null;
  let quad: WebGLVertexArrayObject | null = null;
  let quadBuffer: WebGLBuffer | null = null;
  let video: WebGLTexture | null = null;
  let image: WebGLTexture | null = null;
  let compose: RenderTarget | null = null;
  let scratchA: RenderTarget | null = null;
  let scratchB: RenderTarget | null = null;
  try {
    tile = link(gl, TILE_FRAGMENT, TILE_UNIFORMS);
    blur = link(gl, BLUR_FRAGMENT, BLUR_UNIFORMS);
    quad = gl.createVertexArray();
    quadBuffer = gl.createBuffer();
    if (!quad || !quadBuffer) throw new Error("footage_canvas_quad");
    gl.bindVertexArray(quad);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    video = createTexture(gl);
    image = createTexture(gl);
    compose = createRenderTarget(gl);
    scratchA = createRenderTarget(gl);
    scratchB = createRenderTarget(gl);
    return { tile, blur, quad, quadBuffer, video, image, compose, scratch: [scratchA, scratchB] };
  } catch (error) {
    if (tile) gl.deleteProgram(tile.program);
    if (blur) gl.deleteProgram(blur.program);
    if (quad) gl.deleteVertexArray(quad);
    if (quadBuffer) gl.deleteBuffer(quadBuffer);
    if (video) gl.deleteTexture(video);
    if (image) gl.deleteTexture(image);
    for (const target of [compose, scratchA, scratchB]) {
      if (!target) continue;
      gl.deleteTexture(target.texture);
      gl.deleteFramebuffer(target.framebuffer);
    }
    throw error;
  }
}

function deleteResources(gl: WebGL2RenderingContext, resources: Resources): void {
  gl.deleteProgram(resources.tile.program);
  gl.deleteProgram(resources.blur.program);
  gl.deleteVertexArray(resources.quad);
  gl.deleteBuffer(resources.quadBuffer);
  gl.deleteTexture(resources.video);
  gl.deleteTexture(resources.image);
  for (const target of [resources.compose, ...resources.scratch]) {
    gl.deleteTexture(target.texture);
    gl.deleteFramebuffer(target.framebuffer);
  }
}

// ─── Drawing ─────────────────────────────────────────────────────────────────

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface QuadDraw {
  readonly texture: WebGLTexture;
  /** Where, in `target` units, y down. */
  readonly destination: Rect;
  readonly target: { readonly width: number; readonly height: number };
  readonly uv: FootageUvRect;
  readonly radius?: number;
  readonly devicePx?: number;
  readonly opacity?: number;
}

function drawTileQuad(gl: WebGL2RenderingContext, resources: Resources, quad: QuadDraw): void {
  const { tile } = resources;
  const u = tile.uniforms;
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook.
  gl.useProgram(tile.program);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, quad.texture);
  gl.uniform1i(u.u_tex!, 0);
  gl.uniform4f(u.u_dest!, quad.destination.x, quad.destination.y, quad.destination.width, quad.destination.height);
  gl.uniform2f(u.u_target!, quad.target.width, quad.target.height);
  gl.uniform4f(u.u_uv!, quad.uv.x, quad.uv.y, quad.uv.width, quad.uv.height);
  gl.uniform2f(u.u_half!, quad.destination.width / 2, quad.destination.height / 2);
  const radius = Math.max(0, Math.min(quad.radius ?? 0, quad.destination.width / 2, quad.destination.height / 2));
  gl.uniform1f(u.u_radius!, radius);
  gl.uniform1f(u.u_devicePx!, quad.devicePx ?? 1);
  gl.uniform1f(u.u_opacity!, Math.max(0, Math.min(1, quad.opacity ?? 1)));
  gl.bindVertexArray(resources.quad);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

function bindTarget(gl: WebGL2RenderingContext, target: RenderTarget | null, width: number, height: number): void {
  gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.framebuffer : null);
  gl.viewport(0, 0, width, height);
}

function blurPass(
  gl: WebGL2RenderingContext,
  resources: Resources,
  source: RenderTarget,
  destination: RenderTarget,
  kernel: GaussianKernel,
  step: readonly [number, number],
): void {
  const { blur } = resources;
  const u = blur.uniforms;
  bindTarget(gl, destination, destination.width, destination.height);
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook.
  gl.useProgram(blur.program);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, source.texture);
  gl.uniform1i(u.u_tex!, 0);
  gl.uniform4f(u.u_dest!, 0, 0, 1, 1);
  gl.uniform2f(u.u_target!, 1, 1);
  gl.uniform4f(u.u_uv!, FRAMEBUFFER_UV.x, FRAMEBUFFER_UV.y, FRAMEBUFFER_UV.width, FRAMEBUFFER_UV.height);
  gl.uniform2f(u.u_step!, step[0], step[1]);
  gl.uniform1fv(u.u_weights!, kernel.weights);
  gl.uniform1i(u.u_radius!, kernel.radius);
  gl.bindVertexArray(resources.quad);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

/**
 * Separable Gaussian of a window of `texture` (P5 reuses it for the effect pass): the window is drawn into the first
 * scratch target at the plan's size, blurred horizontally into the second and vertically back. Returns the target
 * holding the result (y up). Leaves blending disabled.
 */
function separableBlur(
  gl: WebGL2RenderingContext,
  resources: Resources,
  texture: WebGLTexture,
  uv: FootageUvRect,
  plan: GaussianBlurPlan,
): RenderTarget {
  const [first, second] = resources.scratch;
  sizeRenderTarget(gl, first, plan.width, plan.height);
  sizeRenderTarget(gl, second, plan.width, plan.height);
  gl.disable(gl.BLEND);
  bindTarget(gl, first, plan.width, plan.height);
  drawTileQuad(gl, resources, {
    texture,
    destination: { x: 0, y: 0, width: plan.width, height: plan.height },
    target: { width: plan.width, height: plan.height },
    uv,
  });
  blurPass(gl, resources, first, second, plan.horizontal, [1 / plan.width, 0]);
  blurPass(gl, resources, second, first, plan.vertical, [0, 1 / plan.height]);
  return first;
}

/** Fills a canvas-unit rectangle of the bound target with a colour (straight alpha in, premultiplied out). */
function fillRect(
  gl: WebGL2RenderingContext,
  rect: Rect,
  devicePx: { x: number; y: number },
  backing: { width: number; height: number },
  color: readonly [number, number, number, number],
): void {
  const left = Math.round(rect.x * devicePx.x);
  const right = Math.round((rect.x + rect.width) * devicePx.x);
  const top = Math.round(rect.y * devicePx.y);
  const bottom = Math.round((rect.y + rect.height) * devicePx.y);
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(left, backing.height - bottom, Math.max(0, right - left), Math.max(0, bottom - top));
  const [r, g, b, a] = color;
  gl.clearColor(r * a, g * a, b * a, a);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.disable(gl.SCISSOR_TEST);
}

const HAVE_CURRENT_DATA = 2;

interface ImageState {
  readonly url: string;
  readonly element: HTMLImageElement;
  loaded: boolean;
  uploaded: boolean;
}

/** Creates the footage canvas on `canvas`; without WebGL2 (a test DOM, a blocked GPU) it returns a no-op handle. */
export function createFootageCanvas(canvas: HTMLCanvasElement, options: FootageCanvasOptions = {}): FootageCanvas {
  let context: WebGL2RenderingContext | null = null;
  try {
    context = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    }) as WebGL2RenderingContext | null;
  } catch {
    context = null;
  }
  if (!context) return NOOP_CANVAS;
  const gl = context;

  let resources: Resources | null = null;
  try {
    resources = createResources(gl);
  } catch (error) {
    console.warn(JSON.stringify({ level: "warn", message: "footage_canvas_init_failed", error: String(error) }));
    return NOOP_CANVAS;
  }

  let disposed = false;
  let lost = false;
  /** Something besides the list changed since the last draw (size, image, a restored context). */
  let dirty = true;
  let lastList: FootageDrawList | null = null;
  let frameElement: HTMLVideoElement | null = null;
  let frameTime = Number.NaN;
  let frameStale = true;
  let hasFrame = false;
  let refusedFrame = false;
  let image: ImageState | null = null;

  const invalidate = () => {
    dirty = true;
    options.onInvalidate?.();
  };

  const onContextLost = (event: Event) => {
    event.preventDefault();
    lost = true;
    resources = null;
  };
  const onContextRestored = () => {
    if (disposed) return;
    try {
      resources = createResources(gl);
    } catch {
      return;
    }
    lost = false;
    hasFrame = false;
    frameStale = true;
    if (image) image.uploaded = false;
    invalidate();
  };
  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);

  /** Uploads the deck's frame when it may differ from the texture's; returns whether it did. */
  const uploadFrame = (active: Resources, video: HTMLVideoElement | null, frameKey?: number): boolean => {
    if (!video || video.readyState < HAVE_CURRENT_DATA || !(video.videoWidth > 0)) return false;
    const stamp = frameKey ?? video.currentTime;
    if (video === frameElement && stamp === frameTime && !frameStale && hasFrame) return false;
    gl.bindTexture(gl.TEXTURE_2D, active.video);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch (error) {
      // A cross-origin frame without CORS (decisions.md D21): the tiles stay empty rather than throwing every tick.
      if (!refusedFrame) {
        refusedFrame = true;
        console.warn(JSON.stringify({ level: "warn", message: "footage_canvas_frame_refused", error: String(error) }));
      }
      return false;
    }
    frameElement = video;
    frameTime = stamp;
    frameStale = false;
    hasFrame = true;
    return true;
  };

  const loadImage = (url: string): ImageState => {
    if (image?.url === url) return image;
    if (image) {
      image.element.onload = null;
      image.element.onerror = null;
    }
    const element = new Image();
    const state: ImageState = { url, element, loaded: false, uploaded: false };
    element.crossOrigin = "anonymous";
    element.decoding = "async";
    element.onload = () => {
      if (image !== state || disposed) return;
      state.loaded = true;
      invalidate();
    };
    element.onerror = () => {
      if (image !== state || disposed) return;
      console.warn(JSON.stringify({ level: "warn", message: "footage_canvas_background_image_failed" }));
    };
    element.src = url;
    image = state;
    return state;
  };

  /** The background image's texture, uploaded once per load; null until it has loaded. */
  const imageTexture = (active: Resources, url: string): ImageState | null => {
    const state = loadImage(url);
    if (!state.loaded) return null;
    if (!state.uploaded) {
      gl.bindTexture(gl.TEXTURE_2D, active.image);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, state.element);
      } catch {
        return null;
      }
      state.uploaded = true;
    }
    return state;
  };

  /** The compose pass: the list into the canvas-sized framebuffer. */
  const compose = (active: Resources, list: FootageDrawList | null): void => {
    const backing = { width: canvas.width, height: canvas.height };
    sizeRenderTarget(gl, active.compose, backing.width, backing.height);
    bindTarget(gl, active.compose, backing.width, backing.height);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!list || !(list.canvas.width > 0 && list.canvas.height > 0)) return;
    const devicePx = { x: backing.width / list.canvas.width, y: backing.height / list.canvas.height };
    const background = list.background;
    if (background?.kind === "color") {
      fillRect(gl, background.destination, devicePx, backing, background.color);
    } else if (background?.kind === "image") {
      fillRect(gl, background.destination, devicePx, backing, background.fallbackColor);
      const state = imageTexture(active, background.url);
      if (state) {
        bindTarget(gl, active.compose, backing.width, backing.height);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        drawTileQuad(gl, active, {
          texture: active.image,
          destination: background.destination,
          target: list.canvas,
          uv: coverUvRect({ width: state.element.naturalWidth, height: state.element.naturalHeight }, background.destination),
        });
      }
    } else if (background?.kind === "blur" && hasFrame) {
      const plan = gaussianBlurPlan(background.sigmaPx * devicePx.x, {
        width: background.destination.width * devicePx.x,
        height: background.destination.height * devicePx.y,
      });
      let texture = active.video;
      let uv = background.sourceUv;
      if (plan) {
        texture = separableBlur(gl, active, active.video, background.sourceUv, plan).texture;
        uv = FRAMEBUFFER_UV;
      }
      bindTarget(gl, active.compose, backing.width, backing.height);
      gl.disable(gl.BLEND);
      drawTileQuad(gl, active, { texture, destination: background.destination, target: list.canvas, uv });
    }
    if (!hasFrame || list.tiles.length === 0) return;
    bindTarget(gl, active.compose, backing.width, backing.height);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    for (const tile of list.tiles) {
      drawTileQuad(gl, active, {
        texture: active.video,
        destination: tile.destination,
        target: list.canvas,
        uv: tile.sourceUv,
        radius: tile.radiusPx,
        devicePx: devicePx.x,
        opacity: tile.opacity,
      });
    }
  };

  /** At rest the effect pass is the identity: the composed texture is copied to the screen. */
  const present = (active: Resources): void => {
    bindTarget(gl, null, canvas.width, canvas.height);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    drawTileQuad(gl, active, {
      texture: active.compose.texture,
      destination: { x: 0, y: 0, width: 1, height: 1 },
      target: { width: 1, height: 1 },
      uv: FRAMEBUFFER_UV,
    });
  };

  return {
    available: true,
    resize(cssWidth, cssHeight, dpr) {
      if (disposed) return;
      const size = canvasBackingSize(cssWidth, cssHeight, dpr);
      if (canvas.width === size.width && canvas.height === size.height) return;
      // Resizing clears the drawing buffer: the next draw must repaint even with the same list and frame.
      canvas.width = size.width;
      canvas.height = size.height;
      dirty = true;
    },
    draw(list, video, frameKey) {
      const active = resources;
      if (disposed || lost || !active || gl.isContextLost()) return false;
      if (!(canvas.width > 0 && canvas.height > 0)) return false;
      const uploaded = list && footageUsesVideo(list) ? uploadFrame(active, video, frameKey) : false;
      if (!uploaded && !dirty && sameFootageDrawList(list, lastList)) return false;
      lastList = list;
      dirty = false;
      compose(active, list);
      present(active);
      return true;
    },
    invalidateFrame() {
      frameStale = true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      if (image) {
        image.element.onload = null;
        image.element.onerror = null;
        image = null;
      }
      if (resources && !gl.isContextLost()) deleteResources(gl, resources);
      resources = null;
      lastList = null;
      frameElement = null;
    },
  };
}
