import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  MAX_BLUR_RADIUS,
  MAX_BLUR_SIGMA_PX,
  canvasBackingSize,
  createFootageCanvas,
  gaussianBlurPlan,
  gaussianKernel,
} from "./footage-canvas";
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
    expect(view.count("createProgram")).toBe(2);
    expect(view.invalidations()).toBe(1);
    expect(view.footage.draw(TILE_LIST, video)).toBe(true);
    expect(view.videoUploads()).toBe(1);
  });

  test("dispose releases the GL objects and its listeners; later calls do nothing", () => {
    const view = setup();
    view.footage.resize(100, 100, 1);
    view.footage.dispose();
    expect(view.count("deleteProgram")).toBe(2);
    expect(view.count("deleteTexture")).toBe(5);
    expect(view.count("deleteFramebuffer")).toBe(3);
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
});
