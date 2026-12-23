import { describe, expect, test } from "bun:test";
import {
  createBrowserStudioMediaAdapter,
  STUDIO_DECK_ATTRIBUTE,
  type StudioBrowserMediaAdapter,
  type StudioOutputLatency,
} from "./studio-editing-session-media-browser";
import type {
  StudioMediaBinding,
  StudioMediaEvent,
} from "./studio-editing-session";
import { FakeVideoElement } from "./studio-media-deck.fixture";

const binding: StudioMediaBinding = { sessionGeneration: 2, mediaGeneration: 4 };

/** Headphones whose speaker runs `seconds` behind the media clock once playback wakes them. */
function headphones(seconds: number): StudioOutputLatency & { awake: boolean } {
  return {
    awake: false,
    wake() {
      this.awake = true;
    },
    sleep() {
      this.awake = false;
    },
    close() {
      this.awake = false;
    },
    seconds() {
      return this.awake ? seconds : 0;
    },
  };
}

function setup(latency: StudioOutputLatency = headphones(0)) {
  const adapter = createBrowserStudioMediaAdapter(latency);
  const a = new FakeVideoElement();
  const b = new FakeVideoElement();
  const events: StudioMediaEvent[] = [];
  adapter.subscribe((event) => events.push(event));
  adapter.attachDeck(0, a as unknown as HTMLVideoElement);
  adapter.attachDeck(1, b as unknown as HTMLVideoElement);
  return { adapter, a, b, events };
}

function load(adapter: StudioBrowserMediaAdapter, over: { mediaTimeSec?: number; playing?: boolean } = {}) {
  adapter.command({
    type: "load",
    binding,
    url: "https://cdn.example.com/proxy.mp4",
    mediaTimeSec: over.mediaTimeSec ?? 7,
    rate: 1,
    playing: over.playing ?? false,
    muted: false,
    volume: 0.8,
  });
}

/** Both decks loaded, the standby parked and settled on 10 for a cut at 9, the active deck playing from 7. */
async function playingTowardCut(latency?: StudioOutputLatency) {
  const view = setup(latency);
  load(view.adapter);
  view.a.loadMetadata();
  view.a.settleSeek();
  view.b.loadMetadata();
  view.adapter.command({ type: "arm", binding, target: { cutAtMediaTimeSec: 9, resumeAtMediaTimeSec: 10 } });
  view.adapter.command({ type: "play", binding });
  await Promise.resolve();
  view.events.length = 0;
  return view;
}

