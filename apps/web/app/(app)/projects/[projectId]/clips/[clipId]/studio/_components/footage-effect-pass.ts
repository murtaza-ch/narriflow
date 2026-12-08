import {
  LIGHT_FIELD_CONSTANTS,
  PICTURE_EFFECT_ANCHOR,
  PICTURE_EFFECT_CONSTANTS,
  type PictureEffectCoverSample,
  type PictureEffectSample,
} from "@narriflow/composition-plan";
import {
  MAX_BLUR_RADIUS,
  type Program,
  type RenderTarget,
  createRenderTarget,
  deleteRenderTarget,
  linkProgram,
  separableBlurPlan,
  sizeRenderTarget,
} from "./webgl-kit";

/**
 * The picture-effect pass (parity-plan §2.2, §3.2): the shared model's samples drawn on a composed picture in WebGL2,
 * in the export's order (`apps/media/src/picture-effect-stage.ts`):
 *
 * 1. the Animation's scale about the centre, clipped to the canvas;
 * 2. the Transition's horizontal pre-blur (Stretch);
 * 3. its geometry (scale, offset, mirrored or black outside) with the 11 radial taps folded in (Push in);
 * 4. its blur after geometry (Slide's one-axis smear, Blur and Wink's isotropic Gaussian), mirrored at the edges;
 * 5. Wink's reveal, 6. Light, 7. the above-footage covers (Flash), in one final pass.
 *
 * `effectPassSteps` turns the samples into the passes and their uniforms; it is pure, so the numbers are checked without
 * a GPU. `createEffectPass` runs them. The Studio's footage canvas and the hover tiles share both.
 *
 * Coordinates: every texture is a y-up framebuffer, so GL UV `(u, v)` has `v = 1` at the visual top. The model's
 * offsets are y-down canvas fractions; the geometry step carries them as GL UV (`offsetY` negated).
 */

/** The two samples the effect pass draws. `covers` adds frame-top covers onto the picture (the hover tiles only). */
export interface FootageEffects {
  readonly animation: PictureEffectSample | null;
  readonly transition: PictureEffectSample | null;
  readonly covers?: readonly PictureEffectCoverSample[];
}

/** What a scale below 1 or an offset shows: the mirrored picture, opaque black, or nothing (clipped). */
export type EffectOutside = "mirror" | "black" | "clip";
const OUTSIDE_MODE: Record<EffectOutside, number> = { mirror: 0, black: 1, clip: 2 };

export interface EffectCover {
  readonly rgb: readonly [number, number, number];
  readonly alpha: number;
}

export type EffectStep =
  | {
      readonly kind: "geometry";
      /** Scale about the centre. */
      readonly scale: readonly [number, number];
      /** Displacement in GL UV (v up), after scaling. */
      readonly offset: readonly [number, number];
      readonly outside: EffectOutside;
      /** Taps at scale `scale × (1 + radial k / 5)`, k = -5..5, averaged; 0 is one tap. */
      readonly radial: number;
    }
  /** A separable Gaussian, sigma in pixels of the output on each axis, mirrored at the edges. */
  | { readonly kind: "blur"; readonly sigmaPx: readonly [number, number] }
  /** The last pass, into the output: Wink's reveal, Light, then the covers in order. */
  | {
      readonly kind: "finish";
      readonly reveal: number;
      readonly light: { readonly intensity: number; readonly tint: readonly [number, number, number] } | null;
      readonly covers: readonly EffectCover[];
    };

/** Covers the finish pass lays at once: a Transition's, an Animation's, and room to spare. */
export const MAX_EFFECT_COVERS = 4;
const TAP_HALF = (PICTURE_EFFECT_CONSTANTS.pushInRadialTaps - 1) / 2;
const EPSILON = 1e-9;
const MIN_SIGMA_PX = 0.01;

/** `#RRGGBB` (or `#RGB`) as 0..1 channels; anything else is black. */
export function coverRgb(color: string): readonly [number, number, number] {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())?.[1];
  if (!hex) return [0, 0, 0];
  const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join("") : hex;
  return [0, 2, 4].map((index) => Number.parseInt(full.slice(index, index + 2), 16) / 255) as unknown as readonly [number, number, number];
}

