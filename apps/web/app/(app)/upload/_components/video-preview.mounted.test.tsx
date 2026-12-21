import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { Window } from "happy-dom";

/**
 * A pasted YouTube link's length comes from a hidden IFrame player. A link to a
 * missing or private video used to leave "Detecting length…" forever; the probe
 * now says when it can't read the length. Real React and Chakra in happy-dom;
 * the YouTube IFrame API is a fake whose player events fire by hand.
 */

const win = new Window({ url: "http://localhost:3000/upload" });
type Events = { onReady?: (event: { target: { getDuration: () => number } }) => void; onError?: (event: { data: number }) => void };
const players: Events[] = [];
class FakePlayer {
  constructor(_target: unknown, config: { events?: Events }) {
    players.push(config.events ?? {});
  }
  destroy() {}
}
const GLOBALS = {
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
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
  (win as unknown as { YT: unknown }).YT = { Player: FakePlayer };
});
beforeEach(() => {
  players.length = 0;
});
afterAll(async () => {
  for (const [key, value] of saved) {
    if (value === undefined) delete (globalThis as Record<string, unknown>)[key];
    else (globalThis as Record<string, unknown>)[key] = value;
  }
  await win.happyDOM.close();
});

async function mountProbe() {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { VideoPreview } = await import("./video-preview");
  const known: number[] = [];
  let unavailable = 0;
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  const show = async (videoId: string) => {
    await act(async () =>
      root.render(
        <ChakraProvider value={system}>
          <VideoPreview
            source={{ kind: "link", url: `https://www.youtube.com/watch?v=${videoId}`, provider: "youtube" }}
            onDurationKnown={(seconds) => known.push(seconds)}
            onDurationUnavailable={() => unavailable++}
          />
        </ChakraProvider>,
      ),
    );
    await act(async () => Bun.sleep(1));
  };
  await show("aaaaaaaaaaa");
  return { act, show, known, unavailable: () => unavailable, unmount: () => act(async () => root.unmount()) };
}

test("a player error settles the length as unavailable", async () => {
  const probe = await mountProbe();
  expect(players).toHaveLength(1);
  await probe.act(async () => players[0]!.onError?.({ data: 100 }));
  expect(probe.unavailable()).toBe(1);
  expect(probe.known).toEqual([]);
  await probe.unmount();
});

test("a ready player with no length yet keeps detecting; a later length still arrives", async () => {
  const probe = await mountProbe();
  await probe.act(async () => players[0]!.onReady?.({ target: { getDuration: () => 0 } }));
  expect(probe.unavailable()).toBe(0);
  expect(probe.known).toEqual([]);
  await probe.act(async () => players[0]!.onReady?.({ target: { getDuration: () => 125.6 } }));
  expect(probe.known).toEqual([125]);
  // An error after the length is known changes nothing.
  await probe.act(async () => players[0]!.onError?.({ data: 5 }));
  expect(probe.unavailable()).toBe(0);
  await probe.unmount();
});

test("a length after the probe gave up still arrives, once", async () => {
  const probe = await mountProbe();
  await probe.act(async () => players[0]!.onError?.({ data: 150 }));
  await probe.act(async () => players[0]!.onReady?.({ target: { getDuration: () => 90 } }));
  await probe.act(async () => players[0]!.onReady?.({ target: { getDuration: () => 91 } }));
  expect(probe.unavailable()).toBe(1);
  expect(probe.known).toEqual([90]);
  await probe.unmount();
});

test("a replaced video's late events never reach the new one", async () => {
  const probe = await mountProbe();
  await probe.show("bbbbbbbbbbb");
  expect(players).toHaveLength(2);
  await probe.act(async () => {
    players[0]!.onReady?.({ target: { getDuration: () => 300 } });
    players[0]!.onError?.({ data: 100 });
  });
  expect(probe.known).toEqual([]);
  expect(probe.unavailable()).toBe(0);
  await probe.act(async () => players[1]!.onReady?.({ target: { getDuration: () => 42 } }));
  expect(probe.known).toEqual([42]);
  await probe.unmount();
});

test("a length under a second reads as no length: the probe still gives up", async () => {
  const probe = await mountProbe();
  await probe.act(async () => players[0]!.onReady?.({ target: { getDuration: () => 0.8 } }));
  expect(probe.known).toEqual([]);
  await probe.act(async () => players[0]!.onError?.({ data: 5 }));
  expect(probe.unavailable()).toBe(1);
  await probe.unmount();
});

/** A local file's length comes from its own <video>'s metadata. */
async function mountFile(file: File) {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ChakraProvider } = await import("@chakra-ui/react");
  const { system } = await import("@narriflow/ui/theme");
  const { VideoPreview } = await import("./video-preview");
  const known: number[] = [];
  let unavailable = 0;
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () =>
    root.render(
      <ChakraProvider value={system}>
        <VideoPreview source={{ kind: "file", file }} onDurationKnown={(seconds) => known.push(seconds)} onDurationUnavailable={() => unavailable++} />
      </ChakraProvider>,
    ),
  );
  const video = host.querySelector("video")!;
  const metadata = (seconds: number) =>
    act(async () => {
      Object.defineProperty(video, "duration", { configurable: true, value: seconds });
      video.dispatchEvent(new win.Event("loadedmetadata") as unknown as Event);
    });
  return { known, unavailable: () => unavailable, metadata, unmount: () => act(async () => root.unmount()) };
}

test("a file shorter than one second says its length can't be read instead of reading forever", async () => {
  const probe = await mountFile(new File([new Uint8Array(8)], "short.mp4", { type: "video/mp4" }));
  await probe.metadata(0.8);
  expect(probe.known).toEqual([]);
  expect(probe.unavailable()).toBe(1);
  await probe.unmount();
});

test("a file's whole-second length arrives as known", async () => {
  const probe = await mountFile(new File([new Uint8Array(8)], "talk.mp4", { type: "video/mp4" }));
  await probe.metadata(55.7);
  expect(probe.known).toEqual([55]);
  expect(probe.unavailable()).toBe(0);
  await probe.unmount();
});
