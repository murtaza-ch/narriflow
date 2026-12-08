import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { evaluatePictureEffect } from "@narriflow/composition-plan";
import { ANIMATION_TYPES, TRANSITION_TYPES } from "@narriflow/validators";
import { Window } from "happy-dom";

/**
 * Hover tiles with real React in happy-dom (parity-plan §1.3, P6): every tile draws through the page's one shared WebGL2
 * context, the rest frame is p = 0.30, hovering plays on every display tick, and leaving draws the rest frame again.
 * The GL and 2D contexts are recording fakes; no GPU is needed.
 */

const GLOBALS = ["window", "document", "navigator", "HTMLElement", "HTMLCanvasElement", "Element", "Node", "Text", "DocumentFragment", "MutationObserver", "CSSStyleSheet", "getComputedStyle"] as const;
const saved = new Map<string, unknown>();
let win: Window;

/** A WebGL2 context that records every call: constants read as their names, objects are fresh tokens. */
function fakeGl(onLose: () => void, options: { failProgram?: boolean } = {}) {
  const calls: { name: string; args: unknown[] }[] = [];
  let lost = false;
  const handlers: Record<string, (...args: unknown[]) => unknown> = {
    getShaderParameter: () => true,
    getProgramParameter: () => !options.failProgram,
    isContextLost: () => lost,
    getUniformLocation: (_program, name) => ({ uniform: name }),
    getExtension: (name) =>
      name === "WEBGL_lose_context"
        ? {
            loseContext: () => {
              if (lost) return;
              lost = true;
              onLose();
            },
          }
        : null,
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
  return { gl, calls };
}

const contexts = { webgl2: 0, live: 0, maxLive: 0, failProgram: false, gl: [] as ReturnType<typeof fakeGl>[], webglAvailable: true };
/** Every tile canvas's `drawImage` calls, by canvas. */
const blits = new Map<unknown, unknown[][]>();
const frames: ((now: number) => void)[] = [];

beforeAll(() => {
  win = new Window({ url: "http://localhost" });
  for (const key of GLOBALS) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    const value = (win as unknown as Record<string, unknown>)[key];
    (globalThis as Record<string, unknown>)[key] = key === "window" ? win : key === "document" ? win.document : key === "navigator" ? win.navigator : typeof value === "function" && key === "getComputedStyle" ? value.bind(win) : value;
  }
  const extra: Record<string, unknown> = {
    ResizeObserver: class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
    requestAnimationFrame: (callback: (now: number) => void) => frames.push(callback),
    cancelAnimationFrame: (id: number) => {
      frames[id - 1] = () => undefined;
    },
    IS_REACT_ACT_ENVIRONMENT: false,
  };
  for (const [key, value] of Object.entries(extra)) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = value;
  }
  Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 100 });
  Object.defineProperty(win.HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 100 });
  win.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof win.matchMedia;
  win.HTMLCanvasElement.prototype.getContext = function getContext(this: unknown, kind: string) {
    if (kind === "webgl2") {
      if (!contexts.webglAvailable) return null;
      contexts.webgl2 += 1;
      contexts.live += 1;
      contexts.maxLive = Math.max(contexts.maxLive, contexts.live);
      const fake = fakeGl(
        () => {
          contexts.live -= 1;
        },
        { failProgram: contexts.failProgram },
      );
      contexts.gl.push(fake);
      return fake.gl;
    }
    if (kind === "2d") {
      const list = blits.get(this) ?? [];
      blits.set(this, list);
      return { clearRect() {}, drawImage: (...args: unknown[]) => list.push(args) };
    }
    return null;
  } as never;
});

afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

afterEach(async () => {
  const { resetTileRendererForTests } = await import("../transition-tile-renderer");
  resetTileRendererForTests();
  contexts.webgl2 = 0;
  contexts.live = 0;
  contexts.maxLive = 0;
  contexts.failProgram = false;
  contexts.gl.length = 0;
  contexts.webglAvailable = true;
  blits.clear();
  frames.length = 0;
});

const ALL = [...TRANSITION_TYPES, ...ANIMATION_TYPES];

