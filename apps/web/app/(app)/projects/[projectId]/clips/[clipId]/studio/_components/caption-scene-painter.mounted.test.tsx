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

