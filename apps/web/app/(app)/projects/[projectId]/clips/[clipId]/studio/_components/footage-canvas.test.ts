import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  MAX_BLUR_RADIUS,
  MAX_BLUR_SIGMA_PX,
  canvasBackingSize,
  createFootageCanvas,
  gaussianBlurPlan,
  gaussianKernel,
} from "./footage-canvas";
import { evaluatePictureEffect, LIGHT_FIELD_CONSTANTS, type PictureEffectSample } from "@narriflow/composition-plan";
import {
  AXIS_BLUR_FRAGMENT,
  coverRgb,
  type EffectStep,
  effectPassSteps,
  FINISH_FRAGMENT,
  GEOMETRY_FRAGMENT,
  glslFloat,
} from "./footage-effect-pass";
import type { FootageDrawList } from "./footage-layers";

/** A WebGL2 context that records every call: constants read as their names, objects are fresh tokens. */
function fakeGl(options: { failProgramAt?: number } = {}) {
  const calls: { name: string; args: unknown[] }[] = [];
  const state = { lost: false, throwOnVideoUpload: false };
  let programLinks = 0;
  const handlers: Record<string, (...args: unknown[]) => unknown> = {
    getShaderParameter: () => true,
    getProgramParameter: () => {
      programLinks += 1;
      return options.failProgramAt === undefined || programLinks !== options.failProgramAt;
    },
    isContextLost: () => state.lost,
    getUniformLocation: (_program, name) => ({ uniform: name }),
    texImage2D: (...args) => {
      if (state.throwOnVideoUpload && args[5] instanceof FakeVideo) throw new Error("SecurityError");
    },
  };
  const gl = new Proxy(
    {},
    {
      get(_target, property) {
        if (typeof property !== "string") return undefined;
        if (/^[A-Z0-9_]+$/u.test(property)) return property;
        return (...args: unknown[]) => {
          calls.push({ name: property, args });
          const handler = handlers[property];
          if (handler) return handler(...args);
          return property.startsWith("create") ? { token: property } : undefined;
        };
      },
    },
  );
  return { gl, calls, state };
}

class FakeCanvas {
  width = 0;
  height = 0;
  readonly listeners = new Map<string, (event: Event) => void>();
  constructor(private readonly context: unknown) {}
  getContext(kind: string) {
    if (this.context instanceof Error) throw this.context;
    return kind === "webgl2" ? this.context : null;
  }
  addEventListener(type: string, listener: (event: Event) => void) {
    this.listeners.set(type, listener);
  }
  removeEventListener(type: string) {
    this.listeners.delete(type);
  }
  fire(type: string) {
    const event = { preventDefault: () => undefined } as Event;
    this.listeners.get(type)?.(event);
  }
}

class FakeVideo {
  readyState = 4;
  videoWidth = 1920;
  currentTime = 1;
}

const order: string[] = [];
class FakeImage {
  static last: FakeImage | null = null;
  naturalWidth = 2000;
  naturalHeight = 1000;
  decoding = "auto";
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private origin: string | null = null;
  private source = "";
  constructor() {
    FakeImage.last = this;
  }
  set crossOrigin(value: string | null) {
    order.push("crossOrigin");
    this.origin = value;
  }
  get crossOrigin() {
    return this.origin;
  }
  set src(value: string) {
    order.push("src");
    this.source = value;
  }
  get src() {
    return this.source;
  }
}

const CANVAS = { width: 1080, height: 1920 };
const TILE_LIST: FootageDrawList = {
  canvas: CANVAS,
  background: { kind: "color", destination: { x: 0, y: 0, ...CANVAS }, color: [0, 0, 0, 1] },
  tiles: [
    { id: "a", destination: { x: 0, y: 656, width: 1080, height: 608 }, sourceUv: { x: 0, y: 0, width: 1, height: 1 }, radiusPx: 24, opacity: 1 },
  ],
};
const BLUR_LIST: FootageDrawList = {
  ...TILE_LIST,
  background: { kind: "blur", destination: { x: 0, y: 0, ...CANVAS }, sourceUv: { x: 0.34, y: 0, width: 0.32, height: 1 }, sigmaPx: 49 },
};

