import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  MEDIA_OVERLAY_PARITY_FIXTURE as fixture,
  planClipComposition,
  type ClipCompositionPlan,
  type CompositionMediaOverlayVisualLayer,
} from "@narriflow/composition-plan";
import { editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";
import type { AnimatedImageHost } from "@/lib/animated-image/animated-image-player";
import type { MediaOverlayFile, StudioMediaOverlaysProps } from "./media-overlay-layer";

/**
 * Ticket 19, mounted: the Media Overlay painter over real React and happy-dom, with the animated
 * image player's worker host faked (it records the media time it is asked for). Run through
 * `media-overlay-layer.test.ts` in its own process, so these globals reach no other suite.
 */

const browser = new Window({ url: "http://localhost:3000/studio" });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator,
  HTMLElement: browser.HTMLElement, HTMLMediaElement: browser.HTMLMediaElement, HTMLCanvasElement: browser.HTMLCanvasElement,
  Element: browser.Element, Node: browser.Node, Event: browser.Event, MouseEvent: browser.MouseEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver, CSS: browser.CSS,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: number) => browser.clearTimeout(handle),
  IS_REACT_ACT_ENVIRONMENT: true,
});
afterAll(() => browser.happyDOM.abort());

const { createRoot } = await import("react-dom/client");
const { ChakraProvider } = await import("@chakra-ui/react");
const { system } = await import("@narriflow/ui/theme");
const { AnimatedImageHostContext, ANIMATED_IMAGE_FAILED_NOTE } = await import("@/lib/animated-image/animated-image-canvas");
const { StudioMediaOverlays, MEDIA_OVERLAY_COPY } = await import("./media-overlay-layer");
const { PREVIEW_Z } = await import("./preview-stacking");
const { mediaOverlayMediaUs, mediaOverlayPreviewBox, MEDIA_OVERLAY_MOUNT_WINDOW_SEC } = await import("./composition-preview-adapter");

const CANVAS_WIDTH = 1080;
const PREVIEW_WIDTH = 360;
const SCALE = PREVIEW_WIDTH / CANVAS_WIDTH;
const [STILL, VIDEO, GIF] = fixture.document.studioEdits.mediaOverlays;

