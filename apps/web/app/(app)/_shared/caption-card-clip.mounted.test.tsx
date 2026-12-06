import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";

/**
 * Opening the New look gallery made 116 poster requests at once, for tiles nobody had scrolled to. A card now loads its
 * poster (and probes it) only once it is near the gallery's visible area. Real React, happy-dom; the intersection
 * observer is driven by hand.
 */

const win = new Window({ url: "http://localhost:3000/brand-kit" });

interface Observed {
  callback: (entries: Array<{ isIntersecting: boolean }>) => void;
  options: { root?: Element | null; rootMargin?: string } | undefined;
  targets: Element[];
  disconnected: boolean;
}
const observers: Observed[] = [];
class FakeIntersectionObserver {
  private readonly record: Observed;
  constructor(callback: Observed["callback"], options?: Observed["options"]) {
    this.record = { callback, options, targets: [], disconnected: false };
    observers.push(this.record);
  }
  observe(target: Element) {
    this.record.targets.push(target);
  }
  disconnect() {
    this.record.disconnected = true;
  }
}
/** Poster probes: a new Image whose `src` is set. */
const probes: string[] = [];
class FakeImage {
  onerror: (() => void) | null = null;
  set src(value: string) {
    probes.push(value);
  }
}

const GLOBALS = {
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
  Element: win.Element,
  Node: win.Node,
  Event: win.Event,
  Image: FakeImage,
  IntersectionObserver: FakeIntersectionObserver,
  matchMedia: win.matchMedia.bind(win),
  IS_REACT_ACT_ENVIRONMENT: true,
} as Record<string, unknown>;
const saved = new Map<string, unknown>();

beforeAll(() => {
  for (const [key, value] of Object.entries(GLOBALS)) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = value;
  }
});
afterEach(() => {
  observers.length = 0;
  probes.length = 0;
  win.document.body.replaceChildren();
});
afterAll(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

async function mount(withScrollRoot: boolean) {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { CaptionCardClip } = await import("./caption-card-clip");
  const { CardScrollRoot } = await import("./card-scroll-root");
  const { CAPTION_CARD_CLIPS } = await import("./caption-card-clips");
  const presetId = Object.keys(CAPTION_CARD_CLIPS)[0]!;
  const scroller = win.document.createElement("div") as unknown as HTMLElement;
  win.document.body.append(scroller as never);
  const root = createRoot(scroller);
  const card = <CaptionCardClip presetId={presetId} onUnavailable={() => {}} />;
  await act(async () => root.render(withScrollRoot ? <CardScrollRoot.Provider value={scroller}>{card}</CardScrollRoot.Provider> : card));
  const video = scroller.querySelector("video")!;
  return {
    act,
    video,
    scroller,
    unmount: () => act(async () => root.unmount()),
    nearObserver: () => observers.find((observer) => observer.options?.rootMargin && !observer.disconnected && observer.targets.includes(video)),
  };
}

test("a card off screen fetches no poster until it comes near", async () => {
  const { act, video, nearObserver, unmount } = await mount(false);
  expect(video.getAttribute("poster")).toBeNull();
  expect(probes).toEqual([]);
  const near = nearObserver();
  expect(near?.options?.rootMargin).toBe("400px 0px");
  await act(async () => near!.callback([{ isIntersecting: false }]));
  expect(probes).toEqual([]);
  await act(async () => near!.callback([{ isIntersecting: true }]));
  expect(video.getAttribute("poster")).toMatch(/^\/caption-cards\/.+\.webp/);
  expect(probes).toHaveLength(1);
  // Once near, the card stops watching for it.
  expect(nearObserver()).toBeUndefined();
  await unmount();
});

test("inside a scrolling gallery, near is measured against the gallery, not the page", async () => {
  const { scroller, nearObserver, unmount } = await mount(true);
  expect(nearObserver()?.options?.root).toBe(scroller);
  await unmount();
});
