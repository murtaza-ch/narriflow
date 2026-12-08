import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type CompositionSeam, planPictureEffectLayers } from "@narriflow/composition-plan";
import type { StudioAnimations } from "@narriflow/validators";
import { Window } from "happy-dom";

/**
 * The picture-effect painter's DOM half (decisions.md D11, D19): the footage canvas draws every effect on the source
 * footage, so the painter only scales the DOM overlay footage's animation box and lays the frame-top covers, writing
 * styles straight from the clock; no React render follows a tick inside a window. Real React, happy-dom.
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

beforeAll(() => {
  win = new Window({ url: "http://localhost" });
  for (const key of GLOBALS) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = key === "window" ? win : key === "document" ? win.document : key === "navigator" ? win.navigator : (win as unknown as Record<string, unknown>)[key];
  }
  // happy-dom lays nothing out: count any layout read.
  Object.defineProperty(win.HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => readLayout(400) });
  Object.defineProperty(win.HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => readLayout(700) });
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
const winkAt20 = { compositionSec: 20.5, transition: { type: "wink", durationSec: 1, source: "manual" } } as unknown as CompositionSeam;
const fadeOut = { id: "fade", type: "fade-out", startSec: 28, endSec: 30, auto: false };
const zoom = { id: "zoom", type: "zoom-in", startSec: 4, endSec: 6, auto: false };

const planned = planPictureEffectLayers({
  targetId: "vertical",
  canvas: { width: 1080, height: 1920 },
  seams: [slideAt10, winkAt20, blurAt25],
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

async function mount(options: { reducedMotion?: boolean; overlay?: boolean } = {}) {
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { PictureEffectCovers, PictureEffectStage, usePictureEffectPainter } = await import("./picture-effect-painter");
  const { compilePictureEffects } = await import("./picture-effects-preview");
  const { clock, tick, listeners } = setup();
  const compiled = compilePictureEffects(planned, FPS, 30);
  const renders = { count: 0, atRest: [] as boolean[] };
  const errors: unknown[] = [];
  const painters: { effectsAt: (timeSec: number, playing: boolean) => unknown }[] = [];

  function Harness() {
    renders.count += 1;
    const painter = usePictureEffectPainter({ clock, compiled, reducedMotion: options.reducedMotion ?? false });
    renders.atRest.push(painter.atRest);
    painters.push(painter);
    return React.createElement(
      "div",
      { id: "container" },
      React.createElement(PictureEffectStage, {
        painter,
        footage: React.createElement("canvas", { id: "footage" }),
        children: options.overlay ? React.createElement("video", { id: "broll" }) : null,
      }),
      React.createElement(PictureEffectCovers, { painter }),
    );
  }

  const host = win.document.createElement("div");
  win.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement, { onUncaughtError: (error) => errors.push(error) });
  flushSync(() => root.render(React.createElement(Harness)));
  const container = host.querySelector("#container") as HTMLElement;
  const viewport = container.children[0] as HTMLElement;
  const animation = viewport.children[1] as HTMLElement;
  const topSlot = container.children[1] as HTMLElement;
  return {
    viewport,
    animation,
    topSlot,
    renders,
    errors,
    listeners,
    effectsAt: (timeSec: number, playing = false) => painters.at(-1)!.effectsAt(timeSec, playing),
    move: (next: number) => flushSync(() => tick(next)),
    unmount: async () => {
      root.unmount();
      host.remove();
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
  };
}

const prop = (element: HTMLElement, name: string) => element.style.getPropertyValue(name);

describe("picture effect painter", () => {
  test("the footage canvas sits unscaled under the animation box, with the frame-top covers in their own slot", async () => {
    const view = await mount({ overlay: true });
    expect(view.viewport.children[0]!.id).toBe("footage");
    expect(view.animation.querySelector("#broll")).not.toBeNull();
    expect(view.viewport.style.overflow).toBe("hidden");
    expect(view.animation.style.overflow).toBe("hidden");
    expect(view.animation.style.transformOrigin).toBe("50% 50%");
    expect(view.topSlot.style.zIndex).toBe("60");
    expect(view.topSlot.children).toHaveLength(2);
    expect(view.errors).toEqual([]);
    await view.unmount();
  });

  test("an Animation scales the animation box, and resets it when it ends", async () => {
    const view = await mount();
    expect(prop(view.animation, "transform")).toBe("none");
    view.move(5);
    expect(prop(view.animation, "transform")).toMatch(/^scale\(1\.\d+, 1\.\d+\)$/);
    view.move(7);
    expect(prop(view.animation, "transform")).toBe("none");
    await view.unmount();
  });

  test("a Transition writes nothing on the DOM: the canvas reads it from effectsAt", async () => {
    const view = await mount();
    view.move(10.25);
    expect(prop(view.animation, "transform")).toBe("none");
    expect(view.effectsAt(9)).toBeNull();
    const slide = view.effectsAt(10.25) as { transition: { offsetX: number; outside: string }; animation: null };
    expect(slide.transition.offsetX).toBeLessThan(0);
    expect(slide.transition.outside).toBe("mirror");
    expect(slide.animation).toBeNull();
    // Playing reads progress between output frames; paused snaps to the frame.
    const between = view.effectsAt(10.255, true) as typeof slide;
    const snapped = view.effectsAt(10.255, false) as typeof slide;
    expect(between.transition.offsetX).not.toBe(snapped.transition.offsetX);
    expect(snapped.transition.offsetX).toBe((view.effectsAt(10.24, false) as typeof slide).transition.offsetX);
    await view.unmount();
  });

  test("a frame-top cover is written on its slot", async () => {
    const view = await mount();
    const cover = view.topSlot.children[0] as HTMLElement;
    expect(cover.getAttribute("style")).toContain("display: none");
    view.move(30);
    expect(cover.style.display).toBe("block");
    // Fade out reaches full black on the clip's last frame, even with the playhead at the end (D13).
    expect(prop(cover, "opacity")).toBe("1");
    expect(prop(cover, "background-color")).toBe("#000000");
    view.move(20);
    expect(cover.style.display).toBe("none");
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

  test("atRest is false while motion or blur runs, true for a fade", async () => {
    const view = await mount();
    view.move(5);
    expect(view.renders.atRest.at(-1)).toBe(false);
    view.move(20.5);
    expect(view.renders.atRest.at(-1)).toBe(false);
    view.move(29.5);
    expect(view.renders.atRest.at(-1)).toBe(true);
    await view.unmount();
  });

  test("ordinary clock ticks read no layout", async () => {
    const view = await mount();
    const before = layoutReads.count;
    for (const time of [0, 3, 5, 5.5, 10.1, 10.4, 10.9, 12, 20.2, 20.5, 25.2, 25.5, 28.5, 29.5, 30]) view.move(time);
    for (let step = 0; step < 90; step += 1) view.move(step * 0.33);
    expect(layoutReads.count).toBe(before);
    await view.unmount();
  });

  test("reduced motion keeps the picture still and still shows covers and Wink's reveal", async () => {
    const view = await mount({ reducedMotion: true });
    view.move(5);
    expect(prop(view.animation, "transform")).toBe("none");
    expect(view.effectsAt(10.25)).toBeNull();
    expect(view.renders.atRest.every(Boolean)).toBe(true);
    const wink = view.effectsAt(20.5) as { transition: { reveal: number; blur: number } };
    expect(wink.transition.reveal).toBeCloseTo(0.535, 9);
    expect(wink.transition.blur).toBe(0);
    view.move(30);
    expect((view.topSlot.children[0] as HTMLElement).style.display).toBe("block");
    await view.unmount();
  });

  test("a Transition over DOM overlay footage warns once (the planner forbids it)", async () => {
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (message: string) => warnings.push(message);
    try {
      const view = await mount({ overlay: true });
      view.move(10.25);
      view.move(10.5);
      expect(warnings.filter((line) => line.includes("picture_effect_transition_over_overlay_footage"))).toHaveLength(1);
      await view.unmount();
    } finally {
      console.warn = warn;
    }
  });

  test("unmounting unsubscribes from the clock", async () => {
    const view = await mount();
    expect(view.listeners.size).toBeGreaterThan(0);
    await view.unmount();
    expect(view.listeners.size).toBe(0);
  });
});
