import { afterAll, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";

/**
 * A YouTube link to a missing video has no frame: YouTube answers with an error
 * or a 120-pixel grey stand-in. The project poster used to show a broken image;
 * it now falls back to the source placeholder. Real React, Chakra and next/image
 * in happy-dom; the image events fire by hand.
 */

const win = new Window({ url: "http://localhost:3000/projects/p1" });
const GLOBALS = {
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
  HTMLImageElement: win.HTMLImageElement,
  Element: win.Element,
  Node: win.Node,
  getComputedStyle: win.getComputedStyle.bind(win),
  IS_REACT_ACT_ENVIRONMENT: true,
} as Record<string, unknown>;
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

async function mountYoutubePoster() {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { SourceThumb } = await import("./source-thumb");
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () =>
    root.render(
      <ChakraProvider value={system}>
        <SourceThumb
          projectId="p1"
          title="Missing video"
          sourceType="youtube"
          sourceInput="https://www.youtube.com/watch?v=aaaaaaaaaaa"
          sourceMediaUrl=""
        />
      </ChakraProvider>,
    ),
  );
  const frame = () => host.querySelector("img");
  return { act, host, frame, unmount: () => act(async () => root.unmount()) };
}

test("a frame that fails to load gives way to the source placeholder", async () => {
  const poster = await mountYoutubePoster();
  const frame = poster.frame();
  expect(frame?.getAttribute("src")).toContain("aaaaaaaaaaa");
  await poster.act(async () => {
    frame!.dispatchEvent(new win.Event("error"));
  });
  expect(poster.frame()?.outerHTML ?? null).toBeNull();
  expect(poster.host.querySelector("svg")).not.toBeNull();
  await poster.unmount();
});

test("an optimised frame whose density-corrected width reads small still shows", async () => {
  // A real 480 px frame drawn from the 1080w candidate on a 4x screen reports 114.
  const original = Object.getOwnPropertyDescriptor(win.HTMLImageElement.prototype, "naturalWidth");
  Object.defineProperty(win.HTMLImageElement.prototype, "naturalWidth", { get: () => 114, configurable: true });
  try {
    const poster = await mountYoutubePoster();
    await poster.act(async () => {
      poster.frame()?.dispatchEvent(new win.Event("load"));
      // next/image reports a load once the frame decodes.
      await Bun.sleep(5);
    });
    expect(poster.frame()?.getAttribute("src")).toContain("_next/image");
    await poster.unmount();
  } finally {
    if (original) Object.defineProperty(win.HTMLImageElement.prototype, "naturalWidth", original);
    else delete (win.HTMLImageElement.prototype as { naturalWidth?: number }).naturalWidth;
  }
});
