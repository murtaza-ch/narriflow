import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type CompositionSeam, planPictureEffectLayers } from "@narriflow/composition-plan";
import type { StudioAnimations } from "@narriflow/validators";
import { Window } from "happy-dom";

/**
 * The picture-effect painter writes styles straight from the playback clock (decisions.md D11): entering a window
 * writes the pose, covers and bars, leaving it resets them, and no React render follows a tick inside a window. Real
 * React, happy-dom.
 */

const GLOBALS = ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Text", "DocumentFragment", "MutationObserver"] as const;
const saved = new Map<string, unknown>();
let win: Window;

/** How many times the painter asked the DOM for a size. */
const layoutReads = { count: 0 };

function readLayout(value: number): number {
  layoutReads.count += 1;
  return value;
}

/** A ResizeObserver the test drives: `resize` delivers one entry to every live observer. */
class FakeResizeObserver {
  static live = new Set<FakeResizeObserver>();
  constructor(private readonly callback: (entries: unknown[]) => void) {}
  observe() {
    FakeResizeObserver.live.add(this);
  }
  disconnect() {
    FakeResizeObserver.live.delete(this);
  }
  unobserve() {}
  static resize(width: number, height: number) {
    for (const observer of FakeResizeObserver.live) {
      observer.callback([{ borderBoxSize: [{ inlineSize: width, blockSize: height }], contentRect: { width, height } }]);
    }
  }
}

beforeAll(() => {
  win = new Window({ url: "http://localhost" });
  for (const key of GLOBALS) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = key === "window" ? win : key === "document" ? win.document : key === "navigator" ? win.navigator : (win as unknown as Record<string, unknown>)[key];
  }
  // happy-dom lays nothing out: give the stage the preview's size, and Chrome's box-reflect support.
  Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => readLayout(400) });
  Object.defineProperty(win.HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => readLayout(700) });
  saved.set("ResizeObserver", (globalThis as Record<string, unknown>).ResizeObserver);
  (globalThis as Record<string, unknown>).ResizeObserver = FakeResizeObserver;
  saved.set("CSS", (globalThis as Record<string, unknown>).CSS);
  (globalThis as Record<string, unknown>).CSS = { supports: () => true };
});

