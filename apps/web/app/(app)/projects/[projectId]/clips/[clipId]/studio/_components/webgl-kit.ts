/**
 * WebGL2 plumbing shared by the footage canvas (`footage-canvas.ts`), its effect pass (`footage-effect-pass.ts`) and
 * the hover tiles (`transition-tile-renderer.ts`): programs, render targets, the unit quad and the Gaussian kernels.
 * Every creator either returns a whole object or frees what it made and throws.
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
 * A blur of `sigmaXPx` horizontally and `sigmaYPx` vertically (device pixels) over an area of `size` device pixels.
 * Each axis past `MAX_BLUR_SIGMA_PX` is blurred on a copy shrunk along that axis only (sigma scaled with it) and
 * stretched back with linear filtering: at that sigma the copy's pixels are far finer than the blur, so the result is
 * the same Gaussian, and a one-axis blur keeps the other axis at full resolution. Null when there is nothing to blur.
 */
export function separableBlurPlan(
  sigmaXPx: number,
  sigmaYPx: number,
  size: { readonly width: number; readonly height: number },
): GaussianBlurPlan | null {
  const blurX = sigmaXPx >= MIN_BLUR_SIGMA_PX;
  const blurY = sigmaYPx >= MIN_BLUR_SIGMA_PX;
  if (!(blurX || blurY) || !(size.width >= 1 && size.height >= 1)) return null;
  const scaleX = blurX ? Math.min(1, MAX_BLUR_SIGMA_PX / sigmaXPx) : 1;
  const scaleY = blurY ? Math.min(1, MAX_BLUR_SIGMA_PX / sigmaYPx) : 1;
  const width = Math.max(1, Math.round(size.width * scaleX));
  const height = Math.max(1, Math.round(size.height * scaleY));
  return {
    width,
    height,
    horizontal: gaussianKernel(blurX ? (sigmaXPx * width) / size.width : 0),
    vertical: gaussianKernel(blurY ? (sigmaYPx * height) / size.height : 0),
  };
}

/** An isotropic blur of `sigmaPx` device pixels: `separableBlurPlan` with the same sigma on both axes. */
export function gaussianBlurPlan(sigmaPx: number, size: { readonly width: number; readonly height: number }): GaussianBlurPlan | null {
  return separableBlurPlan(sigmaPx, sigmaPx, size);
}

export interface Program {
  readonly program: WebGLProgram;
  readonly uniforms: Record<string, WebGLUniformLocation | null>;
}

export interface RenderTarget {
  readonly texture: WebGLTexture;
  readonly framebuffer: WebGLFramebuffer;
  width: number;
  height: number;
}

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

/** Links a program with the unit quad on attribute 0 (`a_unit`) and looks its uniforms up. */
export function linkProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string, uniforms: readonly string[]): Program {
  const program = gl.createProgram();
  if (!program) throw new Error("footage_canvas_program");
  let vertexShader: WebGLShader | null = null;
  let fragmentShader: WebGLShader | null = null;
  try {
    vertexShader = compile(gl, gl.VERTEX_SHADER, vertex);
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

export function createTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error("footage_canvas_texture");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

export function createRenderTarget(gl: WebGL2RenderingContext): RenderTarget {
  const texture = createTexture(gl);
  const framebuffer = gl.createFramebuffer();
  if (!framebuffer) {
    gl.deleteTexture(texture);
    throw new Error("footage_canvas_framebuffer");
  }
  return { texture, framebuffer, width: 0, height: 0 };
}

export function deleteRenderTarget(gl: WebGL2RenderingContext, target: RenderTarget): void {
  gl.deleteTexture(target.texture);
  gl.deleteFramebuffer(target.framebuffer);
}

/** (Re)allocates a render target's storage when its size changes. */
export function sizeRenderTarget(gl: WebGL2RenderingContext, target: RenderTarget, width: number, height: number): void {
  if (target.width === width && target.height === height) return;
  target.width = width;
  target.height = height;
  gl.bindTexture(gl.TEXTURE_2D, target.texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.texture, 0);
}

export interface UnitQuad {
  readonly vao: WebGLVertexArrayObject;
  readonly buffer: WebGLBuffer;
}

/** The unit square (0..1) as a triangle strip on attribute 0. */
export function createUnitQuad(gl: WebGL2RenderingContext): UnitQuad {
  const vao = gl.createVertexArray();
  const buffer = gl.createBuffer();
  if (!vao || !buffer) {
    if (vao) gl.deleteVertexArray(vao);
    if (buffer) gl.deleteBuffer(buffer);
    throw new Error("footage_canvas_quad");
  }
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  return { vao, buffer };
}

export function deleteUnitQuad(gl: WebGL2RenderingContext, quad: UnitQuad): void {
  gl.deleteVertexArray(quad.vao);
  gl.deleteBuffer(quad.buffer);
}