describe("browser media adapter", () => {
  test("translates commands and the active deck's media events", async () => {
    const { adapter, a, b, events } = setup();
    adapter.command({
      type: "load",
      binding,
      url: "https://cdn.example.com/proxy.mp4",
      mediaTimeSec: 7,
      rate: 1.5,
      playing: false,
      muted: true,
      volume: 0.6,
    });
    expect(a.src).toBe("https://cdn.example.com/proxy.mp4");
    expect(b.src).toBe("https://cdn.example.com/proxy.mp4");
    a.loadMetadata();
    b.loadMetadata();
    expect(a.currentTime).toBe(7);
    expect(a.playbackRate).toBe(1.5);
    expect(b.playbackRate).toBe(1.5);
    expect(a.muted).toBe(true);
    expect(a.volume).toBe(0.6);
    a.settleSeek();
    events.length = 0;

    adapter.command({ type: "play", binding });
    await Promise.resolve();
    a.advance(1);
    adapter.command({ type: "seek", binding, mediaTimeSec: 11 });
    a.settleSeek();
    adapter.command({ type: "set-rate", binding, rate: 2 });
    adapter.command({ type: "pause", binding });

    expect(events).toEqual([
      { type: "played", binding },
      { type: "time", binding, mediaTimeSec: 8 },
      { type: "seeked", binding, mediaTimeSec: 11 },
      { type: "paused", binding },
    ]);
    expect(a.playbackRate).toBe(2);
    expect(b.playbackRate).toBe(2);
  });

  test("sets anonymous CORS before the first src on both decks", () => {
    const { adapter, a, b } = setup();
    load(adapter);
    expect(a.srcCorsModes).toEqual(["anonymous"]);
    expect(b.srcCorsModes).toEqual(["anonymous"]);
  });

  test("shows the active deck and hides the standby", () => {
    const { adapter, a, b } = setup();
    load(adapter);
    expect(a.visible).toBe(true);
    expect(b.visible).toBe(false);
    expect(a.getAttribute(STUDIO_DECK_ATTRIBUTE)).toBe("active");
    expect(b.getAttribute(STUDIO_DECK_ATTRIBUTE)).toBe("standby");
  });

  test("keeps commands issued while metadata loads", () => {
    const { adapter, a } = setup();
    load(adapter, { mediaTimeSec: 4, playing: true });
    adapter.command({ type: "seek", binding, mediaTimeSec: 12 });
    adapter.command({ type: "set-rate", binding, rate: 1.75 });
    adapter.command({ type: "set-audio", binding, muted: true, volume: 0.4 });
    adapter.command({ type: "pause", binding });

    a.loadMetadata();

    expect(a.currentTime).toBe(12);
    expect(a.playbackRate).toBe(1.75);
    expect(a.muted).toBe(true);
    expect(a.volume).toBe(0.4);
    expect(a.paused).toBe(true);
    expect(a.playCount).toBe(0);
  });

  test("ignores a load-transition pause before a playing swap", async () => {
    const { adapter, a, events } = setup();
    const secondBinding: StudioMediaBinding = { sessionGeneration: 2, mediaGeneration: 5 };
    load(adapter, { mediaTimeSec: 6, playing: true });
    a.paused = false;
    a.pause();
    expect(events).toEqual([]);

    adapter.command({
      type: "load",
      binding: secondBinding,
      url: "https://cdn.example.com/proxy-b.mp4",
      mediaTimeSec: 9,
      rate: 1.25,
      playing: true,
      muted: false,
      volume: 1,
    });
    a.loadMetadata();
    await Promise.resolve();

    expect(a.src).toBe("https://cdn.example.com/proxy-b.mp4");
    expect(a.currentTime).toBe(9);
    expect(a.playCount).toBe(1);
    expect(events).toEqual([{ type: "played", binding: secondBinding }]);
  });

  test("parks the standby on the armed resume frame, paused", () => {
    const { adapter, b } = setup();
    load(adapter);
    adapter.command({ type: "arm", binding, target: { cutAtMediaTimeSec: 9, resumeAtMediaTimeSec: 10 } });
    // No metadata yet: the park waits for it.
    expect(b.seeks).toEqual([]);
    b.loadMetadata();
    expect(b.seeks).toEqual([10]);
    expect(b.paused).toBe(true);
    // The same target again does not seek again.
    adapter.command({ type: "arm", binding, target: { cutAtMediaTimeSec: 9, resumeAtMediaTimeSec: 10 } });
    expect(b.seeks).toEqual([10]);
  });

  test("the cut tick swaps decks at once, plays the standby, pauses the old deck and reports the hand-off", async () => {
    const { adapter, a, b, events } = await playingTowardCut();
    b.settleSeek();
    a.advance(1.9, false);
    // 8.9 s is not yet within one display interval of the 9 s cut.
    expect(adapter.tick(0)).toBe(8.9);
    expect(events).toEqual([]);
    a.advance(0.095, false);
    const mediaTime = adapter.tick(16);
    expect(b.visible).toBe(true);
    expect(a.visible).toBe(false);
    expect(b.paused).toBe(false);
    expect(a.paused).toBe(true);
    expect(mediaTime).toBe(10);
    expect(events).toEqual([
      { type: "played", binding },
      { type: "handoff", binding, mediaTimeSec: 10 },
    ]);
    // No seek ever reached the playing deck.
    expect(a.seeks).toEqual([7]);
    // Only the new active deck reports from now on.
    events.length = 0;
    a.advance(1);
    b.advance(0.5);
    expect(events).toEqual([{ type: "time", binding, mediaTimeSec: 10.5 }]);
  });

  // A cut "Like," was heard after Apply on AirPods: the hand-off ran on the cut's frame, but the speaker was 0.2 s
  // behind the media clock, so the removed word had already been sent.
  test("the active deck goes silent once the audio on its way to the speaker reaches the cut", async () => {
    const { adapter, a, b, events } = await playingTowardCut(headphones(0.2));
    b.settleSeek();
    a.advance(1.7, false);
    adapter.tick(0);
    expect(a.muted).toBe(false);
    a.advance(0.12, false);
    adapter.tick(16);
    // 8.82 s heard: 9 s, the cut, is already on its way. The picture keeps playing to the cut.
    expect(a.muted).toBe(true);
    expect(a.paused).toBe(false);
    expect(events).toEqual([]);
    a.advance(0.175, false);
    adapter.tick(32);
    expect(events.map((event) => event.type)).toEqual(["played", "handoff"]);
    expect(b.muted).toBe(false);
    expect(b.volume).toBe(0.8);
  });

  test("a seek away from the cut, or a moved cut, brings the sound back", async () => {
    const { adapter, a } = await playingTowardCut(headphones(0.2));
    a.advance(1.85, false);
    adapter.tick(0);
    expect(a.muted).toBe(true);
    adapter.command({ type: "seek", binding, mediaTimeSec: 3 });
    expect(a.muted).toBe(false);
    a.currentTime = 8.85;
    adapter.tick(16);
    expect(a.muted).toBe(true);
    adapter.command({ type: "arm", binding, target: { cutAtMediaTimeSec: 12, resumeAtMediaTimeSec: 13 } });
    expect(a.muted).toBe(false);
  });

  test("the person's own mute stays on, and without a known latency nothing is silenced", async () => {
    const quiet = await playingTowardCut(headphones(0));
    quiet.a.advance(1.95, false);
    quiet.adapter.tick(0);
    expect(quiet.a.muted).toBe(false);
    const muted = await playingTowardCut(headphones(0.2));
    muted.adapter.command({ type: "set-audio", binding, muted: true, volume: 0.8 });
    muted.a.advance(0.5, false);
    muted.adapter.tick(0);
    expect(muted.a.muted).toBe(true);
  });

  test("a standby still seeking holds the active deck on its last kept frame and hands off on seeked", async () => {
    const { adapter, a, b, events } = await playingTowardCut();
    a.advance(1.99, false);
    adapter.tick(0);
    expect(a.paused).toBe(true);
    expect(b.visible).toBe(false);
    // The hold's pause is not a user pause.
    expect(events).toEqual([]);
    b.settleSeek();
    expect(b.visible).toBe(true);
    expect(b.paused).toBe(false);
    expect(events.map((event) => event.type)).toEqual(["played", "handoff"]);
  });

  test("a standby that fails to load degrades to a seek of the active deck in place", async () => {
    const { adapter, a, b, events } = await playingTowardCut();
    b.fail();
    a.advance(1.99, false);
    adapter.tick(0);
    expect(a.seeks.at(-1)).toBe(10);
    expect(a.paused).toBe(false);
    expect(a.visible).toBe(true);
    expect(events).toEqual([{ type: "handoff", binding, mediaTimeSec: 10 }]);
  });

  test("a standby error during a hold releases it the same way", async () => {
    const { adapter, a, b, events } = await playingTowardCut();
    a.advance(1.99, false);
    adapter.tick(0);
    expect(a.paused).toBe(true);
    b.fail();
    expect(a.seeks.at(-1)).toBe(10);
    expect(a.paused).toBe(false);
    expect(events).toEqual([{ type: "played", binding }, { type: "handoff", binding, mediaTimeSec: 10 }]);
  });

  test("a hidden tab's media time update still crosses the cut", async () => {
    const { a, b, events } = await playingTowardCut();
    b.settleSeek();
    a.advance(1.99);
    expect(b.visible).toBe(true);
    expect(events.map((event) => event.type)).toEqual(["time", "played", "handoff"]);
  });

  test("a user seek during a hold releases it and resumes the active deck", async () => {
    const { adapter, a } = await playingTowardCut();
    a.advance(1.99, false);
    adapter.tick(0);
    expect(a.paused).toBe(true);
    adapter.command({ type: "seek", binding, mediaTimeSec: 3 });
    expect(a.seeks.at(-1)).toBe(3);
    expect(a.paused).toBe(false);
  });

  test("primes the standby inside the play gesture once, muted, and restores its audio", async () => {
    const { adapter, a, b } = setup();
    load(adapter);
    a.loadMetadata();
    b.loadMetadata();
    adapter.command({ type: "play", binding });
    expect(b.playCount).toBe(1);
    expect(b.pauseCount).toBe(1);
    expect(b.paused).toBe(true);
    expect(b.muted).toBe(false);
    expect(b.volume).toBe(0.8);
    adapter.command({ type: "pause", binding });
    adapter.command({ type: "play", binding });
    expect(b.playCount).toBe(1);
  });

  test("between presented frames the display time stays inside the presented frame", () => {
    const adapter = createBrowserStudioMediaAdapter();
    const a = Object.assign(new FakeVideoElement(), {
      callbacks: [] as ((now: number, metadata: { mediaTime: number }) => void)[],
      requestVideoFrameCallback(callback: (now: number, metadata: { mediaTime: number }) => void) {
        this.callbacks.push(callback);
        return this.callbacks.length;
      },
      cancelVideoFrameCallback() {},
    });
    const events: StudioMediaEvent[] = [];
    adapter.subscribe((event) => events.push(event));
    adapter.attachDeck(0, a as unknown as HTMLVideoElement);
    load(adapter, { mediaTimeSec: 1 });
    a.loadMetadata();
    a.settleSeek();
    const present = (mediaTime: number) => a.callbacks.at(-1)?.(0, { mediaTime });
    present(1);
    present(1 + 1 / 30);
    expect(events.at(-1)).toEqual({ type: "time", binding, mediaTimeSec: 1 + 1 / 30 });
    a.paused = false;
    a.advance(0.01 + 1 / 30, false);
    expect(adapter.tick(0)).toBeCloseTo(1.01 + 1 / 30, 9);
    // The element's clock ran past the next frame boundary before that frame was presented.
    a.advance(0.05, false);
    const held = adapter.tick(16);
    expect(held).toBeLessThan(1 + 2 / 30);
    expect(held).toBeGreaterThan(1 + 2 / 30 - 1e-5);
  });

  test("the frame on screen is the presented frame while the display time runs ahead of it, currentTime before one", () => {
    const adapter = createBrowserStudioMediaAdapter();
    const a = Object.assign(new FakeVideoElement(), {
      callbacks: [] as ((now: number, metadata: { mediaTime: number }) => void)[],
      requestVideoFrameCallback(callback: (now: number, metadata: { mediaTime: number }) => void) {
        this.callbacks.push(callback);
        return this.callbacks.length;
      },
      cancelVideoFrameCallback() {},
    });
    adapter.attachDeck(0, a as unknown as HTMLVideoElement);
    expect(adapter.presentedFrameMediaTime()).toBeNull();
    load(adapter, { mediaTimeSec: 1 });
    a.loadMetadata();
    a.settleSeek();
    // No frame presented yet: the element's time.
    expect(adapter.presentedFrameMediaTime()).toBe(1);
    a.callbacks.at(-1)?.(0, { mediaTime: 1 });
    a.callbacks.at(-1)?.(0, { mediaTime: 1 + 1 / 30 });
    a.paused = false;
    a.advance(0.02 + 1 / 30, false);
    const display = adapter.tick(0)!;
    expect(display).toBeGreaterThan(1 + 1 / 30);
    expect(adapter.presentedFrameMediaTime()).toBe(1 + 1 / 30);
    // A seek forgets the presented frame until the next one arrives.
    adapter.command({ type: "seek", binding, mediaTimeSec: 4 });
    expect(adapter.presentedFrameMediaTime()).toBe(4);
  });

  test("detaching decks pauses playback and clears sources before a deferred unload", async () => {
    const { adapter, a, b } = await playingTowardCut();
    expect(a.paused).toBe(false);
    expect(a.src).not.toBe("");
    expect(b.src).not.toBe("");

    adapter.attachDeck(0, null);
    adapter.attachDeck(1, null);

    expect(a.paused).toBe(true);
    expect(a.src).toBe("");
    expect(b.paused).toBe(true);
    expect(b.src).toBe("");
  });

  test("first incoming rVFC after hand-off keeps frame cadence and never rewinds display time", async () => {
    const adapter = createBrowserStudioMediaAdapter();
    const withRvfc = (el: FakeVideoElement) =>
      Object.assign(el, {
        callbacks: [] as ((now: number, metadata: { mediaTime: number }) => void)[],
        requestVideoFrameCallback(callback: (now: number, metadata: { mediaTime: number }) => void) {
          this.callbacks.push(callback);
          return this.callbacks.length;
        },
        cancelVideoFrameCallback() {},
      });
    const a = withRvfc(new FakeVideoElement());
    const b = withRvfc(new FakeVideoElement());
    adapter.attachDeck(0, a as unknown as HTMLVideoElement);
    adapter.attachDeck(1, b as unknown as HTMLVideoElement);
    load(adapter, { mediaTimeSec: 7 });
    a.loadMetadata();
    a.settleSeek();
    b.loadMetadata();
    adapter.command({ type: "arm", binding, target: { cutAtMediaTimeSec: 9, resumeAtMediaTimeSec: 10.028333 } });
    b.settleSeek();
    adapter.command({ type: "play", binding });
    await Promise.resolve();

    // Establish 30 fps cadence on outgoing deck A.
    a.callbacks.at(-1)?.(0, { mediaTime: 8.9 });
    a.callbacks.at(-1)?.(33, { mediaTime: 8.9 + 1 / 30 });
    a.advance(1.99, false);
    const atCut = adapter.tick(16);
    expect(atCut).toBeCloseTo(10.028333, 6);
    expect(b.visible).toBe(true);

    // Advance 25 ms before the first incoming rVFC arrives at 10.033333 (5 ms above resumeAt).
    b.advance(0.025, false);
    const beforeRvfc = adapter.tick(32);
    expect(beforeRvfc).toBeCloseTo(10.053333, 6);

    b.callbacks.at(-1)?.(35, { mediaTime: 10.033333 });
    const afterRvfc = adapter.tick(48);
    expect(afterRvfc).toBeGreaterThanOrEqual(beforeRvfc);
    // Cadence must remain 30 fps (~33.3 ms), not collapse to 5 ms.
    b.advance(0.01, false);
    const nextTick = adapter.tick(64);
    expect(nextTick).toBeCloseTo(10.063333, 6);
  });

  test("rejected standby play at hand-off recovers through the outgoing deck without pausing the clip", async () => {
    const { adapter, a, b, events } = await playingTowardCut();
    b.settleSeek();
    b.failPlay = true;
    a.advance(1.99, false);
    adapter.tick(0);
    // Simulate session re-arming a later cut synchronously on handoff.
    adapter.command({ type: "arm", binding, target: { cutAtMediaTimeSec: 14, resumeAtMediaTimeSec: 15 } });
    await Promise.resolve();
    await Promise.resolve();

    expect(a.visible).toBe(true);
    expect(b.visible).toBe(false);
    expect(a.paused).toBe(false);
    expect(a.seeks.at(-1)).toBe(10);
    expect(events.some((event) => event.type === "paused")).toBe(false);
  });

  test("rejected standby play does not restart playback if the user paused in between", async () => {
    const { adapter, a, b, events } = await playingTowardCut();
    b.settleSeek();
    b.failPlay = true;
    a.advance(1.99, false);
    adapter.tick(0);
    adapter.command({ type: "pause", binding });
    events.length = 0;
    await Promise.resolve();
    await Promise.resolve();

    expect(a.paused).toBe(true);
    expect(b.paused).toBe(true);
    expect(events).toEqual([]);
  });

  test("after hand-off while playing, activeVideoFrameKey falls back to currentTime until the first incoming rVFC arrives", async () => {
    const adapter = createBrowserStudioMediaAdapter();
    const withRvfc = (el: FakeVideoElement) =>
      Object.assign(el, {
        callbacks: [] as ((now: number, metadata: { mediaTime: number }) => void)[],
        requestVideoFrameCallback(callback: (now: number, metadata: { mediaTime: number }) => void) {
          this.callbacks.push(callback);
          return this.callbacks.length;
        },
        cancelVideoFrameCallback() {},
      });
    const a = withRvfc(new FakeVideoElement());
    const b = withRvfc(new FakeVideoElement());
    adapter.attachDeck(0, a as unknown as HTMLVideoElement);
    adapter.attachDeck(1, b as unknown as HTMLVideoElement);
    load(adapter, { mediaTimeSec: 7 });
    a.loadMetadata();
    a.settleSeek();
    b.loadMetadata();
    adapter.command({ type: "arm", binding, target: { cutAtMediaTimeSec: 9, resumeAtMediaTimeSec: 10 } });
    b.settleSeek();
    adapter.command({ type: "play", binding });
    await Promise.resolve();
    a.callbacks.at(-1)?.(0, { mediaTime: 8.9 });
    expect(adapter.activeVideoFrameKey()).toBeTypeOf("number");

    // Cross the cut: before deck B delivers its first rVFC, frameKey is undefined so WebGL uploads advancing currentTime.
    a.advance(1.99, false);
    adapter.tick(16);
    expect(b.visible).toBe(true);
    expect(adapter.activeVideoFrameKey()).toBeUndefined();

    // Once deck B delivers its first rVFC, frameKey returns to its monotonic serial for 60/120 Hz dedupe.
    b.callbacks.at(-1)?.(32, { mediaTime: 10.033 });
    expect(adapter.activeVideoFrameKey()).toBeTypeOf("number");
  });

  test("standby deck landing on a removed-range frame before resumeAt nudges forward one frame onto the first kept frame", () => {
    const adapter = createBrowserStudioMediaAdapter();
    const withRvfc = (el: FakeVideoElement) =>
      Object.assign(el, {
        callbacks: [] as ((now: number, metadata: { mediaTime: number }) => void)[],
        requestVideoFrameCallback(callback: (now: number, metadata: { mediaTime: number }) => void) {
          this.callbacks.push(callback);
          return this.callbacks.length;
        },
        cancelVideoFrameCallback() {},
      });
    const a = withRvfc(new FakeVideoElement());
    const b = withRvfc(new FakeVideoElement());
    adapter.attachDeck(0, a as unknown as HTMLVideoElement);
    adapter.attachDeck(1, b as unknown as HTMLVideoElement);
    load(adapter, { mediaTimeSec: 7 });
    a.loadMetadata();
    b.loadMetadata();
    adapter.command({ type: "arm", binding, target: { cutAtMediaTimeSec: 9, resumeAtMediaTimeSec: 5125.664 } });
    expect(b.seeks).toEqual([5125.664]);
    b.settleSeek();

    // Browser landed on PTS 5125.6535 inside the removed range [5125.434, 5125.664): adapter nudges forward 1 frame.
    b.callbacks.at(-1)?.(16, { mediaTime: 5125.6535 });
    expect(b.seeks).toHaveLength(2);
    expect(b.seeks[1]!).toBeGreaterThan(5125.68);
    expect(b.seeking).toBe(true);

    // Settling the nudge lands on the first kept frame (5125.6869 >= 5125.664) and does not nudge again.
    b.settleSeek();
    b.callbacks.at(-1)?.(32, { mediaTime: 5125.6869 });
    expect(b.seeks).toHaveLength(2);
  });
});