async function mountGrid(options: { strict?: boolean } = {}) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { TransitionTile } = await import("./transition-tile");
  const host = win.document.createElement("div");
  win.document.body.append(host);
  const errors: unknown[] = [];
  const root = createRoot(host as unknown as HTMLElement, { onUncaughtError: (error) => errors.push(error) });
  const grid = ALL.map((type) => React.createElement(TransitionTile, { key: type, choice: type, lockTier: null, onPick: () => undefined }));
  const content = React.createElement(ChakraProvider, { value: system }, ...grid);
  flushSync(() => root.render(options.strict ? React.createElement(React.StrictMode, null, content) : content));
  const tile = (type: string) =>
    host.querySelector(`[data-transition-tile="${type}"], [data-animation-tile="${type}"]`) as unknown as HTMLElement;
  const canvasOf = (type: string) => tile(type).querySelector("canvas");
  return {
    host,
    errors,
    tile,
    canvasOf,
    fire: (element: Element, type: string) => flushSync(() => element.dispatchEvent(new win.Event(type, { bubbles: true }))),
    unmount: async () => {
      root.unmount();
      host.remove();
      await new Promise((resolve) => setTimeout(resolve, 10));
    },
  };
}

/** The `u_offset` values of every geometry draw on the shared context so far. */
const offsets = () =>
  contexts.gl[0]!.calls.filter((call) => call.name === "uniform2f" && (call.args[0] as { uniform: string }).uniform === "u_offset").map((call) => call.args.slice(1) as number[]);

describe("hover tiles on one shared WebGL2 context", () => {
  test("19 tiles create one WebGL2 context, and each draws its rest frame once", async () => {
    expect(ALL).toHaveLength(19);
    const view = await mountGrid();
    expect(contexts.webgl2).toBe(1);
    for (const type of ALL) expect(blits.get(view.canvasOf(type))?.length).toBe(1);
    // The stills are uploaded once.
    const uploads = contexts.gl[0]!.calls.filter((call) => call.name === "texImage2D" && call.args[8] instanceof Uint8Array);
    expect(uploads).toHaveLength(2);
    // Slide left at rest is p = 0.30: its geometry offset is the model's, in GL UV.
    expect(offsets()).toContainEqual([evaluatePictureEffect("slide-left", 0.3).offsetX, -0]);
    expect(view.errors).toEqual([]);
    await view.unmount();
    // The last tile frees the shared programs (3 of the effect pass) and loses its WebGL context.
    const deleted = contexts.gl[0]!.calls.filter((call) => call.name === "deleteProgram");
    expect(deleted).toHaveLength(3);
    expect(contexts.live).toBe(0);
  });

  test("StrictMode double mount never accumulates live WebGL contexts and releases on unmount", async () => {
    const view = await mountGrid({ strict: true });
    expect(contexts.maxLive).toBe(1);
    expect(contexts.live).toBe(1);
    expect(view.errors).toEqual([]);
    await view.unmount();
    expect(contexts.live).toBe(0);
  });

  test("failed WebGL initialization releases the context immediately", async () => {
    contexts.failProgram = true;
    const view = await mountGrid();
    expect(contexts.live).toBe(0);
    expect(view.errors).toEqual([]);
    await view.unmount();
  });

  test("hovering plays on every display tick at display cadence, and leaving draws the rest frame", async () => {
    const view = await mountGrid();
    const canvas = view.canvasOf("slide-left");
    const tile = view.tile("slide-left");
    view.fire(tile, "pointerover");
    expect(frames.length).toBe(1);
    const begin = performance.now();
    const before = offsets().length;
    // Three display ticks 8 ms apart, all inside one 30 fps frame: each draws a different pose.
    for (const ms of [401, 409, 417]) frames.at(-1)!(begin + ms);
    // Each frame also draws the still's cover-fit and the blur's copy, both at offset 0: keep the slide's own pass.
    const played = offsets()
      .slice(before)
      .map(([x]) => x!)
      .filter((x) => x !== 0);
    expect(played).toHaveLength(3);
    expect(new Set(played).size).toBe(3);
    expect(played[0]).toBeCloseTo(evaluatePictureEffect("slide-left", 0.401).offsetX, 2);
    expect(blits.get(canvas)?.length).toBe(4);
    view.fire(tile, "pointerout");
    expect(offsets().filter(([x]) => x !== 0).at(-1)).toEqual([evaluatePictureEffect("slide-left", 0.3).offsetX, -0]);
    // Still one context for the whole page.
    expect(contexts.webgl2).toBe(1);
    await view.unmount();
  });

  test("keyboard focus plays too", async () => {
    const view = await mountGrid();
    view.fire(view.tile("push-in"), "focusin");
    expect(frames.length).toBe(1);
    view.fire(view.tile("push-in"), "focusout");
    await view.unmount();
  });

  test("without WebGL2 tiles mount, never throw, and draw nothing", async () => {
    contexts.webglAvailable = false;
    const view = await mountGrid();
    expect(view.errors).toEqual([]);
    expect([...blits.values()].every((list) => list.length === 0)).toBe(true);
    view.fire(view.tile("slide-left"), "pointerover");
    expect(frames.length).toBe(0);
    await view.unmount();
  });
});