const moves = (scaleX: number, scaleY: number, offsetX: number, offsetY: number, radial: number): boolean =>
  Math.abs(scaleX - 1) > EPSILON || Math.abs(scaleY - 1) > EPSILON || Math.abs(offsetX) > EPSILON || Math.abs(offsetY) > EPSILON || radial > EPSILON;

/**
 * The passes that draw `effects` on a picture of `size` output pixels, ending in the finish pass; null when the result
 * is the picture unchanged (the caller blits it).
 */
export function effectPassSteps(effects: FootageEffects | null, size: { readonly width: number; readonly height: number }): EffectStep[] | null {
  if (!effects) return null;
  if (PICTURE_EFFECT_ANCHOR.x !== 0.5 || PICTURE_EFFECT_ANCHOR.y !== 0.5) throw new Error("the effect pass expects a centred anchor");
  const steps: EffectStep[] = [];
  const { animation, transition } = effects;
  const covers: EffectCover[] = [];
  const addCovers = (list: readonly PictureEffectCoverSample[]) => {
    for (const cover of list) {
      if (cover.alpha > EPSILON) covers.push({ rgb: coverRgb(cover.color), alpha: Math.min(1, cover.alpha) });
    }
  };

  // 1. The Animation's scale, clipped to the canvas.
  if (animation) {
    if (moves(animation.scaleX, animation.scaleY, 0, 0, 0)) {
      steps.push({ kind: "geometry", scale: [animation.scaleX, animation.scaleY], offset: [0, 0], outside: "clip", radial: 0 });
    }
    addCovers(animation.covers.filter((cover) => cover.layer === "above-footage"));
  }

  let reveal = 1;
  let light: Extract<EffectStep, { kind: "finish" }>["light"] = null;
  if (transition) {
    const { width, height } = size;
    // 2. Stretch's horizontal smear, before the geometry widens it.
    if (transition.preBlurX * width >= MIN_SIGMA_PX) steps.push({ kind: "blur", sigmaPx: [transition.preBlurX * width, 0] });
    // 3. Geometry with the radial taps.
    const { scaleX, scaleY, offsetX, offsetY, radial } = transition;
    if (moves(scaleX, scaleY, offsetX, offsetY, radial)) {
      steps.push({ kind: "geometry", scale: [scaleX, scaleY], offset: [offsetX, -offsetY], outside: transition.outside, radial: Math.max(0, radial) });
    }
    // 4. Blur after geometry: `blur` is sigma / width on both axes (isotropic in pixels), `blurX` sigma / width,
    // `blurY` sigma / height. Successive Gaussians add in quadrature.
    const sigmaX = Math.hypot(transition.blur * width, transition.blurX * width);
    const sigmaY = Math.hypot(transition.blur * width, transition.blurY * height);
    if (sigmaX >= MIN_SIGMA_PX || sigmaY >= MIN_SIGMA_PX) {
      steps.push({ kind: "blur", sigmaPx: [sigmaX >= MIN_SIGMA_PX ? sigmaX : 0, sigmaY >= MIN_SIGMA_PX ? sigmaY : 0] });
    }
    reveal = Math.min(1, Math.max(0, transition.reveal));
    if (transition.light && transition.light.intensity > EPSILON) light = { intensity: transition.light.intensity, tint: transition.light.tint };
    addCovers(transition.covers.filter((cover) => cover.layer === "above-footage"));
  }
  if (effects.covers) addCovers(effects.covers);

  const finish: EffectStep = { kind: "finish", reveal, light, covers: covers.slice(0, MAX_EFFECT_COVERS) };
  if (steps.length === 0 && reveal >= 1 - EPSILON && !light && finish.covers.length === 0) return null;
  steps.push(finish);
  return steps;
}

/** Deep equality of two step lists (null is the identity): a redraw with the same passes would paint the same pixels. */
export function sameEffectSteps(left: readonly EffectStep[] | null, right: readonly EffectStep[] | null): boolean {
  return sameValue(left, right);
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => sameValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
}

// ─── Shaders ─────────────────────────────────────────────────────────────────