function setup(context?: unknown) {
  const fake = fakeGl();
  const canvas = new FakeCanvas(context === undefined ? fake.gl : context);
  let invalidations = 0;
  const footage = createFootageCanvas(canvas as unknown as HTMLCanvasElement, { onInvalidate: () => (invalidations += 1) });
  const count = (name: string) => fake.calls.filter((call) => call.name === name).length;
  const videoUploads = () => fake.calls.filter((call) => call.name === "texImage2D" && call.args[5] instanceof FakeVideo).length;
  const reset = () => {
    fake.calls.length = 0;
  };
  return { fake, canvas, footage, count, videoUploads, reset, invalidations: () => invalidations };
}

let savedImage: unknown;
beforeEach(() => {
  savedImage = (globalThis as Record<string, unknown>).Image;
  (globalThis as Record<string, unknown>).Image = FakeImage;
  order.length = 0;
});
afterEach(() => {
  (globalThis as Record<string, unknown>).Image = savedImage;
});

describe("gaussian blur helpers", () => {
  test("a kernel spans three sigmas and sums to one", () => {
    for (const sigma of [0.5, 1, 3.3, MAX_BLUR_SIGMA_PX]) {
      const { radius, weights } = gaussianKernel(sigma);
      expect(radius).toBe(Math.ceil(3 * sigma));
      expect(weights).toHaveLength(MAX_BLUR_RADIUS + 1);
      let sum = weights[0]!;
      for (let index = 1; index <= radius; index += 1) sum += 2 * weights[index]!;
      expect(sum).toBeCloseTo(1, 6);
      expect(weights[1]! / weights[0]!).toBeCloseTo(Math.exp(-1 / (2 * sigma * sigma)), 6);
    }
    expect(gaussianKernel(0)).toEqual({ radius: 0, weights: expect.any(Float32Array) });
    expect(gaussianKernel(0).weights[0]).toBe(1);
    expect(gaussianKernel(100).radius).toBe(MAX_BLUR_RADIUS);
  });

  test("a large sigma blurs a proportionally smaller copy; none blurs nothing", () => {
    expect(gaussianBlurPlan(0, { width: 600, height: 1000 })).toBeNull();
    const small = gaussianBlurPlan(4, { width: 600, height: 1000 })!;
    expect([small.width, small.height]).toEqual([600, 1000]);
    expect(small.horizontal.radius).toBe(12);
    // 49 canvas px at a 648 px-wide preview of a 1080 canvas: 29.4 device px, blurred at a quarter size or so.
    const sigma = (49 * 648) / 1080;
    const large = gaussianBlurPlan(sigma, { width: 648, height: 1152 })!;
    const scale = MAX_BLUR_SIGMA_PX / sigma;
    expect(large.width).toBe(Math.round(648 * scale));
    expect(large.height).toBe(Math.round(1152 * scale));
    // In the copy's pixels the sigma is the cap (to rounding), so the kernel stays inside its radius.
    expect(large.horizontal.radius).toBeLessThanOrEqual(MAX_BLUR_RADIUS);
    expect((sigma * large.width) / 648).toBeCloseTo(MAX_BLUR_SIGMA_PX, 1);
  });

  test("the backing store is the CSS box at the device pixel ratio, rounded", () => {
    expect(canvasBackingSize(324, 576, 2)).toEqual({ width: 648, height: 1152 });
    expect(canvasBackingSize(323.6, 575.3, 1.5)).toEqual({ width: 485, height: 863 });
    expect(canvasBackingSize(100, 100, Number.NaN)).toEqual({ width: 100, height: 100 });
    expect(canvasBackingSize(0, 100, 2)).toEqual({ width: 0, height: 200 });
  });
});