function plan(mediaOverlays: readonly unknown[] = fixture.document.studioEdits.mediaOverlays, assets: Record<string, unknown> = {}): ClipCompositionPlan {
  const result = planClipComposition({
    document: editorDocumentSchema.parse({ ...fixture.document, studioEdits: studioEditsSchema.parse({ ...fixture.document.studioEdits, mediaOverlays }) }),
    source: fixture.source,
    evidence: fixture.evidence,
    assets: { ...fixture.assets, mediaOverlays: { ...fixture.assets.mediaOverlays, ...assets } } as never,
    targets: [{ ...fixture.targets[0] }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  return result.plan;
}

const layersOf = (value: ClipCompositionPlan) =>
  value.targets[0]!.visualLayers.filter((layer): layer is CompositionMediaOverlayVisualLayer => layer.kind === "media-overlay");

/** The fake player host: one record per mounted canvas, with every media time it was asked for. */
const players: { assetKey: string; url: string; times: number[]; closed: boolean; fail: () => void }[] = [];
const host: AnimatedImageHost = {
  createPlayer(input) {
    const record = { assetKey: input.assetKey, url: input.url, times: [] as number[], closed: false, fail: () => input.onFailed("decode_failed") };
    players.push(record);
    return { setMediaUs: (mediaUs) => record.times.push(mediaUs), close: () => { record.closed = true; } };
  },
};

const files: Record<string, MediaOverlayFile> = {
  "visual_asset:parity-image": { assetKey: "img:1", assetId: STILL!.asset.id, url: "https://r2.example/still.png", thumbnailUrl: "https://r2.example/still-thumb.webp", accessFailed: false },
  "visual_asset:parity-video": { assetKey: "vid:2", assetId: VIDEO!.asset.id, url: "https://r2.example/clip.mp4", thumbnailUrl: "https://r2.example/clip-thumb.webp", accessFailed: false },
  "visual_asset:parity-gif": { assetKey: "gif:3", assetId: GIF!.asset.id, url: "https://r2.example/loop.gif", thumbnailUrl: "https://r2.example/loop-thumb.webp", accessFailed: false },
};

let root: Root | null = null;
let container: HTMLElement;
const retries: string[] = [];

function props(overrides: Partial<StudioMediaOverlaysProps> = {}): StudioMediaOverlaysProps {
  const value = plan();
  return {
    layers: layersOf(value),
    placeholders: value.mediaOverlayPlaceholders,
    scale: SCALE,
    currentTime: 3,
    editedDurationSec: value.editedDurationSec,
    isPlaying: false,
    fileFor: (ref) => files[ref] ?? null,
    onRetryAccess: (assetId) => retries.push(assetId),
    ...overrides,
  };
}

async function render(value: StudioMediaOverlaysProps) {
  await act(async () => {
    root ??= createRoot(container);
    root.render(
      <ChakraProvider value={system}>
        <AnimatedImageHostContext.Provider value={host}>
          <StudioMediaOverlays {...value} />
        </AnimatedImageHostContext.Provider>
      </ChakraProvider>,
    );
  });
}

beforeAll(() => {
  container = browser.document.createElement("div") as unknown as HTMLElement;
  browser.document.body.append(container as never);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  players.length = 0;
  retries.length = 0;
  container.replaceChildren();
});

const wrappers = () => [...container.querySelectorAll<HTMLElement>("[data-media-overlay-id]")];
const visible = () => wrappers().filter((wrapper) => wrapper.style.visibility === "visible");
const wrapperOf = (overlayId: string) => visible().find((wrapper) => wrapper.dataset.mediaOverlayId === overlayId);
const activeSlice = (overlayId: string, timeSec: number) =>
  layersOf(plan()).find((layer) => layer.overlayId === overlayId && layer.activeRange.startSec <= timeSec && timeSec < layer.activeRange.endSec)!;

/** The DOM keeps six decimals of a px length. */
function expectBox(element: HTMLElement, box: { left: number; top: number; width: number; height: number }) {
  const read = [element.style.left, element.style.top, element.style.width, element.style.height];
  expect(read.every((value) => value.endsWith("px"))).toBe(true);
  read.map((value) => Number.parseFloat(value)).forEach((value, index) => {
    expect(value).toBeCloseTo([box.left, box.top, box.width, box.height][index]!, 5);
  });
}

describe("stacking and windowing", () => {
  test("one layer at z 28: over B-roll and inserted scenes, under text, graphics, captions and the logo", async () => {
    expect(PREVIEW_Z.mediaOverlay).toBe(28);
    expect(PREVIEW_Z.mediaOverlayFrame).toBe(75);
    expect(PREVIEW_Z.imageBroll).toBeLessThan(PREVIEW_Z.mediaOverlay);
    expect(PREVIEW_Z.insertedScene).toBeLessThan(PREVIEW_Z.mediaOverlay);
    for (const above of [PREVIEW_Z.text, PREVIEW_Z.motionGraphic, PREVIEW_Z.caption, PREVIEW_Z.logo]) expect(PREVIEW_Z.mediaOverlay).toBeLessThan(above);
    await render(props());
    const layer = container.querySelector<HTMLElement>("[data-testid=media-overlays]")!;
    expect(layer.style.zIndex).toBe("28");
    expect(layer.style.overflow).toBe("hidden");
    expect(layer.style.pointerEvents).toBe("none");
    // Document order: still, video, GIF.
    expect(visible().map((wrapper) => wrapper.dataset.mediaOverlayId)).toEqual([STILL!.id, VIDEO!.id, GIF!.id]);
  });

  test("hidden while the inserted Scene Block plays: the plan has no slice there", async () => {
    await render(props({ currentTime: 4.5 }));
    expect(wrappers().length).toBeGreaterThan(0);
    expect(visible()).toEqual([]);
  });

  test("a loaded picture disappears when its block ends, though the slice stays mounted just past it", async () => {
    // Trimmed on the timeline to 0–2 s; the playhead then moves on, still inside the mount window.
    const trimmed = [STILL!, VIDEO!, GIF!].map((overlay) => ({ ...overlay, startSec: 0, endSec: 2, sourceStartSec: 0 }));
    const value = plan(trimmed);
    const at = (currentTime: number) => props({ layers: layersOf(value), placeholders: [], currentTime });
    await render(at(1));
    const video = container.querySelector("video")!;
    const still = container.querySelector<HTMLElement>(`img[src="${files["visual_asset:parity-image"]!.url}"]`)!;
    await act(async () => {
      video.dispatchEvent(new browser.Event("loadeddata") as never);
      still.dispatchEvent(new browser.Event("load") as never);
    });
    expect(visible()).toHaveLength(3);

    await render(at(2 + MEDIA_OVERLAY_MOUNT_WINDOW_SEC / 2));
    expect(wrappers()).toHaveLength(3);
    expect(visible()).toEqual([]);
    // A child's own `visibility: visible` would show through its hidden wrapper.
    const forced = wrappers().flatMap((wrapper) => [...wrapper.querySelectorAll<HTMLElement>("*")]).filter((element) => element.style.visibility === "visible")
      .map((element) => element.tagName.toLowerCase());
    expect(forced).toEqual([]);
  });

  test("only slices near the playhead are mounted: twenty video overlays are not twenty decoders", async () => {
    const many = Array.from({ length: 20 }, (_, index) => ({
      ...VIDEO!,
      id: `c0000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
      startSec: (index % 10) * 0.9,
      endSec: (index % 10) * 0.9 + 0.5,
      sourceStartSec: 0,
    }));
    const value = plan(many);
    await render(props({ layers: layersOf(value), placeholders: [], currentTime: 0 }));
    const mounted = container.querySelectorAll("video").length;
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(layersOf(value).length);
    for (const video of container.querySelectorAll("video")) {
      const id = video.closest<HTMLElement>("[data-media-overlay-id]")!.dataset.mediaOverlayId!;
      const range = layersOf(value).find((layer) => layer.overlayId === id)!.activeRange;
      expect(range.startSec - MEDIA_OVERLAY_MOUNT_WINDOW_SEC).toBeLessThanOrEqual(0);
    }
    await render(props({ layers: layersOf(value), placeholders: [], currentTime: 60 }));
    expect(container.querySelector("[data-testid=media-overlays]")).toBeNull();
  });
});

describe("geometry", () => {
  test("a rotated, cropped still: the wrapper and the <img> carry the plan's numbers times p", async () => {
    await render(props());
    const layer = activeSlice(STILL!.id, 3);
    const box = mediaOverlayPreviewBox(layer.geometry, SCALE);
    const wrapper = wrapperOf(STILL!.id)!;
    expectBox(wrapper, box.wrapper);
    expect(wrapper.style.transform).toBe("rotate(30deg)");
    expect(wrapper.style.overflow).toBe("hidden");
    const image = [...wrapper.querySelectorAll("img")].find((element) => element.getAttribute("src") === files["visual_asset:parity-image"]!.url)!;
    expectBox(image, box.media);
  });

  test("an unrotated overlay has no transform", async () => {
    await render(props());
    expect(wrapperOf(VIDEO!.id)!.style.transform).toBe("");
  });
});

describe("files without a picture yet", () => {
  test("a null URL shows the thumbnail in the same box; the real picture replaces it with no layout change", async () => {
    const waiting = { ...files["visual_asset:parity-image"]!, url: null };
    await render(props({ fileFor: (ref) => (ref === "visual_asset:parity-image" ? waiting : (files[ref] ?? null)) }));
    const box = mediaOverlayPreviewBox(activeSlice(STILL!.id, 3).geometry, SCALE);
    const images = () => [...wrapperOf(STILL!.id)!.querySelectorAll("img")];
    expect(images().map((image) => image.getAttribute("src"))).toEqual([waiting.thumbnailUrl]);
    expectBox(images()[0]!, box.media);

    await render(props());
    const real = images().find((image) => image.getAttribute("src") === files["visual_asset:parity-image"]!.url)!;
    expectBox(real, box.media);
    expect(real.style.visibility).toBe("hidden");
    await act(async () => { real.dispatchEvent(new browser.Event("load") as never); });
    expect(images().map((image) => image.getAttribute("src"))).toEqual([files["visual_asset:parity-image"]!.url]);
    expect(images()[0]!.style.visibility).toBe("inherit");
    expectBox(images()[0]!, box.media);
  });

  test("a null-URL video and GIF show their thumbnails", async () => {
    const fileFor = (ref: string) => ({ ...files[ref]!, url: null });
    await render(props({ fileFor }));
    expect(wrapperOf(VIDEO!.id)!.querySelector("video")).toBeNull();
    expect(wrapperOf(VIDEO!.id)!.querySelector("img")!.getAttribute("src")).toBe(files["visual_asset:parity-video"]!.thumbnailUrl);
    expect(wrapperOf(GIF!.id)!.querySelector("img")!.getAttribute("src")).toBe(files["visual_asset:parity-gif"]!.thumbnailUrl);
    expect(players).toEqual([]);
  });

  test("a URL that could not be fetched: thumbnail, \"Couldn't load this file\" and \"Try again\"", async () => {
    const fileFor = (ref: string) => (ref === "visual_asset:parity-image" ? { ...files[ref]!, accessFailed: true } : (files[ref] ?? null));
    await render(props({ fileFor }));
    const wrapper = wrapperOf(STILL!.id)!;
    expect(wrapper.textContent).toContain(MEDIA_OVERLAY_COPY.accessFailed);
    expect(wrapper.querySelector("img")!.getAttribute("src")).toBe(files["visual_asset:parity-image"]!.thumbnailUrl);
    const retry = wrapper.querySelector("button")!;
    expect(retry.textContent).toBe(MEDIA_OVERLAY_COPY.retry);
    await act(async () => { retry.dispatchEvent(new browser.MouseEvent("click", { bubbles: true }) as never); });
    expect(retries).toEqual([STILL!.asset.id]);
  });
});

describe("placeholders", () => {
  test("a missing file: \"Missing file\" at the plan's placeholder geometry, rotation included", async () => {
    const value = plan(undefined, { [`${STILL!.asset.id}:${STILL!.asset.fingerprint}`]: { state: "missing", width: 1600, height: 1200 } });
    expect(layersOf(value).some((layer) => layer.overlayId === STILL!.id)).toBe(false);
    await render(props({ layers: layersOf(value), placeholders: value.mediaOverlayPlaceholders }));
    const wrapper = wrapperOf(STILL!.id)!;
    expect(wrapper.textContent).toBe(MEDIA_OVERLAY_COPY.missing);
    expectBox(wrapper, mediaOverlayPreviewBox(value.mediaOverlayPlaceholders[0]!.geometry, SCALE).wrapper);
    expect(wrapper.style.transform).toBe("rotate(30deg)");
    // Hidden during the scene like the slices it stands for.
    await render(props({ layers: layersOf(value), placeholders: value.mediaOverlayPlaceholders, currentTime: 4.5 }));
    expect(wrapperOf(STILL!.id)).toBeUndefined();
  });

  test("a video this browser cannot decode: an error, or metadata with no picture", async () => {
    for (const failure of ["error", "loadedmetadata"] as const) {
      await render(props());
      const video = wrapperOf(VIDEO!.id)!.querySelector("video")!;
      if (failure === "loadedmetadata") Object.defineProperties(video, { videoWidth: { value: 0 }, videoHeight: { value: 0 } });
      await act(async () => { video.dispatchEvent(new browser.Event(failure) as never); });
      expect(wrapperOf(VIDEO!.id)!.textContent).toBe(MEDIA_OVERLAY_COPY.videoUnavailable);
      expect(wrapperOf(VIDEO!.id)!.querySelector("video")).toBeNull();
      await act(async () => root?.unmount());
      root = null;
    }
  });
});

describe("video follows the playhead", () => {
  /** Gives the mounted <video> metadata and records play/pause. */
  function instrument(video: HTMLVideoElement, durationSec = 20) {
    const calls: string[] = [];
    let current = 0;
    let paused = true;
    Object.defineProperties(video, {
      readyState: { value: 4, configurable: true },
      duration: { value: durationSec, configurable: true },
      videoWidth: { value: 1280, configurable: true },
      videoHeight: { value: 720, configurable: true },
      paused: { get: () => paused, configurable: true },
      currentTime: { get: () => current, set: (value: number) => { calls.push(`seek:${value}`); current = value; }, configurable: true },
      play: { value: () => { calls.push("play"); paused = false; return Promise.resolve(); }, configurable: true },
      pause: { value: () => { calls.push("pause"); paused = true; }, configurable: true },
    });
    return { calls, advance: (sec: number) => { current += sec; } };
  }

  test("exact after a scrub, in step while playing, paused with the clock, and continuing after the Scene Block", async () => {
    await render(props({ currentTime: 3 }));
    const video = wrapperOf(VIDEO!.id)!.querySelector("video")!;
    expect(video.muted).toBe(true);
    const { calls, advance } = instrument(video);
    await act(async () => { video.dispatchEvent(new browser.Event("loadedmetadata") as never); });
    // 3 s is 1 s into the slice, from the 3.5 s in-point.
    expect(calls.at(-1)).toBe("seek:4.5");

    // Paused scrub: exact.
    await render(props({ currentTime: 3.25 }));
    expect(calls.at(-1)).toBe("seek:4.75");

    // Playing: plays, and a small drift is left alone.
    calls.length = 0;
    await render(props({ currentTime: 3.25, isPlaying: true }));
    expect(calls).toEqual(["play"]);
    advance(0.1);
    calls.length = 0;
    await render(props({ currentTime: 3.3, isPlaying: true }));
    expect(calls.filter((call) => call.startsWith("seek"))).toEqual([]);
    // A seek of the playhead while playing is followed.
    await render(props({ currentTime: 3.9, isPlaying: true }));
    expect(calls).toContain("seek:5.4");

    // The clock pauses: the video pauses.
    calls.length = 0;
    await render(props({ currentTime: 3.9, isPlaying: false }));
    expect(calls).toContain("pause");

    // After the Scene Block the second slice resumes where the first stopped (+ time into it).
    const second = layersOf(plan()).find((layer) => layer.overlayId === VIDEO!.id && layer.activeRange.startSec >= 5)!;
    const first = layersOf(plan()).find((layer) => layer.overlayId === VIDEO!.id && layer.activeRange.startSec < 5)!;
    await render(props({ currentTime: second.activeRange.startSec + 0.5 }));
    const resumed = wrapperOf(VIDEO!.id)!.querySelector("video")!;
    const resumedCalls = instrument(resumed).calls;
    await act(async () => { resumed.dispatchEvent(new browser.Event("loadedmetadata") as never); });
    const expected = first.sourceStartSec + (first.activeRange.endSec - first.activeRange.startSec) + 0.5;
    expect(Number(resumedCalls.at(-1)!.slice("seek:".length))).toBeCloseTo(expected, 9);
  });

  test("the last frame is sought as asked at 30 and 60 fps; only the very end stops just short of it", async () => {
    // A one-second video shown whole from 0 s, from its first frame.
    const tail = { ...VIDEO!, startSec: 0, endSec: 1, sourceStartSec: 0 };
    const value = plan([tail], {
      [`${VIDEO!.asset.id}:${VIDEO!.asset.fingerprint}`]: { state: "available", ref: "visual_asset:parity-video", kind: "video", width: 1280, height: 720, durationSec: 1 },
    });
    const layer = layersOf(value)[0]!;
    expect([layer.activeRange.startSec, layer.activeRange.endSec, layer.sourceStartSec]).toEqual([0, 1, 0]);
    const at = (currentTime: number) => props({ layers: [layer], placeholders: [], currentTime });
    const seekOf = (call: string | undefined) => Number(call!.slice("seek:".length));

    await render(at(29 / 30));
    const video = wrapperOf(VIDEO!.id)!.querySelector("video")!;
    const { calls } = instrument(video, 1);
    await act(async () => { video.dispatchEvent(new browser.Event("loadedmetadata") as never); });
    // Frame 29 of 30, not an earlier one.
    expect(seekOf(calls.at(-1))).toBe(29 / 30);
    expect(Math.floor(seekOf(calls.at(-1)) * 30 + 1e-9)).toBe(29);

    // Paused on the last frame of a 60 fps source: 0.98333…, frame 59, not 0.95 (frame 57).
    await render(at(59 / 60));
    expect(seekOf(calls.at(-1))).toBe(59 / 60);
    expect(Math.floor(seekOf(calls.at(-1)) * 60 + 1e-9)).toBe(59);

    // The slice's closed end asks for the media's exact end: it lands a negligible instant before
    // EOF, still on frame 59 of 60 (and 29 of 30).
    await render(at(1));
    const end = seekOf(calls.at(-1));
    expect(end).toBeLessThan(1);
    expect(end).toBeGreaterThan(59 / 60);
    expect(Math.floor(end * 60)).toBe(59);
  });
});

describe("animated images", () => {
  test("the player gets the asset key, the URL, the thumbnail and the media time of the export's conversion", async () => {
    await render(props({ currentTime: 3 }));
    expect(players).toHaveLength(1);
    expect(players[0]!.assetKey).toBe("gif:3");
    expect(players[0]!.url).toBe(files["visual_asset:parity-gif"]!.url);
    const layer = activeSlice(GIF!.id, 3);
    expect(players[0]!.times.at(-1)).toBe(mediaOverlayMediaUs(layer, 3));
    // The picture carries the media box; the player's own box is the visible window.
    const canvas = wrapperOf(GIF!.id)!.querySelector<HTMLElement>("canvas")!;
    expectBox(canvas, mediaOverlayPreviewBox(layer.geometry, SCALE).media);
    expect(canvas.parentElement!.parentElement).toBe(wrapperOf(GIF!.id)!);
    // Stepping and scrubbing follow the playhead.
    for (const time of [3 + 1 / 30, 3.5, 2.2]) {
      await render(props({ currentTime: time }));
      expect(players[0]!.times.at(-1)).toBe(mediaOverlayMediaUs(layer, time));
    }
    // No <img> shows the GIF itself.
    expect([...container.querySelectorAll("img")].some((image) => image.getAttribute("src")?.endsWith(".gif"))).toBe(false);
  });

  test("a cropped animation that fails: the player's note sits inside the visible window", async () => {
    // A 1000×1000 GIF cropped to its top-left 500×500, drawn 500×500 at preview scale 1.
    const base = activeSlice(GIF!.id, 3);
    const layer: CompositionMediaOverlayVisualLayer = {
      ...base,
      geometry: { source: { width: 1000, height: 1000 }, crop: { x: 0, y: 0, width: 500, height: 500 }, size: { width: 500, height: 500 }, rotationDeg: 0, box: { x: 0, y: 0, width: 500, height: 500 } },
    };
    await render(props({ layers: [layer], placeholders: [], scale: 1, currentTime: 3 }));
    await act(async () => players[0]!.fail());
    const wrapper = wrapperOf(GIF!.id)!;
    expectBox(wrapper, { left: 0, top: 0, width: 500, height: 500 });
    expect(wrapper.style.overflow).toBe("hidden");
    // The thumbnail (like the canvas) is the full source, offset by the crop.
    const thumbnail = wrapper.querySelector<HTMLElement>("img")!;
    expect(thumbnail.getAttribute("src")).toBe(files["visual_asset:parity-gif"]!.thumbnailUrl);
    expectBox(thumbnail, { left: 0, top: 0, width: 1000, height: 1000 });
    expectBox(wrapper.querySelector<HTMLElement>("canvas")!, { left: 0, top: 0, width: 1000, height: 1000 });
    // The note is positioned in the player's box, which fills the 500 px window: it is not sized or
    // moved with the picture, so its bottom edge is 8 px above the window's.
    const note = [...wrapper.querySelectorAll<HTMLElement>("p")].find((element) => element.textContent === ANIMATED_IMAGE_FAILED_NOTE)!;
    expect(note.style.bottom).toBe("8px");
    const playerBox = note.parentElement!;
    expect(playerBox.parentElement).toBe(wrapper);
    expect(playerBox.style.position).toBe("absolute");
    expect([playerBox.style.width, playerBox.style.height, playerBox.style.left, playerBox.style.top]).toEqual(["", "", "", ""]);
    expect(playerBox.getAttribute("style")).toMatch(/inset: 0(px)?/);
  });

  test("after the Scene Block the second slice's player continues the media time", async () => {
    const slices = layersOf(plan()).filter((layer) => layer.overlayId === GIF!.id);
    await render(props({ currentTime: slices[1]!.activeRange.startSec }));
    const live = players.filter((player) => !player.closed);
    expect(live.at(-1)!.times.at(-1)).toBe(mediaOverlayMediaUs(slices[0]!, slices[0]!.activeRange.endSec));
  });

  test("a read-only Studio paints the same: the painter takes no write capability", async () => {
    await render(props({ onRetryAccess: undefined }));
    expect(visible().map((wrapper) => wrapper.dataset.mediaOverlayId)).toEqual([STILL!.id, VIDEO!.id, GIF!.id]);
  });
});