/** A float literal GLSL accepts (`1.0`, never `1`). */
export function glslFloat(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`not a finite number: ${value}`);
  return Number.isInteger(value) ? value.toFixed(1) : String(value);
}

const glslVec = (values: readonly number[]) => `vec${values.length}(${values.map(glslFloat).join(", ")})`;

/** A full-target quad; `v_uv` is GL UV of the target (v up). */
const EFFECT_VERTEX = `#version 300 es
in vec2 a_unit;
out vec2 v_uv;
void main() {
  v_uv = a_unit;
  gl_Position = vec4(a_unit * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Mirrored wrap of any coordinate, negative or past 1: a triangle wave with period 2 (`MIRRORED_REPEAT`). */
const MIRROR_WRAP = `float mirrorWrap(float x) { return 1.0 - abs(mod(abs(x), 2.0) - 1.0); }
vec2 mirrorWrap2(vec2 p) { return vec2(mirrorWrap(p.x), mirrorWrap(p.y)); }`;

export const GEOMETRY_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_scale;
uniform vec2 u_offset;
uniform int u_outside;
uniform float u_radial;
in vec2 v_uv;
out vec4 outColor;
${MIRROR_WRAP}
vec4 tap(vec2 uv) {
  if (u_outside == ${OUTSIDE_MODE.mirror}) return texture(u_tex, mirrorWrap2(uv));
  vec4 color = texture(u_tex, clamp(uv, 0.0, 1.0));
  bool outside = uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0;
  if (!outside) return color;
  return u_outside == ${OUTSIDE_MODE.black} ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(0.0);
}
void main() {
  vec2 p = v_uv - 0.5 - u_offset;
  if (u_radial <= 0.0) {
    outColor = tap(0.5 + p / u_scale);
    return;
  }
  vec4 sum = vec4(0.0);
  for (int k = -${TAP_HALF}; k <= ${TAP_HALF}; k++) {
    sum += tap(0.5 + p / (u_scale * (1.0 + u_radial * float(k) / ${glslFloat(TAP_HALF)})));
  }
  outColor = sum / ${glslFloat(2 * TAP_HALF + 1)};
}`;

/** One axis of a separable Gaussian, sampling mirrored past the edges (as `gblur` does). */
export const AXIS_BLUR_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_step;
uniform float u_weights[${MAX_BLUR_RADIUS + 1}];
uniform int u_radius;
in vec2 v_uv;
out vec4 outColor;
${MIRROR_WRAP}
void main() {
  vec4 sum = texture(u_tex, v_uv) * u_weights[0];
  for (int i = 1; i <= ${MAX_BLUR_RADIUS}; i++) {
    if (i > u_radius) break;
    vec2 offset = u_step * float(i);
    sum += (texture(u_tex, mirrorWrap2(v_uv + offset)) + texture(u_tex, mirrorWrap2(v_uv - offset))) * u_weights[i];
  }
  outColor = sum;
}`;

const L = LIGHT_FIELD_CONSTANTS;
const DISCS = L.centers
  .map(
    ([cx, cy], index) =>
      `  field = max(field, ${glslFloat(L.weights[index]!)} * (1.0 - smoothstep(0.0, ${glslFloat(L.radii[index]!)}, length(uv - ${glslVec([cx, cy])}))));`,
  )
  .join("\n");
const SOFTNESS = PICTURE_EFFECT_CONSTANTS.wink.softness;

/**
 * Wink's reveal, OpusClip's Lighting shader (P0 §5, `LIGHT_FIELD_CONSTANTS`; `lightFieldAt` is the same field in
 * JavaScript) and the covers. Colours are premultiplied; light works on the straight colour and keeps the alpha.
 */
export const FINISH_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform float u_reveal;
uniform float u_lightIntensity;
uniform vec3 u_tint;
uniform int u_coverCount;
uniform vec4 u_covers[${MAX_EFFECT_COVERS}];
in vec2 v_uv;
out vec4 outColor;
float lightHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float lightField(vec2 uv) {
  float field = 0.0;
${DISCS}
  float n = 0.5 * lightHash(8.0 * uv) + 0.25 * lightHash(16.0 * uv) + 0.125 * lightHash(32.0 * uv);
  return smoothstep(0.0, ${glslFloat(L.softness + 0.1)}, field * mix(${glslFloat(L.noiseRange[0])}, ${glslFloat(L.noiseRange[1])}, n));
}
void main() {
  vec4 color = texture(u_tex, v_uv);
  if (u_reveal < 1.0) {
    // Row from the top: the masks close from the bottom and the top (pictureEffectRevealAlpha).
    float y = 1.0 - v_uv.y;
    float edge = ${glslFloat(-SOFTNESS)} + ${glslFloat(1 + 2 * SOFTNESS)} * u_reveal;
    float mask = (1.0 - smoothstep(edge - ${glslFloat(SOFTNESS)}, edge + ${glslFloat(SOFTNESS)}, y))
      * (1.0 - smoothstep(edge - ${glslFloat(SOFTNESS)}, edge + ${glslFloat(SOFTNESS)}, 1.0 - y));
    color = vec4(color.rgb * mask, color.a * mask + (1.0 - mask));
  }
  if (u_lightIntensity > 0.0) {
    float lit = clamp(lightField(v_uv) * u_lightIntensity, 0.0, 1.0);
    vec3 rgb = color.a > 0.0 ? color.rgb / color.a : vec3(0.0);
    rgb = clamp(mix(rgb, u_tint, ${glslFloat(L.blendStrength)} * lit) + ${glslFloat(L.addLightStrength)} * lit * u_tint + lit * ${glslVec(L.warmOffset)}, 0.0, 1.0);
    color = vec4(rgb * color.a, color.a);
  }
  for (int i = 0; i < ${MAX_EFFECT_COVERS}; i++) {
    if (i >= u_coverCount) break;
    vec4 cover = u_covers[i];
    color = vec4(cover.rgb * cover.a + color.rgb * (1.0 - cover.a), cover.a + color.a * (1.0 - cover.a));
  }
  outColor = color;
}`;