describe("footage canvas", () => {
  test("without WebGL2 it is a no-op handle that never throws", () => {
    const missing = setup(null);
    expect(missing.footage.available).toBe(false);
    missing.footage.resize(100, 100, 2);
    expect(missing.footage.draw(TILE_LIST, new FakeVideo() as unknown as HTMLVideoElement)).toBe(false);
    missing.footage.invalidateFrame();
    missing.footage.dispose();
    expect(setup(new Error("blocked")).footage.available).toBe(false);
  });

  test("sizes the backing store and draws nothing before it has a size", () => {
    const view = setup();
    const video = new FakeVideo() as unknown as HTMLVideoElement;
    expect(view.footage.draw(TILE_LIST, video)).toBe(false);
    view.footage.resize(324, 576, 2);
    expect([view.canvas.width, view.canvas.height]).toEqual([648, 1152]);
    expect(view.footage.draw(TILE_LIST, video)).toBe(true);
  });

  test("uploads a frame once and skips a paused redraw that changes nothing", () => {
    const view = setup();
    const video = new FakeVideo();
    view.footage.resize(324, 576, 2);
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement)).toBe(true);
    expect(view.videoUploads()).toBe(1);
    view.reset();
    // Paused and unchanged: no upload, no draw.
    expect(view.footage.draw({ ...TILE_LIST }, video as unknown as HTMLVideoElement)).toBe(false);
    expect(view.fake.calls.filter((call) => call.name === "drawArrays")).toHaveLength(0);
    expect(view.videoUploads()).toBe(0);
    // The deck moved on: one upload, one draw.
    video.currentTime = 1.04;
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement)).toBe(true);
    expect(view.videoUploads()).toBe(1);
    view.reset();
    // A seek that lands on the same time presents a new frame: `invalidateFrame` uploads it again.
    view.footage.invalidateFrame();
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement)).toBe(true);
    expect(view.videoUploads()).toBe(1);
    view.reset();
    // A resize clears the buffer: the same list and frame draw again, without an upload.
    view.footage.resize(400, 711, 2);
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement)).toBe(true);
    expect(view.videoUploads()).toBe(0);
  });

  test("the other deck after a hand-off is uploaded on the same draw", () => {
    const view = setup();
    view.footage.resize(324, 576, 1);
    const outgoing = new FakeVideo();
    const incoming = new FakeVideo();
    view.footage.draw(TILE_LIST, outgoing as unknown as HTMLVideoElement);
    view.reset();
    expect(view.footage.draw(TILE_LIST, incoming as unknown as HTMLVideoElement)).toBe(true);
    const upload = view.fake.calls.find((call) => call.name === "texImage2D");
    expect(upload?.args[5]).toBe(incoming);
  });

  test("a deck without a frame draws the background only, then the tiles once it has one", () => {
    const view = setup();
    view.footage.resize(324, 576, 1);
    const video = new FakeVideo();
    video.readyState = 1;
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement)).toBe(true);
    expect(view.videoUploads()).toBe(0);
    // Only the present pass draws a quad; the colour is a scissored clear.
    expect(view.count("drawArrays")).toBe(1);
    expect(view.count("scissor")).toBe(1);
    view.reset();
    video.readyState = 2;
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement)).toBe(true);
    expect(view.videoUploads()).toBe(1);
    // The tile and the present pass.
    expect(view.count("drawArrays")).toBe(2);
  });

  test("a blurred background runs the separable passes on a smaller copy, then draws the tiles over it", () => {
    const view = setup();
    view.footage.resize(324, 576, 2);
    expect(view.footage.draw(BLUR_LIST, new FakeVideo() as unknown as HTMLVideoElement)).toBe(true);
    // Copy into scratch, horizontal, vertical, the blurred picture into the frame, the tile, the present pass.
    expect(view.count("drawArrays")).toBe(6);
    const weightUploads = view.fake.calls.filter((call) => call.name === "uniform1fv");
    expect(weightUploads).toHaveLength(2);
    const steps = view.fake.calls.filter((call) => call.name === "uniform2f" && (call.args[0] as { uniform: string }).uniform === "u_step");
    const sigma = (49 * 648) / 1080;
    const plan = gaussianBlurPlan(sigma, { width: 648, height: 1152 })!;
    expect(steps.map((call) => call.args.slice(1))).toEqual([
      [1 / plan.width, 0],
      [0, 1 / plan.height],
    ]);
  });

  test("a sigma of zero draws the cover window sharp, with no blur pass", () => {
    const view = setup();
    view.footage.resize(324, 576, 2);
    const list: FootageDrawList = { ...BLUR_LIST, background: { ...(BLUR_LIST.background as Extract<FootageDrawList["background"], { kind: "blur" }>), sigmaPx: 0 } };
    view.footage.draw(list, new FakeVideo() as unknown as HTMLVideoElement);
    expect(view.count("uniform1fv")).toBe(0);
    expect(view.count("drawArrays")).toBe(3);
  });

  test("loads the background image in anonymous CORS mode and redraws when it arrives", () => {
    const view = setup();
    view.footage.resize(324, 576, 1);
    const list: FootageDrawList = {
      canvas: CANVAS,
      background: { kind: "image", destination: { x: 0, y: 0, ...CANVAS }, url: "https://cdn.test/bg.png", fallbackColor: [0, 0, 1, 1] },
      tiles: [],
    };
    expect(view.footage.draw(list, null)).toBe(true);
    expect(order).toEqual(["crossOrigin", "src"]);
    const image = FakeImage.last!;
    expect(image.crossOrigin).toBe("anonymous");
    view.reset();
    expect(view.footage.draw(list, null)).toBe(false);
    image.onload?.();
    expect(view.invalidations()).toBe(1);
    expect(view.footage.draw(list, null)).toBe(true);
    expect(view.fake.calls.some((call) => call.name === "texImage2D" && call.args[5] === image)).toBe(true);
    // The image, the present pass.
    expect(view.count("drawArrays")).toBe(2);
  });

  test("a refused cross-origin frame warns once and never throws", () => {
    const view = setup();
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    view.fake.state.throwOnVideoUpload = true;
    view.footage.resize(100, 100, 1);
    const video = new FakeVideo();
    expect(() => view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement)).not.toThrow();
    video.currentTime = 2;
    view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  test("a lost context draws nothing; a restored one rebuilds and asks for a redraw", () => {
    const view = setup();
    view.footage.resize(100, 100, 1);
    const video = new FakeVideo() as unknown as HTMLVideoElement;
    view.footage.draw(TILE_LIST, video);
    view.canvas.fire("webglcontextlost");
    view.fake.state.lost = true;
    expect(view.footage.draw(TILE_LIST, video)).toBe(false);
    view.fake.state.lost = false;
    view.reset();
    view.canvas.fire("webglcontextrestored");
    // The compose pass's two programs and the effect pass's three.
    expect(view.count("createProgram")).toBe(5);
    expect(view.invalidations()).toBe(1);
    expect(view.footage.draw(TILE_LIST, video)).toBe(true);
    expect(view.videoUploads()).toBe(1);
  });

  test("dispose releases the GL objects and its listeners; later calls do nothing", () => {
    const view = setup();
    view.footage.resize(100, 100, 1);
    view.footage.dispose();
    // Compose: 2 programs, video, image, compose and 2 scratch targets; effect pass: 3 programs and 4 targets.
    expect(view.count("deleteProgram")).toBe(5);
    expect(view.count("deleteTexture")).toBe(9);
    expect(view.count("deleteFramebuffer")).toBe(7);
    expect(view.canvas.listeners.size).toBe(0);
    expect(view.footage.draw(TILE_LIST, new FakeVideo() as unknown as HTMLVideoElement)).toBe(false);
  });

  test("decoded frameKey avoids duplicate uploads when currentTime drifts, and uploads on new serial even at the same time", () => {
    const view = setup();
    view.footage.resize(324, 576, 1);
    const video = new FakeVideo();
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement, 1)).toBe(true);
    expect(view.videoUploads()).toBe(1);
    view.reset();

    // Display tick advances currentTime between 30 fps presented frames: same frameKey -> skip upload & recompose.
    video.currentTime = 1.016;
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement, 1)).toBe(false);
    expect(view.videoUploads()).toBe(0);

    // New rVFC frame arrives even if currentTime did not move -> frameKey changed -> uploads once.
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement, 2)).toBe(true);
    expect(view.videoUploads()).toBe(1);
  });

  test("cleans up partial WebGL allocations when a later shader or program fails during init", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    const fake = fakeGl({ failProgramAt: 2 });
    const canvas = new FakeCanvas(fake.gl);
    const footage = createFootageCanvas(canvas as unknown as HTMLCanvasElement);
    expect(footage.available).toBe(false);
    const createdPrograms = fake.calls.filter((call) => call.name === "createProgram").length;
    const deletedPrograms = fake.calls.filter((call) => call.name === "deleteProgram").length;
    const createdShaders = fake.calls.filter((call) => call.name === "createShader").length;
    const deletedShaders = fake.calls.filter((call) => call.name === "deleteShader").length;
    expect(createdPrograms).toBe(2);
    expect(deletedPrograms).toBe(2);
    expect(createdShaders).toBe(deletedShaders);
    warn.mockRestore();
  });

  test("cleans up the effect pass's allocations when one of its programs fails during init", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined);
    // Programs 1-2 are the compose pass's; 4 is the effect pass's blur.
    const fake = fakeGl({ failProgramAt: 4 });
    const footage = createFootageCanvas(new FakeCanvas(fake.gl) as unknown as HTMLCanvasElement);
    expect(footage.available).toBe(false);
    const count = (name: string) => fake.calls.filter((call) => call.name === name).length;
    expect(count("createProgram")).toBe(4);
    expect(count("deleteProgram")).toBe(4);
    expect(count("createShader")).toBe(count("deleteShader"));
    expect(count("createTexture")).toBe(count("deleteTexture"));
    expect(count("createFramebuffer")).toBe(count("deleteFramebuffer"));
    expect(count("deleteVertexArray")).toBe(1);
    warn.mockRestore();
  });
});

