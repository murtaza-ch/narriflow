import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { Window } from "happy-dom";

/**
 * The mounted painter (real React, happy-dom): which pieces are visible must follow the playhead exactly, also
 * across the 2 s mounting-window steps and seeks backwards, where surviving stacks keep their DOM (motion graphics
 * ticket 11 review: a piece ending at 2 s stayed visible until 4 s).
 */

const GLOBALS = ["window", "document", "navigator", "HTMLElement", "SVGElement", "Element", "Node", "Text", "DocumentFragment", "MutationObserver"] as const;
const saved = new Map<string, unknown>();
let win: Window;

beforeAll(() => {
  win = new Window({ url: "http://localhost" });
  for (const key of GLOBALS) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = key === "window" ? win : key === "document" ? win.document : key === "navigator" ? win.navigator : (win as unknown as Record<string, unknown>)[key];
  }
  saved.set("IS_REACT_ACT_ENVIRONMENT", (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT);
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(win.document, "fonts", { value: { addEventListener() {}, removeEventListener() {} } });
});

afterAll(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

const square = (id: string, fromMs: number, toMs: number, extra: Partial<Extract<Piece, { kind: "shape" }>> = {}): Piece => ({
  id, kind: "shape", z: 0, fromMs, toMs, track: {}, path: [["M", 0, 0], ["L", 100, 0], ["L", 100, 100], ["Z"]], fill: { colour: "#FFFFFF" }, ...extra,
});
const measure: Measure = () => ({ advance: 0, inkTop: 0, inkBottom: 0, ascent: 0, descent: 0 });

describe("the mounted painter shows exactly the pieces live at the playhead", () => {
  test("across window steps, at piece edges, and seeking backwards and forwards", async () => {
    const { createElement } = await import("react");
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { CaptionSceneLayers } = await import("./caption-scene-painter");
    const pieces: Piece[] = [
      square("ends-at-2s", 0, 2000),
      square("spans-two-windows", 1500, 4500, { shadows: [{ dx: 4, dy: 4, blur: 2, colour: "#000000", alpha: 0.5 }] }),
      square("starts-at-3s", 3000, 6000, { z: 1 }),
      square("ends-at-4s", 1000, 4000),
      // A clipped piece keeps its canvas-sized wrapper; the others are their own posed container.
      square("clipped-to-2.5s", 500, 2500, { clip: { x1: [[0, 0]], y1: [[0, 0]], x2: [[0, 50]], y2: [[0, 100]] } }),
    ];
    let time = 0;
    const listeners = new Set<() => void>();
    const timeSource = { getSnapshot: () => time, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); } };
    const host = win.document.createElement("div");
    win.document.body.append(host);
    const root = createRoot(host as unknown as HTMLElement);
    await act(async () => {
      root.render(createElement(CaptionSceneLayers, { built: { scene: { pieces }, measure, language: null }, canvas: { width: 1080, height: 1920 }, scale: 0.5, timeSource }));
    });
    const visibleNow = () =>
      pieces.flatMap((piece, index) => {
        const wrappers = [...host.querySelectorAll(`[data-scene-piece="${index}"]`)] as unknown as HTMLElement[];
        return wrappers.length > 0 && wrappers.every((wrapper) => wrapper.style.visibility === "visible") ? [piece.id] : [];
      });
    const failures: string[] = [];
    for (const seconds of [0.5, 1.99, 2, 2.1, 2.49, 2.5, 3.99, 4, 4.2, 4.499, 4.5, 3.5, 1.2, 0.2, 5.9, 2.05, 6.5, 1.999, 2.0, 0.6]) {
      await act(async () => {
        time = seconds;
        for (const listener of [...listeners]) listener();
      });
      const ms = seconds * 1000;
      const expected = pieces.filter((piece) => ms >= piece.fromMs && ms < piece.toMs).map((piece) => piece.id);
      const actual = visibleNow();
      if (actual.join(",") !== expected.join(",")) failures.push(`${seconds}s: visible [${actual.join(", ")}], live [${expected.join(", ")}]`);
    }
    await act(async () => root.unmount());
    expect(failures).toEqual([]);
  });
});

describe("an image layer when its URL arrives at a held playhead", () => {
  test("the empty layer becomes the picture, visible at the piece's opacity, with no reload of the clock", async () => {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { CaptionSceneLayers } = await import("./caption-scene-painter");
    const image: Piece = { id: "img", kind: "image", z: 0, fromMs: 0, toMs: 3000, track: { x: [[0, 300]], y: [[0, 400]], o: [[0, 0.5]] }, slot: "avatar", source: { id: "asset", fingerprint: "f1" }, width: 80, height: 80, mask: "circle" };
    const time = 1;
    const listeners = new Set<() => void>();
    const timeSource = { getSnapshot: () => time, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); } };
    const host = win.document.createElement("div");
    win.document.body.append(host);
    const root = createRoot(host as unknown as HTMLElement);
    const props = { built: { scene: { pieces: [image] }, measure, language: null }, canvas: { width: 1080, height: 1920 }, scale: 0.5, timeSource };
    await act(async () => root.render(createElement(CaptionSceneLayers, { ...props, imageUrls: new Map() })));
    const stack = () => host.querySelector('[data-scene-piece="0"]') as unknown as HTMLElement;
    expect(stack().style.visibility).toBe("visible");
    expect(stack().querySelector("img")).toBeNull();
    await act(async () => root.render(createElement(CaptionSceneLayers, { ...props, imageUrls: new Map([["asset:f1", "blob:picture"]]) })));
    const picture = stack().querySelector("img") as unknown as HTMLElement;
    expect(picture?.getAttribute("src")).toBe("blob:picture");
    // The layer element takes the piece's opacity once; the pose sits on its container.
    expect([stack().style.visibility, picture.style.opacity, picture.style.filter]).toEqual(["visible", "0.5", "none"]);
    expect(stack().style.transform).toContain("translate(150px, 200px)");
    await act(async () => root.unmount());
  });
});

