import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CAPTION_PRESETS } from "@narriflow/validators";

const browser = new Window({ url: "http://localhost:3000/brand-kit" });

// The live sample runs the painters; the test only needs to see which one the card chose.
mock.module("./caption-preset-preview", () => ({ CaptionPresetPreview: () => <div data-live-sample /> }));

/** Posters the test fails by hand; nothing loads over the network. */
const posters: Array<{ src: string; onerror: (() => void) | null }> = [];
class FakeImage {
  onerror: (() => void) | null = null;
  set src(value: string) {
    posters.push(this as unknown as { src: string; onerror: (() => void) | null });
    (this as unknown as { url: string }).url = value;
  }
}

let CaptionPresetCardMedia: typeof import("./caption-preset-card-media").CaptionPresetCardMedia;
let hasRecordedCardClip: typeof import("./caption-card-clips").hasRecordedCardClip;
let root: Root;

beforeAll(async () => {
  Object.assign(globalThis, {
    window: browser, document: browser.document, navigator: browser.navigator, HTMLElement: browser.HTMLElement,
    Element: browser.Element, Node: browser.Node, Event: browser.Event, Image: FakeImage,
    // Every card is on screen: its poster loads at once.
    IntersectionObserver: class {
      constructor(private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() { this.callback([{ isIntersecting: true }]); }
      disconnect() {}
    },
    matchMedia: browser.matchMedia.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
  });
  ({ CaptionPresetCardMedia } = await import("./caption-preset-card-media"));
  ({ hasRecordedCardClip } = await import("./caption-card-clips"));
});

afterEach(async () => {
  await act(async () => root?.unmount());
  browser.document.body.replaceChildren();
  posters.length = 0;
});
afterAll(() => browser.close());

async function mount(id: string) {
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  root = createRoot(container as unknown as HTMLElement);
  const namedPreset = CAPTION_PRESETS.find((named) => named.id === id)!;
  await act(async () => root.render(<CaptionPresetCardMedia namedPreset={namedPreset} imageSizes="120px" />));
  return container as unknown as HTMLElement;
}


test("a recorded clip that fails to load falls back to the live sample", async () => {
  const id = CAPTION_PRESETS.find((named) => hasRecordedCardClip(named))!.id;
  const dom = await mount(id);
  const video = dom.querySelector("video");
  expect(video).not.toBeNull();
  expect(dom.querySelector("[data-live-sample]")).toBeNull();
  await act(async () => void video!.dispatchEvent(new browser.Event("error") as unknown as Event));
  expect(dom.querySelector("video")).toBeNull();
  expect(dom.querySelector("[data-live-sample]")).not.toBeNull();
});

test("a missing poster falls back too, and the card remembers it", async () => {
  const id = CAPTION_PRESETS.filter((named) => hasRecordedCardClip(named))[1]!.id;
  const dom = await mount(id);
  expect(posters).toHaveLength(1);
  await act(async () => posters[0]!.onerror?.());
  expect(dom.querySelector("[data-live-sample]")).not.toBeNull();
  await act(async () => root.unmount());
  const again = await mount(id);
  expect(again.querySelector("video")).toBeNull();
  expect(again.querySelector("[data-live-sample]")).not.toBeNull();
});