// ─── The effect pass ─────────────────────────────────────────────────────────

const PORTRAIT = { width: 1080, height: 1920 };
const transitionOnly = (type: Parameters<typeof evaluatePictureEffect>[0], p: number) => ({
  animation: null,
  transition: evaluatePictureEffect(type, p),
});
const kinds = (steps: readonly EffectStep[] | null) => steps?.map((step) => step.kind) ?? null;
const stepOf = <K extends EffectStep["kind"]>(steps: readonly EffectStep[] | null, kind: K, index = 0) =>
  steps?.filter((step): step is Extract<EffectStep, { kind: K }> => step.kind === kind)[index];

describe("effect pass uniforms, from the shared model", () => {
  test("no effects, or samples at rest, are the identity blit", () => {
    expect(effectPassSteps(null, PORTRAIT)).toBeNull();
    expect(effectPassSteps({ animation: null, transition: null }, PORTRAIT)).toBeNull();
    for (const type of ["slide-left", "push-in", "stretch", "light", "flash-black", "blur"] as const) {
      expect(effectPassSteps(transitionOnly(type, 0), PORTRAIT)).toBeNull();
      expect(effectPassSteps(transitionOnly(type, 1), PORTRAIT)).toBeNull();
    }
    // Wink's Gaussian control rests at 1, not 0 (OpusClip's template): sigma W / 1440 at its window's edges.
    expect(stepOf(effectPassSteps(transitionOnly("wink", 0), PORTRAIT), "blur")!.sigmaPx).toEqual([0.75, 0.75]);
  });

  test("Slide moves the outgoing picture toward its name, in GL UV (v up), mirrored, then smears along its axis", () => {
    const at = (type: "slide-left" | "slide-right" | "slide-up" | "slide-down", p: number) => effectPassSteps(transitionOnly(type, p), PORTRAIT);
    const left = at("slide-left", 0.25);
    expect(kinds(left)).toEqual(["geometry", "blur", "finish"]);
    const d = evaluatePictureEffect("slide-left", 0.25).offsetX;
    expect(d).toBeLessThan(0);
    // The shader samples `0.5 + (uv - 0.5 - offset) / scale`: a negative u offset reads the picture from the right,
    // so it moves left.
    expect(stepOf(left, "geometry")).toEqual({ kind: "geometry", scale: [1, 1], offset: [d, -0], outside: "mirror", radial: 0 });
    expect(stepOf(left, "blur")!.sigmaPx[0]).toBeCloseTo(0.072 * 1080, 9);
    expect(stepOf(left, "blur")!.sigmaPx[1]).toBe(0);
    expect(stepOf(at("slide-right", 0.25), "geometry")!.offset[0]).toBeCloseTo(-d, 12);
    // OpusClip's Slide up leaves downward: a positive y-down offset, so a negative v offset (read from above, moves down).
    const up = stepOf(at("slide-up", 0.25), "geometry")!;
    expect(up.offset[0]).toBe(0);
    expect(up.offset[1]).toBeLessThan(0);
    expect(stepOf(at("slide-down", 0.25), "geometry")!.offset[1]).toBeGreaterThan(0);
    // Slide up/down smears vertically, in sigma / width like every blur.
    const upBlur = stepOf(at("slide-up", 0.25), "blur")!;
    expect(upBlur.sigmaPx[0]).toBe(0);
    expect(upBlur.sigmaPx[1]).toBeCloseTo(0.1244 * 1080, 9);
    // After the cut the incoming picture arrives from the other side.
    expect(stepOf(at("slide-left", 0.75), "geometry")!.offset[0]).toBeGreaterThan(0);
  });

  test("Push in folds 11 radial taps into a mirrored centred scale", () => {
    const outgoing = effectPassSteps(transitionOnly("push-in", 0.4375), PORTRAIT);
    expect(kinds(outgoing)).toEqual(["geometry", "finish"]);
    const sample = evaluatePictureEffect("push-in", 0.4375);
    expect(stepOf(outgoing, "geometry")).toEqual({ kind: "geometry", scale: [sample.scaleX, sample.scaleY], offset: [0, -0], outside: "mirror", radial: sample.radial });
    const incoming = stepOf(effectPassSteps(transitionOnly("push-in", 0.5), PORTRAIT), "geometry")!;
    expect(incoming.scale).toEqual([0.5, 0.5]);
    expect(incoming.radial).toBeCloseTo(0.1, 12);
    expect(GEOMETRY_FRAGMENT).toContain("for (int k = -5; k <= 5; k++)");
    expect(GEOMETRY_FRAGMENT).toContain("u_scale * (1.0 + u_radial * float(k) / 5.0)");
    expect(GEOMETRY_FRAGMENT).toContain("sum / 11.0");
  });

  test("Stretch blurs horizontally before its geometry, with black outside", () => {
    const steps = effectPassSteps(transitionOnly("stretch", 0.5), PORTRAIT);
    expect(kinds(steps)).toEqual(["blur", "geometry", "finish"]);
    expect(stepOf(steps, "blur")!.sigmaPx).toEqual([0.075 * 1080, 0]);
    expect(stepOf(steps, "geometry")).toMatchObject({ scale: [3.8, 0.86], outside: "black", radial: 0 });
    // Outside the picture the shader returns opaque black: the 7% bars above and below.
    expect(GEOMETRY_FRAGMENT).toContain("vec4(0.0, 0.0, 0.0, 1.0)");
  });

  test("Blur and Wink blur isotropically in pixels, whatever the aspect", () => {
    for (const size of [PORTRAIT, { width: 1920, height: 1080 }, { width: 1080, height: 1080 }]) {
      const blur = stepOf(effectPassSteps(transitionOnly("blur", 0.5), size), "blur")!;
      expect(blur.sigmaPx[0]).toBeCloseTo((40 / 1440) * size.width, 9);
      expect(blur.sigmaPx[1]).toBeCloseTo(blur.sigmaPx[0], 9);
      const wink = effectPassSteps(transitionOnly("wink", 0.5), size);
      expect(kinds(wink)).toEqual(["blur", "finish"]);
      expect(stepOf(wink, "blur")!.sigmaPx).toEqual([(45 / 1440) * size.width, (45 / 1440) * size.width]);
      expect(stepOf(wink, "finish")!.reveal).toBeCloseTo(0.535, 9);
    }
  });

  test("Light passes its intensity and tint; the shader carries OpusClip's field constants", () => {
    const finish = stepOf(effectPassSteps(transitionOnly("light", 0.5), PORTRAIT), "finish")!;
    expect(finish.light?.intensity).toBeCloseTo(0.75, 9);
    expect(finish.light?.tint).toEqual([1, 0.9, 0.8]);
    expect(finish.reveal).toBe(1);
    // Top-right in GL UV is (0.9, 0.9): v runs up, so the brightest disc sits at the picture's top-right corner.
    expect(FINISH_FRAGMENT).toContain("length(uv - vec2(0.9, 0.9))");
    expect(FINISH_FRAGMENT).toContain("smoothstep(0.0, 1.414, length(uv - vec2(0.9, 0.9)))");
    for (const radius of LIGHT_FIELD_CONSTANTS.radii) expect(FINISH_FRAGMENT).toContain(glslFloat(radius));
    expect(FINISH_FRAGMENT).toContain("smoothstep(0.0, 0.15000000000000002");
    expect(FINISH_FRAGMENT).toContain("mix(0.3, 1.0, n)");
    expect(FINISH_FRAGMENT).toContain("mix(rgb, u_tint, 0.7 * lit) + 0.52 * lit * u_tint + lit * vec3(0.1, 0.05, 0.0)");
    expect(FINISH_FRAGMENT).toContain("fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453)");
  });

  test("Wink's reveal masks and Flash's cover are in the finish pass", () => {
    expect(FINISH_FRAGMENT).toContain("float edge = -0.03 + 1.06 * u_reveal;");
    const flash = stepOf(effectPassSteps(transitionOnly("flash-white", 0.5), PORTRAIT), "finish")!;
    expect(flash.covers).toEqual([{ rgb: [1, 1, 1], alpha: 1 }]);
    expect(coverRgb("#000000")).toEqual([0, 0, 0]);
    expect(coverRgb("#FF8000")[1]).toBeCloseTo(128 / 255, 9);
  });

  test("an Animation scales first, clipped; the Transition works on that picture", () => {
    const animation: PictureEffectSample = evaluatePictureEffect("zoom-in", 0.5);
    const steps = effectPassSteps({ animation, transition: evaluatePictureEffect("push-in", 0.25) }, PORTRAIT);
    expect(kinds(steps)).toEqual(["geometry", "geometry", "finish"]);
    expect(stepOf(steps, "geometry", 0)).toEqual({ kind: "geometry", scale: [1.25, 1.25], offset: [0, 0], outside: "clip", radial: 0 });
    expect(stepOf(steps, "geometry", 1)!.outside).toBe("mirror");
  });

  test("blur and geometry sample mirrored with a triangle wave that handles negative and > 1 coordinates", () => {
    const wrap = "float mirrorWrap(float x) { return 1.0 - abs(mod(abs(x), 2.0) - 1.0); }";
    expect(GEOMETRY_FRAGMENT).toContain(wrap);
    expect(AXIS_BLUR_FRAGMENT).toContain(wrap);
    const mirrorWrap = (x: number) => 1 - Math.abs((Math.abs(x) % 2) - 1);
    expect([-0.25, 0.25, 1.25, 2.25, -1.75].map(mirrorWrap)).toEqual([0.25, 0.25, 0.75, 0.25, 0.25]);
  });
});