describe("a rebuilt piece that switches between compact and wrapped stacks keeps its pose", () => {
  /** The stack's total translation (root, then its inner container when wrapped), display px, and whether it is wrapped. */
  const poseOf = (host: { querySelector(selector: string): unknown }) => {
    const root = host.querySelector('[data-scene-piece="0"]') as HTMLElement;
    const translate = (element: HTMLElement | null) => {
      const match = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(element?.style.transform ?? "");
      return match ? [Number(match[1]), Number(match[2])] : [0, 0];
    };
    const compact = root.dataset.sceneContainer !== undefined;
    const inner = compact ? null : (root.firstElementChild as HTMLElement);
    const [rx, ry] = translate(root);
    const [ix, iy] = translate(inner);
    return { compact, rootTransform: root.style.transform, x: rx! + ix!, y: ry! + iy!, visible: root.style.visibility };
  };

  async function run(first: Piece, second: Piece, at: (ms: number) => { x: number; y: number }) {
    const { createElement, act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { CaptionSceneLayers } = await import("./caption-scene-painter");
    let time = 1;
    const listeners = new Set<() => void>();
    const timeSource = { getSnapshot: () => time, subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); } };
    const host = win.document.createElement("div");
    win.document.body.append(host);
    const root = createRoot(host as unknown as HTMLElement);
    const render = (piece: Piece) => createElement(CaptionSceneLayers, { built: { scene: { pieces: [piece] }, measure, language: null }, canvas: { width: 1080, height: 1920 }, scale: 0.5, timeSource });
    const states: { label: string; compact: boolean; rootTransform: string; x: number; y: number; visible: string; want: { x: number; y: number } }[] = [];
    const record = (label: string) => states.push({ label, ...poseOf(host), want: at(time * 1000) });
    await act(async () => root.render(render(first)));
    record("first");
    await act(async () => root.render(render(second)));
    record("switched at a held playhead");
    await act(async () => {
      time = 1.1;
      for (const listener of [...listeners]) listener();
    });
    record("after a tick");
    await act(async () => root.unmount());
    return states;
  }

  const moving = (extra: Partial<Extract<Piece, { kind: "shape" }>> = {}): Piece =>
    square("same", 0, 6000, { track: { x: [[0, 300], [6000, 600]], y: [[0, 400]] }, ...extra });
  // Display px at scale 0.5 of the moving piece's pivot.
  const movingAt = (ms: number) => ({ x: (300 + (300 * ms) / 6000) * 0.5, y: 200 });
  const clip = { x1: [[0, 0]], y1: [[0, 0]], x2: [[0, 500]], y2: [[0, 600]] } as const;
  const check = (states: Awaited<ReturnType<typeof run>>, wrapped: [boolean, boolean]) => {
    const problems = states.flatMap((state, at) => {
      const out: string[] = [];
      if (Math.abs(state.x - state.want.x) > 0.01 || Math.abs(state.y - state.want.y) > 0.01) out.push(`${state.label}: at (${state.x}, ${state.y}), want (${state.want.x}, ${state.want.y})`);
      const shouldWrap = at === 0 ? wrapped[0] : wrapped[1];
      if (state.compact === shouldWrap) out.push(`${state.label}: ${state.compact ? "compact" : "wrapped"} stack`);
      if (!state.compact && state.rootTransform !== "") out.push(`${state.label}: the wrapper carries a pose (${state.rootTransform})`);
      if (state.visible !== "visible") out.push(`${state.label}: not visible`);
      return out;
    });
    expect(problems).toEqual([]);
  };

  test("a clip added: compact to wrapped", async () => {
    check(await run(moving(), moving({ clip }), movingAt), [false, true]);
  });

  test("a clip removed: wrapped to compact", async () => {
    check(await run(moving({ clip }), moving(), movingAt), [true, false]);
  });

  test("a blur that comes to need screen space (unequal scales) and back", async () => {
    // One layer (a fill with a track blur), so only the wrapper mode changes, not the stack's layers.
    const uniform = moving({ track: { x: [[0, 300], [6000, 600]], y: [[0, 400]], sx: [[0, 2]], sy: [[0, 2]], blur: [[0, 3]] } });
    const unequal = moving({ track: { x: [[0, 300], [6000, 600]], y: [[0, 400]], sx: [[0, 3]], sy: [[0, 1]], blur: [[0, 3]] } });
    check(await run(uniform, unequal, movingAt), [false, true]);
    check(await run(unequal, uniform, movingAt), [true, false]);
  });
});

