import { afterAll, expect, test } from "bun:test";
import type { ImagePiece, Measure } from "@narriflow/caption-scene";
import { Window } from "happy-dom";
import { act } from "react";

const browser = new Window({ url: "http://localhost:3000/studio" });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator,
  HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: (callback: FrameRequestCallback) => browser.setTimeout(() => callback(0), 0),
  cancelAnimationFrame: (handle: number) => browser.clearTimeout(handle),
  IS_REACT_ACT_ENVIRONMENT: true,
});
// The painter listens for late font loads; an image-only scene loads none.
Object.defineProperty(browser.document, "fonts", { value: { addEventListener: () => {}, removeEventListener: () => {} } });
afterAll(() => browser.happyDOM.abort());

const { createRoot } = await import("react-dom/client");
const { CaptionSceneLayers } = await import("./caption-scene-painter");

const measure: Measure = () => ({ advance: 0, inkTop: 0, inkBottom: 0, ascent: 0, descent: 0 });
const avatar: ImagePiece = {
  id: "mg:g:avatar", kind: "image", z: 1, fromMs: 1000, toMs: 3000, slot: "avatar", source: { id: "asset", fingerprint: "ff" },
  width: 80, height: 80, mask: "circle",
  track: { x: [[1000, 300]], y: [[1000, 400]], sx: [[1000, 0.5], [1400, 1]], o: [[1000, 0], [1400, 1]] },
};
const photo: ImagePiece = { ...avatar, id: "mg:g:photo", slot: "photo", source: { id: "photo", fingerprint: "ee" }, width: 200, height: 100, mask: { radius: 12 }, origin: { dx: 0, dy: 50 } };

test("an image piece paints as a cover-fit <img> at its pose, and appears when its URL arrives", async () => {
  let now = 1.2;
  const listeners = new Set<() => void>();
  const timeSource = { getSnapshot: () => now, subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  } };
  const container = browser.document.createElement("div");
  browser.document.body.append(container);
  const root = createRoot(container as unknown as HTMLElement);
  const built = { scene: { pieces: [avatar, photo] }, measure, language: null };
  const render = (imageUrls: Map<string, string>) => <CaptionSceneLayers built={built} canvas={{ width: 1080, height: 1920 }} scale={0.5} timeSource={timeSource} imageUrls={imageUrls} />;
  await act(async () => root.render(render(new Map([["asset:ff", "https://signed.test/a.jpg"]]))));

  const img = container.querySelector('img[src="https://signed.test/a.jpg"]') as unknown as HTMLImageElement;
  expect(img).not.toBeNull();
  // The window, centred on the anchor, in display px (scale 0.5): 80 canvas px → 40 px, a circle, cover-fit.
  expect([img.style.left, img.style.top, img.style.width, img.style.height, img.style.borderRadius, img.style.objectFit]).toEqual(["-20px", "-20px", "40px", "40px", "50%", "cover"]);
  // At 1.2 s: halfway through the pop and the fade.
  const wrapper = img.closest("[data-scene-piece]") as unknown as HTMLElement;
  expect(wrapper.style.visibility).toBe("visible");
  expect(Number(img.style.opacity)).toBeCloseTo(0.5);
  expect((img.parentElement as unknown as HTMLElement).style.transform).toContain("scale(0.75");

  // The photo has no URL yet: an empty layer, nothing drawn. Its URL arrives: the picture is painted at once.
  const photoLayer = () => container.querySelectorAll("[data-scene-piece]")[1] as unknown as HTMLElement;
  expect(photoLayer().querySelector("img")).toBeNull();
  await act(async () => root.render(render(new Map([["asset:ff", "https://signed.test/a.jpg"], ["photo:ee", "https://signed.test/p.jpg"]]))));
  const photoImg = photoLayer().querySelector("img") as unknown as HTMLImageElement;
  expect(photoImg.getAttribute("src")).toBe("https://signed.test/p.jpg");
  expect([photoImg.style.left, photoImg.style.top, photoImg.style.borderRadius]).toEqual(["-50px", "-50px", "6px"]);
  expect(Number(photoImg.style.opacity)).toBeCloseTo(0.5);

  // Before its window it is hidden.
  now = 0.5;
  await act(async () => {
    for (const listener of listeners) listener();
  });
  expect(wrapper.style.visibility).toBe("hidden");
  await act(async () => root.unmount());
});
