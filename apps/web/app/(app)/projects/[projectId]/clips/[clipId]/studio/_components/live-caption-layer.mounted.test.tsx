import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { CompositionCaptionVisualLayer } from "@narriflow/composition-plan";
import { Window } from "happy-dom";

/**
 * Sol's live re-check (ticket 34, round 7): holding an arrow key on Caption Size threw React #185. Every step hands the
 * Captions panel new caption layers, and the panel's live cue was copied into state from a passive effect. The hook now
 * reads the clock during render. Real React, happy-dom.
 */

const GLOBALS = ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Text", "DocumentFragment", "MutationObserver"] as const;
const saved = new Map<string, unknown>();
let win: Window;

beforeAll(() => {
  win = new Window({ url: "http://localhost" });
  for (const key of GLOBALS) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = key === "window" ? win : key === "document" ? win.document : key === "navigator" ? win.navigator : (win as unknown as Record<string, unknown>)[key];
  }
});

afterAll(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

/** A classic cue of two words over 0–2 s, at one caption size. */
function layer(fontSize: number): CompositionCaptionVisualLayer {
  return {
    id: "cue-0",
    activeRange: { startSec: 0, endSec: 2 },
    words: [
      { text: "hello", startSec: 0, endSec: 1 },
      { text: "there", startSec: 1, endSec: 2 },
    ],
    preset: { fontSize },
  } as unknown as CompositionCaptionVisualLayer;
}

describe("useLiveCaptionLayer", () => {
  test("new layers on every synchronous slider step commit cleanly, and the cue follows them and the clock", async () => {
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { flushSync } = await import("react-dom");
    const { useLiveCaptionLayer } = await import("./live-caption-layer");
    let time = 0.5;
    const listeners = new Set<() => void>();
    const clock = {
      getSnapshot: () => time,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const tick = (next: number) => {
      time = next;
      for (const listener of listeners) listener();
    };
    const errors: unknown[] = [];
    const seen: { fontSize: number | undefined; activeIndex: number }[] = [];
    let step: () => void = () => {};

    function Panel() {
      const [size, setSize] = React.useState(16);
      step = () => setSize((previous) => previous + 1);
      const layers = React.useMemo(() => [layer(size)], [size]);
      const live = useLiveCaptionLayer(clock, layers);
      React.useLayoutEffect(() => {
        seen.push({ fontSize: (live.layer?.preset as { fontSize?: number } | undefined)?.fontSize, activeIndex: live.activeIndex });
      }, [live]);
      return null;
    }

    const host = win.document.createElement("div");
    win.document.body.append(host);
    const root = createRoot(host as unknown as HTMLElement, { onUncaughtError: (error) => errors.push(error) });
    flushSync(() => root.render(React.createElement(Panel)));
    for (let index = 0; index < 60 && errors.length === 0; index += 1) {
      try {
        flushSync(step);
      } catch (error) {
        errors.push(error);
      }
    }
    expect(errors).toEqual([]);
    expect(seen.at(-1)).toEqual({ fontSize: 76, activeIndex: 0 });
    const renders = seen.length;

    // Inside the same word nothing changes; the next word and leaving the cue do.
    flushSync(() => tick(0.8));
    expect(seen.length).toBe(renders);
    flushSync(() => tick(1.5));
    expect(seen.at(-1)).toEqual({ fontSize: 76, activeIndex: 1 });
    flushSync(() => tick(3));
    expect(seen.at(-1)).toEqual({ fontSize: undefined, activeIndex: -1 });

    root.unmount();
    host.remove();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
});