describe("footage canvas with effects", () => {
  const video = new FakeVideo();
  const uniform = (view: ReturnType<typeof setup>, name: string) =>
    view.fake.calls.filter((call) => /^uniform/.test(call.name) && (call.args[0] as { uniform: string } | undefined)?.uniform === name).map((call) => call.args.slice(1));

  test("at rest it is the single blit; a moving effect runs the passes on the composed texture", () => {
    const view = setup();
    view.footage.resize(324, 576, 2);
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement, 1, { animation: null, transition: evaluatePictureEffect("slide-left", 0) })).toBe(true);
    // The tile and the present blit.
    expect(view.count("drawArrays")).toBe(2);
    view.reset();
    const slide = evaluatePictureEffect("slide-left", 0.25);
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement, 1, { animation: null, transition: slide })).toBe(true);
    // No recompose (same list and frame): geometry, the blur's copy and horizontal pass, the finish.
    expect(view.videoUploads()).toBe(0);
    expect(view.count("drawArrays")).toBe(4);
    // The geometry pass, then the blur's plain copy into its scratch target.
    expect(uniform(view, "u_offset")).toEqual([
      [slide.offsetX, -0],
      [0, 0],
    ]);
    expect(uniform(view, "u_outside")[0]).toEqual([0]);
    // The finish pass draws into the canvas itself.
    const binds = view.fake.calls.filter((call) => call.name === "bindFramebuffer");
    expect(binds.at(-1)?.args[1]).toBeNull();
  });

  test("a display tick between two video frames re-runs only the effect pass; an unchanged effect draws nothing", () => {
    const view = setup();
    view.footage.resize(324, 576, 1);
    const at = (p: number) => ({ animation: null, transition: evaluatePictureEffect("push-in", p) });
    view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement, 7, at(0.2));
    view.reset();
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement, 7, at(0.21))).toBe(true);
    expect(view.videoUploads()).toBe(0);
    // Geometry and finish only: the compose pass (tile quad) did not run.
    expect(view.count("drawArrays")).toBe(2);
    expect(view.count("clear")).toBe(0);
    view.reset();
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement, 7, at(0.21))).toBe(false);
    expect(view.count("drawArrays")).toBe(0);
    // A new video frame recomposes and runs the effect again.
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement, 8, at(0.21))).toBe(true);
    expect(view.videoUploads()).toBe(1);
    expect(view.count("drawArrays")).toBe(3);
    // Back to rest: one blit, no recompose.
    view.reset();
    expect(view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement, 8, null)).toBe(true);
    expect(view.count("drawArrays")).toBe(1);
  });

  test("Light and covers set the finish uniforms", () => {
    const view = setup();
    view.footage.resize(100, 100, 1);
    const light = evaluatePictureEffect("light", 0.5);
    view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement, 1, { animation: null, transition: light });
    expect(uniform(view, "u_lightIntensity").at(-1)![0]).toBeCloseTo(0.75, 9);
    expect(uniform(view, "u_tint").at(-1)).toEqual([1, 0.9, 0.8]);
    expect(uniform(view, "u_coverCount").at(-1)).toEqual([0]);
    view.footage.draw(TILE_LIST, video as unknown as HTMLVideoElement, 1, { animation: null, transition: evaluatePictureEffect("flash-black", 0.5) });
    expect(uniform(view, "u_coverCount").at(-1)).toEqual([1]);
    expect(Array.from(uniform(view, "u_covers").at(-1)![0] as Float32Array).slice(0, 4)).toEqual([0, 0, 0, 1]);
  });
});
