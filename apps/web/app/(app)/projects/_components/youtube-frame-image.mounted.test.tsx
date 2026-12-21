import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";

/** Upload steps draw a pasted link's YouTube frame; a missing video's frame gives way to the step's placeholder. Real React in happy-dom. */

const win = new Window({ url: "http://localhost:3000/upload" });
const GLOBALS = { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true } as Record<string, unknown>;
const saved = new Map<string, unknown>();
beforeAll(() => {
  for (const [key, value] of Object.entries(GLOBALS)) {
    saved.set(key, (globalThis as Record<string, unknown>)[key]);
    (globalThis as Record<string, unknown>)[key] = value;
  }
});
afterAll(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

async function mountFrame() {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { YoutubeFrameImage } = await import("./youtube-frame-image");
  const host = win.document.createElement("div");
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () => root.render(<YoutubeFrameImage videoId="aaaaaaaaaaa" fallback={<span data-placeholder="" />} />));
  return { act, host, frame: () => host.querySelector("img"), unmount: () => act(async () => root.unmount()) };
}

test("a frame that fails to load gives way to the placeholder", async () => {
  const view = await mountFrame();
  expect(view.frame()?.getAttribute("src")).toBe("https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg");
  await view.act(async () => {
    view.frame()!.dispatchEvent(new win.Event("error"));
  });
  expect(view.frame()?.outerHTML ?? null).toBeNull();
  expect(view.host.querySelector("[data-placeholder]")).not.toBeNull();
  await view.unmount();
});

test("YouTube's 120-pixel stand-in gives way to the placeholder; a real frame stays", async () => {
  for (const [width, kept] of [[120, false], [480, true]] as const) {
    const view = await mountFrame();
    const frame = view.frame()!;
    Object.defineProperty(frame, "naturalWidth", { value: width, configurable: true });
    Object.defineProperty(frame, "currentSrc", { value: frame.getAttribute("src"), configurable: true });
    await view.act(async () => {
      frame.dispatchEvent(new win.Event("load"));
    });
    expect(view.frame() !== null).toBe(kept);
    await view.unmount();
  }
});