afterAll(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

const FPS = { numerator: 30, denominator: 1 };

const slideAt10 = { compositionSec: 10.5, transition: { type: "slide-left", durationSec: 1, source: "manual" } } as unknown as CompositionSeam;
const blurAt25 = { compositionSec: 25.5, transition: { type: "blur", durationSec: 1, source: "manual" } } as unknown as CompositionSeam;
const flashAt20 = { compositionSec: 20.5, transition: { type: "wink", durationSec: 1, source: "manual" } } as unknown as CompositionSeam;
const fadeOut = { id: "fade", type: "fade-out", startSec: 28, endSec: 30, auto: false };
const zoom = { id: "zoom", type: "zoom-in", startSec: 4, endSec: 6, auto: false };

const planned = planPictureEffectLayers({
  targetId: "vertical",
  canvas: { width: 1080, height: 1920 },
  seams: [slideAt10, flashAt20, blurAt25],
  animations: { blocks: [zoom, fadeOut] } as unknown as StudioAnimations,
  editedDurationSec: 30,
  sliceForInsertions: (range) => [{ ...range, outputRange: range }],
});

function setup() {
  let time = 0;
  let playing = false;
  const listeners = new Set<() => void>();
  const clock = {
    getSnapshot: () => time,
    isPlaying: () => playing,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const tick = (next: number, nextPlaying = playing) => {
    time = next;
    playing = nextPlaying;
    for (const listener of listeners) listener();
  };
  return { clock, tick, listeners };
}

async function mount(reducedMotion = false) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { PictureEffectCovers, PictureEffectStage, usePictureEffectPainter } = await import("./picture-effect-painter");
  const { compilePictureEffects } = await import("./picture-effects-preview");
  const { clock, tick, listeners } = setup();
  const compiled = compilePictureEffects(planned, FPS, 30);
  const renders = { count: 0, atRest: [] as boolean[] };
  const errors: unknown[] = [];

  function Harness() {
    renders.count += 1;
    const painter = usePictureEffectPainter({ clock, compiled, reducedMotion });
    renders.atRest.push(painter.atRest);
    return React.createElement(
      "div",
      { id: "container" },
      React.createElement(PictureEffectStage, { painter, children: React.createElement("video", { id: "footage" }) }),
      React.createElement(PictureEffectCovers, { painter, footage: true, top: true }),
    );
  }

  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement, { onUncaughtError: (error) => errors.push(error) });
  flushSync(() => root.render(React.createElement(Harness)));
  const container = host.querySelector("#container") as HTMLElement;
  const viewport = container.children[0] as HTMLElement;
  const outer = viewport.children[0] as HTMLElement;
  const inner = outer.children[0] as HTMLElement;
  const blur = viewport.children[1] as HTMLElement;
  const footageSlot = container.children[1] as HTMLElement;
  const topSlot = container.children[2] as HTMLElement;
  // happy-dom's style declaration drops properties it does not know (`-webkit-box-reflect`, `backdrop-filter`), so
  // record what the painter hands to `setProperty` on the boxes and the blur overlay.
  const record = (element: HTMLElement) => {
    const writes: Record<string, string[]> = {};
    const setProperty = element.style.setProperty.bind(element.style);
    element.style.setProperty = ((name: string, value: string | null, priority?: string) => {
      const list = writes[name] ?? [];
      writes[name] = list;
      list.push(String(value));
      return setProperty(name, value, priority);
    }) as typeof element.style.setProperty;
    return writes;
  };
  const writes = { outer: record(outer), inner: record(inner), blur: record(blur) };
  const reflect: string[] = [];
  writes.outer["-webkit-box-reflect"] = reflect;
  return {
    reflect,
    writes,
    blur,
    outer,
    inner,
    viewport,
    footageSlot,
    topSlot,
    renders,
    errors,
    listeners,
    move: (next: number) => flushSync(() => tick(next)),
    play: (next: number, playing = true) => flushSync(() => tick(next, playing)),
    unmount: async () => {
      root.unmount();
      host.remove();
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
  };
}

const prop = (element: HTMLElement, name: string) => element.style.getPropertyValue(name);

describe("picture effect painter", () => {
  test("the footage sits inside viewport > outer > inner, with the covers in two slots", async () => {
    const view = await mount();
    expect(view.inner.querySelector("#footage")).not.toBeNull();
    expect(view.viewport.style.overflow).toBe("hidden");
    expect(view.outer.style.overflow).toBe("hidden");
    expect(view.inner.style.overflow).toBe("hidden");
    expect(view.outer.style.transformOrigin).toBe("50% 40%");
    expect(view.footageSlot.style.zIndex).toBe("26");
    expect(view.topSlot.style.zIndex).toBe("60");
    expect(view.errors).toEqual([]);
    await view.unmount();
  });

  test("at rest nothing is written beyond `transform: none`", async () => {
    const view = await mount();
    expect(prop(view.outer, "transform")).toBe("none");
    expect(prop(view.inner, "transform")).toBe("none");
    expect(view.footageSlot.children[0]!.getAttribute("style")).toContain("display: none");
    await view.unmount();
  });

  test("entering a slide writes the translate and the reflection on the outer box, then resets it", async () => {
    const view = await mount();
    view.move(10.25);
    // Frame 307 (10.2333 s) of 30 fps: p = 0.233, outgoing toward the left.
    expect(prop(view.outer, "transform")).toMatch(/^translate\(-\d+(\.\d+)?px, 0px\)$/);
    expect(view.reflect.at(-1)).toBe("right");
    expect(prop(view.outer, "will-change")).toBe("transform");
    expect(prop(view.inner, "transform")).toBe("none");
    view.move(10.75);
    expect(view.reflect.at(-1)).toBe("left");
    view.move(12);
    expect(prop(view.outer, "transform")).toBe("none");
    expect(view.reflect.at(-1)).toBe("none");
    expect(prop(view.outer, "will-change")).toBe("auto");
    expect(view.errors).toEqual([]);
    await view.unmount();
  });

  test("playing, the slide moves between output frames; paused, it snaps to the frame the export prints", async () => {
    const view = await mount();
    const px = (transform: string) => Number.parseFloat(transform.slice("translate(".length));
    // 10.240 and 10.255 s share output frame 307 (10.2333 s) of 30 fps.
    view.play(10.24);
    const early = px(prop(view.outer, "transform"));
    view.play(10.255);
    const late = px(prop(view.outer, "transform"));
    expect(late).not.toBe(early);
    view.play(10.255, false);
    const snapped = px(prop(view.outer, "transform"));
    view.move(10.24);
    expect(px(prop(view.outer, "transform"))).toBe(snapped);
    expect(snapped).not.toBe(late);
    // The translate is never rounded to a device pixel.
    expect(Number.isInteger(late * 2) && Number.isInteger(early * 2)).toBe(false);
    await view.unmount();
  });

  test("an animation scales the inner box, and a zoom leaves the outer one alone", async () => {
    const view = await mount();
    view.move(5);
    expect(prop(view.inner, "transform")).toMatch(/^scale\(1\.\d+, 1\.\d+\)$/);
    expect(prop(view.outer, "transform")).toBe("none");
    view.move(7);
    expect(prop(view.inner, "transform")).toBe("none");
    await view.unmount();
  });

  test("bars and a top cover are written on their own slots", async () => {
    const view = await mount();
    view.move(20.5);
    const bars = view.footageSlot.children[0] as HTMLElement;
    expect(bars.style.display).toBe("block");
    const [color, top, bottom] = Array.from(bars.children) as HTMLElement[];
    expect(color!.style.display).toBe("none");
    // The bars meet at the middle of the 700 px canvas: two 350 px bars.
    expect(prop(top!, "height")).toBe("350px");
    expect(prop(top!, "transform")).toBe("translateY(0px)");
    expect(prop(bottom!, "transform")).toBe("translateY(350px)");
    expect(view.topSlot.children[0]!.getAttribute("style")).toContain("display: none");

    view.move(30);
    const cover = view.topSlot.children[0] as HTMLElement;
    expect(cover.style.display).toBe("block");
    const fill = cover.children[0] as HTMLElement;
    // Fade out reaches full black on the clip's last frame, even with the playhead at the end (D13).
    expect(prop(fill, "opacity")).toBe("1");
    expect(prop(fill, "background-color")).toBe("#000000");
    expect(bars.style.display).toBe("none");
    await view.unmount();
  });

  test("no React render follows a clock tick inside a window", async () => {
    const view = await mount();
    const initial = view.renders.count;
    view.move(10.1);
    const entered = view.renders.count;
    // Entering the slide flips `atRest` once; the picture is then not at rest for every tick of the window.
    expect(entered - initial).toBeLessThanOrEqual(1);
    for (let step = 0; step < 24; step += 1) view.move(10.1 + step * 0.03);
    expect(view.renders.count).toBe(entered);
    view.move(12);
    expect(view.renders.count - entered).toBe(1);
    expect(view.renders.atRest.at(-1)).toBe(true);
    for (let step = 0; step < 30; step += 1) view.move(12 + step * 0.03);
    expect(view.renders.count - entered).toBe(1);
    expect(view.errors).toEqual([]);
    await view.unmount();
  });

  test("atRest is false while a pose runs, true for a cover-only window", async () => {
    const view = await mount();
    view.move(5);
    expect(view.renders.atRest.at(-1)).toBe(false);
    view.move(20.5);
    expect(view.renders.atRest.at(-1)).toBe(true);
    await view.unmount();
  });

  test("blur is one backdrop-filter overlay over the stage, never a filter on a box", async () => {
    const view = await mount();
    view.move(25.5);
    // The blur transition peaks at 0.031 of the 400 px width, with nothing scaled.
    expect(view.writes.blur["backdrop-filter"]?.at(-1)).toMatch(/^blur\(12\.4\d*px\)$/);
    expect(view.writes.blur["-webkit-backdrop-filter"]?.at(-1)).toBe(view.writes.blur["backdrop-filter"]?.at(-1));
    expect(view.blur.style.display).toBe("block");
    expect(view.writes.outer.filter).toBeUndefined();
    expect(view.writes.inner.filter).toBeUndefined();
    view.move(28);
    expect(view.writes.blur["backdrop-filter"]?.at(-1)).toBe("none");
    expect(view.blur.style.display).toBe("none");
    await view.unmount();
  });

  test("ordinary clock ticks read no layout", async () => {
    const view = await mount();
    const before = layoutReads.count;
    // Ticks before, inside and after every window kind (slide, zoom, bars, blur, fade out).
    for (const time of [0, 3, 5, 5.5, 10.1, 10.4, 10.9, 12, 20.2, 20.5, 25.2, 25.5, 28.5, 29.5, 30]) view.move(time);
    for (let step = 0; step < 90; step += 1) view.move(step * 0.33);
    expect(layoutReads.count).toBe(before);
    await view.unmount();
  });

  test("a resize while paused repaints at the current time with the new size", async () => {
    const view = await mount();
    view.move(10.25);
    const first = prop(view.outer, "transform");
    expect(first).toMatch(/^translate\(-\d+(\.\d+)?px, 0px\)$/);
    const before = layoutReads.count;
    // The preview narrows to half the width (the playhead has not moved): the translate is a fraction of the width.
    FakeResizeObserver.resize(200, 350);
    const half = prop(view.outer, "transform");
    expect(half).not.toBe(first);
    const px = (transform: string) => Number.parseFloat(transform.slice("translate(".length));
    expect(Math.abs(px(half) - px(first) / 2)).toBeLessThanOrEqual(1);
    // A new aspect ratio changes the height only: the bars' geometry follows it.
    view.move(20.5);
    FakeResizeObserver.resize(200, 400);
    const bars = view.footageSlot.children[0]!.children as unknown as HTMLElement[];
    expect(prop(bars[1]!, "height")).toBe("200px");
    expect(prop(bars[2]!, "transform")).toBe("translateY(200px)");
    expect(layoutReads.count).toBe(before);
    await view.unmount();
  });

  test("reduced motion keeps the picture still and still shows covers", async () => {
    const view = await mount(true);
    view.move(10.25);
    expect(prop(view.outer, "transform")).toBe("none");
    view.move(5);
    expect(prop(view.inner, "transform")).toBe("none");
    expect(view.renders.atRest.every(Boolean)).toBe(true);
    view.move(20.5);
    expect((view.footageSlot.children[0] as HTMLElement).style.display).toBe("block");
    await view.unmount();
  });

  test("unmounting unsubscribes from the clock", async () => {
    const view = await mount();
    expect(view.listeners.size).toBeGreaterThan(0);
    await view.unmount();
    expect(view.listeners.size).toBe(0);
  });
});