const GEOMETRY_UNIFORMS = ["u_tex", "u_scale", "u_offset", "u_outside", "u_radial"] as const;
const BLUR_UNIFORMS = ["u_tex", "u_step", "u_weights", "u_radius"] as const;
const FINISH_UNIFORMS = ["u_tex", "u_reveal", "u_lightIntensity", "u_tint", "u_coverCount", "u_covers"] as const;

// ─── Runner ──────────────────────────────────────────────────────────────────

/** A texture the pass reads: its [0, 1] UV square is the whole picture. */
export interface EffectSurface {
  readonly texture: WebGLTexture;
  readonly width: number;
  readonly height: number;
}

/** Where the last pass draws: a framebuffer (null: the canvas) and the viewport in it. */
export interface EffectOutput {
  readonly framebuffer: WebGLFramebuffer | null;
  readonly width: number;
  readonly height: number;
}

export interface EffectPass {
  /** Runs `steps` (from `effectPassSteps`) on `source` into `output`. Leaves blending and scissoring disabled. */
  run(source: EffectSurface, steps: readonly EffectStep[], output: EffectOutput): void;
  dispose(): void;
}

/** Creates the pass's programs and scratch targets on `gl`; `quad` is the caller's unit quad. Throws after freeing what it made. */
export function createEffectPass(gl: WebGL2RenderingContext, quad: WebGLVertexArrayObject): EffectPass {
  const programs: Program[] = [];
  const targets: RenderTarget[] = [];
  const free = () => {
    for (const program of programs) gl.deleteProgram(program.program);
    for (const target of targets) deleteRenderTarget(gl, target);
    programs.length = 0;
    targets.length = 0;
  };
  try {
    programs.push(linkProgram(gl, EFFECT_VERTEX, GEOMETRY_FRAGMENT, GEOMETRY_UNIFORMS));
    programs.push(linkProgram(gl, EFFECT_VERTEX, AXIS_BLUR_FRAGMENT, BLUR_UNIFORMS));
    programs.push(linkProgram(gl, EFFECT_VERTEX, FINISH_FRAGMENT, FINISH_UNIFORMS));
    // Two full-size targets for geometry, two for blur copies (sized per blur).
    for (let index = 0; index < 4; index += 1) targets.push(createRenderTarget(gl));
  } catch (error) {
    free();
    throw error;
  }
  const [geometry, blur, finish] = programs as [Program, Program, Program];
  const [full0, full1, small0, small1] = targets as [RenderTarget, RenderTarget, RenderTarget, RenderTarget];

  const bind = (framebuffer: WebGLFramebuffer | null, width: number, height: number) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.viewport(0, 0, width, height);
  };
  const use = (program: Program, texture: WebGLTexture) => {
    // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's useProgram, not a React hook.
    gl.useProgram(program.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(program.uniforms.u_tex!, 0);
  };
  const drawQuad = () => {
    gl.bindVertexArray(quad);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };
  const drawGeometry = (source: EffectSurface, step: Extract<EffectStep, { kind: "geometry" }>) => {
    use(geometry, source.texture);
    const u = geometry.uniforms;
    gl.uniform2f(u.u_scale!, step.scale[0], step.scale[1]);
    gl.uniform2f(u.u_offset!, step.offset[0], step.offset[1]);
    gl.uniform1i(u.u_outside!, OUTSIDE_MODE[step.outside]);
    gl.uniform1f(u.u_radial!, step.radial);
    drawQuad();
  };
  const toTarget = (target: RenderTarget, width: number, height: number): EffectSurface => {
    sizeRenderTarget(gl, target, width, height);
    bind(target.framebuffer, width, height);
    return { texture: target.texture, width, height };
  };

  return {
    run(source, steps, output) {
      gl.disable(gl.BLEND);
      gl.disable(gl.SCISSOR_TEST);
      let current = source;
      steps.forEach((step, index) => {
        const last = index === steps.length - 1;
        if (step.kind === "geometry") {
          let next: EffectSurface;
          if (last) {
            bind(output.framebuffer, output.width, output.height);
            next = current;
          } else {
            next = toTarget(current.texture === full0.texture ? full1 : full0, output.width, output.height);
          }
          drawGeometry(current, step);
          current = next;
          return;
        }
        if (step.kind === "blur") {
          const plan = separableBlurPlan(step.sigmaPx[0], step.sigmaPx[1], output);
          if (!plan) return;
          // Copy into a blur-sized target (a shrink along a blurred axis), then blur each axis in turn.
          let from = current.texture === small0.texture ? small0 : small1;
          let to = from === small0 ? small1 : small0;
          // `to` first holds the copy; the passes then alternate between the two.
          toTarget(to, plan.width, plan.height);
          drawGeometry(current, { kind: "geometry", scale: [1, 1], offset: [0, 0], outside: "clip", radial: 0 });
          [from, to] = [to, from];
          for (const [kernel, stepUv] of [
            [plan.horizontal, [1 / plan.width, 0]],
            [plan.vertical, [0, 1 / plan.height]],
          ] as const) {
            if (kernel.radius === 0) continue;
            toTarget(to, plan.width, plan.height);
            use(blur, from.texture);
            gl.uniform2f(blur.uniforms.u_step!, stepUv[0], stepUv[1]);
            gl.uniform1fv(blur.uniforms.u_weights!, kernel.weights);
            gl.uniform1i(blur.uniforms.u_radius!, kernel.radius);
            drawQuad();
            [from, to] = [to, from];
          }
          current = { texture: from.texture, width: plan.width, height: plan.height };
          return;
        }
        bind(output.framebuffer, output.width, output.height);
        use(finish, current.texture);
        const u = finish.uniforms;
        gl.uniform1f(u.u_reveal!, step.reveal);
        gl.uniform1f(u.u_lightIntensity!, step.light?.intensity ?? 0);
        const tint = step.light?.tint ?? [0, 0, 0];
        gl.uniform3f(u.u_tint!, tint[0], tint[1], tint[2]);
        gl.uniform1i(u.u_coverCount!, step.covers.length);
        const covers = new Float32Array(4 * MAX_EFFECT_COVERS);
        step.covers.forEach((cover, coverIndex) => {
          covers.set([...cover.rgb, cover.alpha], coverIndex * 4);
        });
        gl.uniform4fv(u.u_covers!, covers);
        drawQuad();
      });
    },
    dispose: free,
  };
}
