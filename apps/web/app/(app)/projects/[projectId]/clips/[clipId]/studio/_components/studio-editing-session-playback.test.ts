import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPTION_PRESET,
  editorDocumentSchema,
  studioEditsSchema,
  type EditorDocument,
} from "@narriflow/validators";
import {
  baseEditedToComposite,
  compositeToBaseEdited,
  createStudioEditingSession,
  type StudioMediaAdapter,
  type StudioMediaCommand,
  type StudioMediaEvent,
  type StudioSessionDependencies,
} from "./studio-editing-session";
import { compositionSceneAt } from "./composition-preview-adapter";
import { createDisplayClock, type DisplayFrameScheduler } from "./playback-clock";
import { createBrowserStudioMediaAdapter } from "./studio-editing-session-media-browser";
import { FakeVideoElement } from "./studio-media-deck.fixture";

test("projects source lanes around an intro and a mid-roll scene", () => {
  const document = makeDocument();
  document.sceneBlocks = [
    { id: crypto.randomUUID(), schemaVersion: 1, anchorSec: 0, durationSec: 3, content: { kind: "color", color: "#111827" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null },
    { id: crypto.randomUUID(), schemaVersion: 1, anchorSec: 8, durationSec: 2, content: { kind: "color", color: "#1D4ED8" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null },
  ];
  expect(baseEditedToComposite(document, 0)).toBe(3);
  expect(baseEditedToComposite(document, 4)).toBe(7);
  expect(baseEditedToComposite(document, 5)).toBe(10);
  expect(compositeToBaseEdited(document, 1)).toBe(0);
  expect(compositeToBaseEdited(document, 8.5)).toBe(5);
  expect(compositeToBaseEdited(document, 12)).toBe(7);
});

function makeDocument(
  deletedRanges: Array<{ startSec: number; endSec: number }> = [],
): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 10,
    clipEndSec: 40,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse(undefined),
    brollUrl: null,
    deletedRanges,
  });
}

class InMemoryMediaAdapter implements StudioMediaAdapter {
  /** Every command but `arm`, which the standby deck tests read from `arms`. */
  readonly commands: StudioMediaCommand[] = [];
  readonly arms: Extract<StudioMediaCommand, { type: "arm" }>[] = [];
  private listener: ((event: StudioMediaEvent) => void) | null = null;

  subscribe(listener: (event: StudioMediaEvent) => void): () => void {
    this.listener = listener;
    return () => {
      if (this.listener === listener) this.listener = null;
    };
  }

  command(command: StudioMediaCommand): void {
    if (command.type === "arm") this.arms.push(structuredClone(command));
    else this.commands.push(structuredClone(command));
  }

  emit(event: StudioMediaEvent): void {
    this.listener?.(event);
  }
}

class ManualRuntime {
  nowMs = 0;
  private nextId = 1;
  private readonly timers = new Map<number, { callback: () => void; dueAt: number }>();

  now = () => this.nowMs;
  createId = () => "session";
  setTimeout = (callback: () => void, delayMs: number) => {
    const id = this.nextId;
    this.nextId += 1;
    this.timers.set(id, { callback, dueAt: this.nowMs + delayMs });
    return id;
  };
  clearTimeout = (id: number) => {
    this.timers.delete(id);
  };
  advance(ms: number) {
    this.nowMs += ms;
    for (;;) {
      const next = [...this.timers.entries()]
        .filter(([, timer]) => timer.dueAt <= this.nowMs)
        .sort((left, right) => left[1].dueAt - right[1].dueAt)[0];
      if (!next) return;
      this.timers.delete(next[0]);
      next[1].callback();
    }
  }
}

function makeSession(
  media: StudioMediaAdapter,
  ownership: "writer" | "reader" = "writer",
  runtime = new ManualRuntime(),
  document = makeDocument(),
  preview?: StudioSessionDependencies["preview"],
) {
  return createStudioEditingSession(
    {
      userId: "user",
      projectId: "project",
      clipId: "clip",
      cloudRevision: 1,
      document,
      segments: [],
      preview: {
        sourceUrl: "https://cdn.example.com/source.mp4",
        sourcePurged: false,
        proxy: {
          url: "https://cdn.example.com/proxy.mp4",
          startSec: 6,
          durationSec: 38,
          waveformPeaksUrl: null,
        },
        layoutEvidence: null,
      },
    },
    {
      drafts: {
        load: async () => null,
        write: async () => "written",
        remove: async () => "removed",
      },
      coordination: {
        start: async () => ({ kind: ownership, generation: 1 }),
        takeOver: async () => ({ kind: "acquired", generation: 2, forced: false }),
        close: () => undefined,
      },
      cloud: {
        loadHead: async () => ({ revision: 1, document }),
      },
      runtime,
      media,
      preview,
    },
  );
}

function insertedSceneDocument(): EditorDocument {
  const document = makeDocument();
  document.sceneBlocks = [{
    id: "8b16c1ce-6aaa-4fe0-88f2-6528a9193df1",
    schemaVersion: 1,
    anchorSec: 4.414,
    durationSec: 3,
    content: { kind: "text", text: "Timing verification", color: "#FFFFFF", fontFamily: "Archivo", fontAsset: null, backgroundColor: "#111827" },
    motion: { entrance: "fade", exit: "fade", durationSec: 0.5 },
    templateSnapshot: null,
  }];
  return document;
}

describe("StudioEditingSession playback seam", () => {
  test("Retry refreshes an eligible proxy grant without resetting edits, history or the playhead", async () => {
    const media = new InMemoryMediaAdapter();
    let reads = 0;
    const session = makeSession(media, "writer", new ManualRuntime(), makeDocument(), {
      fetchProxyStatus: async () => {
        reads++;
        return { previewUrl: "https://cdn.example.com/proxy-fresh.mp4", previewStartSec: 6, previewDurationSec: 38, waveformPeaksUrl: null };
      },
    });
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    session.dispatch({ type: "document.edit", action: { type: "setStudioEdits", studioEdits: { ...makeDocument().studioEdits, sourceAudio: { muted: false, volume: 60 } } } });
    session.dispatch({ type: "playback.seek", editedTimeSec: 7 });
    session.dispatch({ type: "playback.play" });
    const before = session.getSnapshot();
    expect(await session.perform({ type: "reload-playback" })).toEqual({ kind: "playback-reloaded", outcome: "refreshed" });
    expect(reads).toBe(1);
    expect(media.commands.at(-1)).toMatchObject({ type: "load", url: "https://cdn.example.com/proxy-fresh.mp4", mediaTimeSec: 11, playing: true });
    expect(session.getSnapshot().document).toEqual(before.document);
    expect(session.getSnapshot().history).toEqual(before.history);
    expect(session.getSnapshot().playback.editedTimeSec).toBe(7);
    expect(session.getSnapshot().playback.state).toBe(before.playback.state);
  });

  test("Retry refreshes the selected original source without changing the unsaved trim", async () => {
    const media = new InMemoryMediaAdapter();
    let reads = 0;
    const session = makeSession(media, "writer", new ManualRuntime(), makeDocument(), {
      fetchSourceUrl: async () => { reads++; return { url: "https://cdn.example.com/source-fresh.mp4" }; },
      fetchProxyStatus: async () => { throw Error("Source retry must not switch to the stored proxy"); },
    });
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    await session.perform({ type: "trim", startSec: 12, endSec: 46, transcriptSlice: [], segments: [] });
    session.dispatch({ type: "playback.seek", editedTimeSec: 4 });
    const before = session.getSnapshot();
    expect(before.preview.activeAsset.kind).toBe("source");
    expect(await session.perform({ type: "reload-playback" })).toEqual({ kind: "playback-reloaded", outcome: "refreshed" });
    expect(reads).toBe(1);
    expect(media.commands.at(-1)).toMatchObject({ type: "load", url: "https://cdn.example.com/source-fresh.mp4", mediaTimeSec: 16 });
    expect(session.getSnapshot().document).toEqual(before.document);
    expect(session.getSnapshot().history).toEqual(before.history);
    expect(session.getSnapshot().playback.editedTimeSec).toBe(4);
  });

  for (const change of ["trim", "close", "trim-undo"] as const) {
    test(`a pending playback grant cannot replace the active asset after ${change}`, async () => {
      const media = new InMemoryMediaAdapter();
      let resolve!: (value: { previewUrl: string; previewStartSec: number; previewDurationSec: number; waveformPeaksUrl: null }) => void;
      const pending = new Promise<Parameters<typeof resolve>[0]>(done => { resolve = done; });
      const session = makeSession(media, "writer", new ManualRuntime(), makeDocument(), { fetchProxyStatus: () => pending });
      while (session.getSnapshot().status !== "ready") await Promise.resolve();
      const retry = session.perform({ type: "reload-playback" });
      if (change === "trim" || change === "trim-undo") await session.perform({ type: "trim", startSec: 12, endSec: 46, transcriptSlice: [], segments: [] });
      if (change === "trim-undo") session.dispatch({ type: "history.undo" });
      if (change === "close") await session.perform({ type: "close", reason: "unmount" });
      const commands = media.commands.length;
      resolve({ previewUrl: "https://cdn.example.com/obsolete.mp4", previewStartSec: 6, previewDurationSec: 38, waveformPeaksUrl: null });
      expect(await retry).toEqual({ kind: "playback-reloaded", outcome: "superseded" });
      expect(media.commands).toHaveLength(commands);
      expect(session.getSnapshot().preview.activeAsset.url).not.toBe("https://cdn.example.com/obsolete.mp4");
    });
  }

  test("a pending source grant cannot replace the proxy selected by undo", async () => {
    const media = new InMemoryMediaAdapter();
    let resolve!: (value: { url: string }) => void;
    const pending = new Promise<Parameters<typeof resolve>[0]>(done => { resolve = done; });
    const session = makeSession(media, "writer", new ManualRuntime(), makeDocument(), { fetchSourceUrl: () => pending });
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    await session.perform({ type: "trim", startSec: 12, endSec: 46, transcriptSlice: [], segments: [] });
    expect(session.getSnapshot().preview.activeAsset.kind).toBe("source");
    const retry = session.perform({ type: "reload-playback" });
    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().preview.activeAsset.kind).toBe("proxy");
    const commands = media.commands.length;
    resolve({ url: "https://cdn.example.com/obsolete-source.mp4" });
    expect(await retry).toEqual({ kind: "playback-reloaded", outcome: "superseded" });
    expect(media.commands).toHaveLength(commands);
    expect(session.getSnapshot().preview.activeAsset.kind).toBe("proxy");
  });

  test("failed or missing proxy grants remain failed without reloading an expired URL or selecting source", async () => {
    for (const unavailable of [false, true]) {
      const media = new InMemoryMediaAdapter();
      const session = makeSession(media, "writer", new ManualRuntime(), makeDocument(), { fetchProxyStatus: async () => {
        if (unavailable) throw Error("offline");
        return { previewUrl: null, previewStartSec: 0, previewDurationSec: null, waveformPeaksUrl: null };
      } });
      while (session.getSnapshot().status !== "ready") await Promise.resolve();
      const commands = media.commands.length;
      expect(await session.perform({ type: "reload-playback" })).toEqual({ kind: "playback-reloaded", outcome: "failed" });
      expect(media.commands).toHaveLength(commands);
      expect(session.getSnapshot().preview.activeAsset).toMatchObject({ kind: "proxy", url: "https://cdn.example.com/proxy.mp4" });
    }
  });

  test("a missing original source grant cannot reuse the old source or select a proxy", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media, "writer", new ManualRuntime(), makeDocument(), { fetchSourceUrl: async () => ({ url: null }) });
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    await session.perform({ type: "trim", startSec: 12, endSec: 46, transcriptSlice: [], segments: [] });
    const commands = media.commands.length;
    expect(await session.perform({ type: "reload-playback" })).toEqual({ kind: "playback-reloaded", outcome: "failed" });
    expect(media.commands).toHaveLength(commands);
    expect(session.getSnapshot().preview.activeAsset).toMatchObject({ kind: "source", url: "https://cdn.example.com/source.mp4" });
  });

  test("a slower earlier retry cannot overwrite the latest refreshed grant", async () => {
    const media = new InMemoryMediaAdapter();
    type Status = { previewUrl: string; previewStartSec: number; previewDurationSec: number; waveformPeaksUrl: null };
    const replies: Array<(status: Status) => void> = [];
    const session = makeSession(media, "writer", new ManualRuntime(), makeDocument(), {
      fetchProxyStatus: () => new Promise<Status>(resolve => { replies.push(resolve); }),
    });
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const first = session.perform({ type: "reload-playback" }), second = session.perform({ type: "reload-playback" });
    replies[1]!({ previewUrl: "https://cdn.example.com/latest.mp4", previewStartSec: 6, previewDurationSec: 38, waveformPeaksUrl: null });
    expect(await second).toEqual({ kind: "playback-reloaded", outcome: "refreshed" });
    const commands = media.commands.length;
    replies[0]!({ previewUrl: "https://cdn.example.com/obsolete.mp4", previewStartSec: 6, previewDurationSec: 38, waveformPeaksUrl: null });
    expect(await first).toEqual({ kind: "playback-reloaded", outcome: "superseded" });
    expect(media.commands).toHaveLength(commands);
    expect(session.getSnapshot().preview.activeAsset.url).toBe("https://cdn.example.com/latest.mp4");
  });
  test("applies the planner-owned output envelope through the session audio command", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const binding = session.getSnapshot().playback.mediaBinding;

    expect(
      session.dispatch({
        type: "preview.set-source-audio-envelope",
        gain: 0.25,
      }),
    ).toEqual({ accepted: true });
    expect(media.commands.at(-1)).toEqual({
      type: "set-audio",
      binding,
      muted: false,
      volume: 0.25,
    });

    session.dispatch({
      type: "document.edit",
      action: {
        type: "setStudioEdits",
        studioEdits: {
          ...makeDocument().studioEdits,
          sourceAudio: { muted: false, volume: 60 },
        },
      },
    });
    expect(media.commands.at(-1)).toEqual({
      type: "set-audio",
      binding,
      muted: false,
      volume: 0.15,
    });
  });

  test("preserves a kept source frame across a cut and undo", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const binding = session.getSnapshot().playback.mediaBinding;

    session.dispatch({ type: "playback.seek", editedTimeSec: 15 });
    expect(session.getSnapshot().playback.editedTimeSec).toBe(15);
    expect(media.commands.at(-1)).toEqual({
      type: "seek",
      binding,
      mediaTimeSec: 19,
    });

    session.dispatch({
      type: "document.edit",
      action: { type: "deleteRange", range: { startSec: 12, endSec: 14 } },
    });
    expect(session.getSnapshot().playback.editedTimeSec).toBe(13);
    expect(media.commands.at(-1)).toEqual({
      type: "seek",
      binding,
      mediaTimeSec: 19,
    });

    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().playback.editedTimeSec).toBe(15);
    expect(media.commands.at(-1)).toEqual({
      type: "seek",
      binding,
      mediaTimeSec: 19,
    });

    session.dispatch({ type: "history.redo" });
    expect(session.getSnapshot().playback.editedTimeSec).toBe(13);
    expect(media.commands.at(-1)).toEqual({
      type: "seek",
      binding,
      mediaTimeSec: 19,
    });
  });

  test("moves a deleted current frame to the next kept frame", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const binding = session.getSnapshot().playback.mediaBinding;

    session.dispatch({ type: "playback.seek", editedTimeSec: 15 });
    session.dispatch({
      type: "document.edit",
      action: { type: "deleteRange", range: { startSec: 24, endSec: 27 } },
    });

    expect(session.getSnapshot().playback.editedTimeSec).toBe(14);
    expect(media.commands.at(-1)).toEqual({
      type: "seek",
      binding,
      mediaTimeSec: 21,
    });
  });

  test("moves a deleted current frame to the last kept frame when none follows", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const binding = session.getSnapshot().playback.mediaBinding;

    session.dispatch({ type: "playback.seek", editedTimeSec: 25 });
    session.dispatch({ type: "playback.play" });
    const commandsBeforeCut = media.commands.length;
    session.dispatch({
      type: "document.edit",
      action: { type: "deleteRange", range: { startSec: 30, endSec: 40 } },
    });

    expect(session.getSnapshot().playback).toMatchObject({
      editedTimeSec: 20,
      state: "paused",
    });
    expect(media.commands.slice(commandsBeforeCut)).toEqual([
      { type: "pause", binding },
      { type: "seek", binding, mediaTimeSec: 23.999 },
    ]);
  });

  test("preserves play state and rate when proxy playback swaps to source", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();

    session.dispatch({ type: "playback.seek", editedTimeSec: 15 });
    session.dispatch({ type: "playback.set-rate", rate: 1.5 });
    session.dispatch({ type: "playback.play" });
    session.perform({
      type: "trim",
      startSec: 12,
      endSec: 46,
      transcriptSlice: [],
      segments: [],
    });

    expect(session.getSnapshot().preview.activeAsset.kind).toBe("source");
    expect(session.getSnapshot().playback).toMatchObject({
      editedTimeSec: 13,
      state: "playing",
      rate: 1.5,
    });
    expect(media.commands.at(-1)).toEqual({
      type: "load",
      binding: session.getSnapshot().playback.mediaBinding,
      url: "https://cdn.example.com/source.mp4",
      mediaTimeSec: 25,
      rate: 1.5,
      playing: true,
      muted: false,
      volume: 1,
    });

    session.dispatch({ type: "history.undo" });
    expect(session.getSnapshot().preview.activeAsset.kind).toBe("proxy");
    expect(media.commands.at(-1)).toEqual({
      type: "load",
      binding: session.getSnapshot().playback.mediaBinding,
      url: "https://cdn.example.com/proxy.mp4",
      mediaTimeSec: 19,
      rate: 1.5,
      playing: true,
      muted: false,
      volume: 1,
    });
  });

  test("a paused seek keeps its instant when the frame on screen starts before it", async () => {
    // Live check 2026-12-05: seeking a scene's first instant settled on the frame before it, so the
    // Studio showed the previous scene's layout and Background look.
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const binding = session.getSnapshot().playback.mediaBinding;
    session.dispatch({ type: "playback.seek", editedTimeSec: 7.049 });
    const seek = media.commands.at(-1);
    if (seek?.type !== "seek") throw new Error("expected a seek command");
    media.emit({ type: "seeked", binding, mediaTimeSec: seek.mediaTimeSec });
    media.emit({ type: "time", binding, mediaTimeSec: seek.mediaTimeSec - 0.0157 });
    expect(session.getSnapshot().playback).toMatchObject({ editedTimeSec: 7.049, state: "paused" });

    session.dispatch({ type: "playback.play" });
    media.emit({ type: "time", binding, mediaTimeSec: seek.mediaTimeSec + 0.5 });
    expect(session.getSnapshot().playback.editedTimeSec).toBeCloseTo(7.549, 6);
  });

  test("playing to the end parks the playhead there, though the element reports pause first", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const binding = session.getSnapshot().playback.mediaBinding;
    session.dispatch({ type: "playback.play" });
    media.emit({ type: "paused", binding });
    media.emit({ type: "ended", binding });
    const playback = session.getSnapshot().playback;
    expect(playback.editedTimeSec).toBe(playback.durationSec);
    expect(playback.state).toBe("paused");
  });

  test("a frame inside a deleted range never seeks: the clock stands on the next kept start", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    session.dispatch({
      type: "document.edit",
      action: { type: "deleteRange", range: { startSec: 20, endSec: 22 } },
    });
    session.dispatch({ type: "playback.play" });
    const binding = session.getSnapshot().playback.mediaBinding;
    const commandsBefore = media.commands.length;

    media.emit({ type: "time", binding, mediaTimeSec: 14.5 });
    media.emit({ type: "time", binding, mediaTimeSec: 14.5 });

    expect(session.getSnapshot().playback.editedTimeSec).toBe(10);
    expect(media.commands.slice(commandsBefore)).toEqual([]);
  });

  test("arms the standby on the next cut after load, seek and edit, in media seconds", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    // The proxy starts at source 6: no cut yet.
    expect(media.arms.at(-1)?.target).toBeNull();
    session.dispatch({
      type: "document.edit",
      action: { type: "deleteRange", range: { startSec: 20, endSec: 22 } },
    });
    const binding = session.getSnapshot().playback.mediaBinding;
    expect(media.arms.at(-1)).toEqual({ type: "arm", binding, target: { cutAtMediaTimeSec: 14, resumeAtMediaTimeSec: 16 } });
    session.dispatch({ type: "playback.seek", editedTimeSec: 15 });
    expect(media.arms.at(-1)?.target).toBeNull();
    session.dispatch({ type: "playback.seek", editedTimeSec: 1 });
    expect(media.arms.at(-1)?.target).toEqual({ cutAtMediaTimeSec: 14, resumeAtMediaTimeSec: 16 });
  });

  test("continuous playback pauses source media while an inserted scene owns the shared timeline", async () => {
    const media = new InMemoryMediaAdapter();
    const runtime = new ManualRuntime();
    const session = makeSession(media, "writer", runtime);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    session.dispatch({
      type: "document.edit",
      action: {
        type: "insertSceneBlock",
        scene: {
          schemaVersion: 1,
          id: "31ddc1dd-838c-4fed-a940-4cbed7a3974b",
          anchorSec: 5,
          durationSec: 2,
          content: { kind: "color", color: "#112233" },
          motion: { entrance: "fade", exit: "fade", durationSec: 0.5 },
          templateSnapshot: null,
        },
      },
    });
    const binding = session.getSnapshot().playback.mediaBinding;
    session.dispatch({ type: "playback.play" });
    const beforeCrossing = media.commands.length;

    media.emit({ type: "time", binding, mediaTimeSec: 9.1 });

    expect(session.getSnapshot().playback).toMatchObject({
      editedTimeSec: 5,
      durationSec: 32,
      state: "playing",
    });
    expect(media.commands.slice(beforeCrossing)).toEqual([
      { type: "pause", binding },
      { type: "seek", binding, mediaTimeSec: 9 },
    ]);

    runtime.advance(1_000);
    expect(session.getSnapshot().playback.editedTimeSec).toBe(6);
    runtime.advance(1_000);
    expect(session.getSnapshot().playback.editedTimeSec).toBe(7);
    expect(media.commands.slice(-2)).toEqual([
      { type: "seek", binding, mediaTimeSec: 9 },
      { type: "play", binding },
    ]);
  });

  for (const eventOrder of [
    ["seeked", "time", "time"],
    ["time", "seeked", "time"],
    ["time", "time", "seeked"],
  ] as const) {
    test(`explicit inserted Scene seek survives ${eventOrder.join("/ ")} and plays its complete duration`, async () => {
      const media = new InMemoryMediaAdapter();
      const runtime = new ManualRuntime();
      const session = makeSession(media, "writer", runtime, insertedSceneDocument());
      while (session.getSnapshot().status !== "ready") await Promise.resolve();
      const binding = session.getSnapshot().playback.mediaBinding;
      const anchorSec = 4.414;
      const mediaAnchorSec = 8.414;
      session.dispatch({ type: "playback.seek", editedTimeSec: anchorSec });
      for (const type of eventOrder) {
        media.emit({ type, binding, mediaTimeSec: mediaAnchorSec });
        expect(session.getSnapshot().playback).toMatchObject({ editedTimeSec: anchorSec, state: "paused" });
      }
      const beforePlay = media.commands.length;
      session.dispatch({ type: "playback.play" });
      expect(media.commands.slice(beforePlay)).toEqual([
        { type: "pause", binding },
        { type: "seek", binding, mediaTimeSec: mediaAnchorSec },
      ]);
      // Valid old source events cannot replace the inserted Scene's clock.
      media.emit({ type: "seeked", binding, mediaTimeSec: mediaAnchorSec });
      media.emit({ type: "time", binding, mediaTimeSec: mediaAnchorSec + 0.03 });
      runtime.advance(1_000);
      expect(session.getSnapshot().playback.editedTimeSec).toBe(anchorSec + 1);
      runtime.advance(1_000);
      expect(session.getSnapshot().playback.editedTimeSec).toBe(anchorSec + 2);
      expect(media.commands.slice(beforePlay).some((command) => command.type === "play")).toBe(false);
      runtime.advance(1_000);
      expect(session.getSnapshot().playback.editedTimeSec).toBe(anchorSec + 3);
      expect(media.commands.slice(-2)).toEqual([
        { type: "seek", binding, mediaTimeSec: mediaAnchorSec },
        { type: "play", binding },
      ]);
      media.emit({ type: "seeked", binding, mediaTimeSec: mediaAnchorSec });
      media.emit({ type: "time", binding, mediaTimeSec: mediaAnchorSec + 0.03 });
      expect(session.getSnapshot().playback.editedTimeSec).toBeCloseTo(anchorSec + 3.03, 6);
      expect(session.getSnapshot().playback.state).toBe("playing");
    });
  }

  test("playing immediately after an inserted seek cannot rewind on the first post-Scene source acknowledgment", async () => {
    const media = new InMemoryMediaAdapter();
    const runtime = new ManualRuntime();
    const session = makeSession(media, "writer", runtime, insertedSceneDocument());
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const binding = session.getSnapshot().playback.mediaBinding;
    session.dispatch({ type: "playback.seek", editedTimeSec: 4.414 });
    // No source event consumed the requested composite seek before Play.
    session.dispatch({ type: "playback.play" });
    runtime.advance(3_000);
    media.emit({ type: "seeked", binding, mediaTimeSec: 8.414 });
    expect(session.getSnapshot().playback.editedTimeSec).toBeCloseTo(7.414, 6);
  });

  test("paused inserted Scene interiors survive source samples and resume from their composite position", async () => {
    const media = new InMemoryMediaAdapter();
    const runtime = new ManualRuntime();
    const session = makeSession(media, "writer", runtime, insertedSceneDocument());
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const binding = session.getSnapshot().playback.mediaBinding;
    session.dispatch({ type: "playback.seek", editedTimeSec: 4.414 });
    session.dispatch({ type: "playback.play" });
    runtime.advance(1_000);
    session.dispatch({ type: "playback.pause" });
    media.emit({ type: "seeked", binding, mediaTimeSec: 8.414 });
    media.emit({ type: "time", binding, mediaTimeSec: 8.444 });
    runtime.advance(5_000);
    expect(session.getSnapshot().playback).toMatchObject({ editedTimeSec: 5.414, state: "paused" });
    session.dispatch({ type: "playback.play" });
    runtime.advance(1_000);
    expect(session.getSnapshot().playback.editedTimeSec).toBe(6.414);
    runtime.advance(1_000);
    expect(session.getSnapshot().playback.editedTimeSec).toBe(7.414);
    expect(media.commands.at(-1)?.type).toBe("play");
  });

  test("seeking into an inserted Scene during source playback hands off to the composite clock", async () => {
    const media = new InMemoryMediaAdapter();
    const runtime = new ManualRuntime();
    const session = makeSession(media, "writer", runtime, insertedSceneDocument());
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const binding = session.getSnapshot().playback.mediaBinding;
    session.dispatch({ type: "playback.play" });
    const beforeSeek = media.commands.length;
    session.dispatch({ type: "playback.seek", editedTimeSec: 5.414 });
    expect(media.commands.slice(beforeSeek)).toEqual([
      { type: "pause", binding },
      { type: "seek", binding, mediaTimeSec: 8.414 },
    ]);
    media.emit({ type: "seeked", binding, mediaTimeSec: 8.414 });
    media.emit({ type: "time", binding, mediaTimeSec: 8.444 });
    runtime.advance(1_000);
    expect(session.getSnapshot().playback.editedTimeSec).toBe(6.414);
    runtime.advance(1_000);
    expect(session.getSnapshot().playback).toMatchObject({ editedTimeSec: 7.414, state: "playing" });
    expect(media.commands.at(-1)?.type).toBe("play");
  });

  for (const paused of [false, true]) {
    test(`seeking from an inserted Scene into source ${paused ? "keeps playback paused" : "resumes source playback"}`, async () => {
      const media = new InMemoryMediaAdapter();
      const runtime = new ManualRuntime();
      const session = makeSession(media, "writer", runtime, insertedSceneDocument());
      while (session.getSnapshot().status !== "ready") await Promise.resolve();
      const binding = session.getSnapshot().playback.mediaBinding;
      session.dispatch({ type: "playback.play" });
      session.dispatch({ type: "playback.seek", editedTimeSec: 5.414 });
      runtime.advance(1_000);
      if (paused) session.dispatch({ type: "playback.pause" });
      const beforeSeek = media.commands.length;
      session.dispatch({ type: "playback.seek", editedTimeSec: 10 });
      expect(media.commands.slice(beforeSeek)).toEqual([
        { type: "seek", binding, mediaTimeSec: 11 },
        ...(paused ? [] : [{ type: "play" as const, binding }]),
      ]);
      media.emit({ type: "seeked", binding, mediaTimeSec: 11 });
      runtime.advance(5_000);
      expect(session.getSnapshot().playback).toMatchObject({ editedTimeSec: 10, state: paused ? "paused" : "playing" });
      if (!paused) {
        media.emit({ type: "time", binding, mediaTimeSec: 11.5 });
        expect(session.getSnapshot().playback.editedTimeSec).toBe(10.5);
      }
    });
  }

  for (const endEvent of ["time", "ended"] as const) {
    test(`source ${endEvent} hands playback to an inserted End Scene before parking`, async () => {
      const media = new InMemoryMediaAdapter();
      const runtime = new ManualRuntime();
      const document = insertedSceneDocument();
      document.sceneBlocks[0]!.anchorSec = 30;
      const session = makeSession(media, "writer", runtime, document);
      while (session.getSnapshot().status !== "ready") await Promise.resolve();
      const binding = session.getSnapshot().playback.mediaBinding;
      session.dispatch({ type: "playback.play" });
      media.emit({ type: "time", binding, mediaTimeSec: 33 });
      const beforeEnd = media.commands.length;
      media.emit(endEvent === "time"
        ? { type: "time", binding, mediaTimeSec: 34 }
        : { type: "ended", binding });
      expect(session.getSnapshot().playback).toMatchObject({ editedTimeSec: 30, state: "playing", durationSec: 33 });
      expect(media.commands.slice(beforeEnd).map((command) => command.type)).toEqual(["pause", "seek"]);
      // A late source end event must not end the independent Scene clock.
      media.emit({ type: "ended", binding });
      runtime.advance(2_000);
      expect(session.getSnapshot().playback).toMatchObject({ editedTimeSec: 32, state: "playing" });
      runtime.advance(1_000);
      expect(session.getSnapshot().playback).toMatchObject({ editedTimeSec: 33, state: "paused" });
      expect(media.commands.slice(beforeEnd).some((command) => command.type === "play")).toBe(false);
    });
  }

  test("an End Scene after a tail cut holds the last kept source frame", async () => {
    const media = new InMemoryMediaAdapter();
    const runtime = new ManualRuntime();
    const document = makeDocument([{ startSec: 30, endSec: 40 }]);
    document.sceneBlocks = [{ ...insertedSceneDocument().sceneBlocks[0]!, anchorSec: 20 }];
    const session = makeSession(media, "writer", runtime, document);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const binding = session.getSnapshot().playback.mediaBinding;
    session.dispatch({ type: "playback.play" });
    media.emit({ type: "time", binding, mediaTimeSec: 23 });
    media.emit({ type: "time", binding, mediaTimeSec: 24 });
    expect(session.getSnapshot().playback).toMatchObject({ editedTimeSec: 20, state: "playing" });
    expect(media.commands.at(-1)).toEqual({ type: "seek", binding, mediaTimeSec: 23.999 });
    runtime.advance(3_000);
    expect(session.getSnapshot().playback).toMatchObject({ editedTimeSec: 23, state: "paused" });
    expect(media.commands.at(-1)).toEqual({ type: "seek", binding, mediaTimeSec: 23.999 });
  });

  test("parks on the last kept frame when playback reaches a tail cut", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    session.dispatch({
      type: "document.edit",
      action: { type: "deleteRange", range: { startSec: 30, endSec: 40 } },
    });
    session.dispatch({ type: "playback.play" });
    const binding = session.getSnapshot().playback.mediaBinding;
    const commandsBefore = media.commands.length;

    media.emit({ type: "time", binding, mediaTimeSec: 24 });

    expect(session.getSnapshot().playback).toMatchObject({
      editedTimeSec: 20,
      state: "paused",
    });
    expect(media.commands.slice(commandsBefore)).toEqual([
      { type: "pause", binding },
      { type: "seek", binding, mediaTimeSec: 23.999 },
    ]);
  });

  test("seeking to the edited end parks inside the last kept frame", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    session.dispatch({
      type: "document.edit",
      action: { type: "deleteRange", range: { startSec: 30, endSec: 40 } },
    });
    const binding = session.getSnapshot().playback.mediaBinding;
    const commandsBefore = media.commands.length;

    session.dispatch({ type: "playback.seek", editedTimeSec: 20 });

    expect(session.getSnapshot().playback.editedTimeSec).toBe(20);
    expect(media.commands.slice(commandsBefore)).toEqual([
      { type: "seek", binding, mediaTimeSec: 23.999 },
    ]);
  });

  test("ignores late media events from a prior source binding", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const staleBinding = session.getSnapshot().playback.mediaBinding;
    session.dispatch({ type: "playback.seek", editedTimeSec: 15 });
    session.dispatch({ type: "playback.play" });
    await session.perform({
      type: "trim",
      startSec: 12,
      endSec: 46,
      transcriptSlice: [],
      segments: [],
    });
    const beforeLateEvent = session.getSnapshot();
    const commandsBefore = media.commands.length;

    media.emit({ type: "paused", binding: staleBinding });
    media.emit({ type: "time", binding: staleBinding, mediaTimeSec: 30 });

    expect(session.getSnapshot()).toBe(beforeLateEvent);
    expect(media.commands).toHaveLength(commandsBefore);
  });

  test("lets a read-only session play and seek", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media, "reader");
    while (session.getSnapshot().status !== "ready") await Promise.resolve();

    expect(session.getSnapshot().capabilities.mutate).toBe(false);
    expect(
      session.dispatch({ type: "playback.seek", editedTimeSec: 5 }),
    ).toEqual({ accepted: true });
    expect(session.dispatch({ type: "playback.play" })).toEqual({
      accepted: true,
    });
    expect(session.getSnapshot().playback).toMatchObject({
      editedTimeSec: 5,
      state: "playing",
    });
  });

  test("ignores media events after the session generation closes", async () => {
    const media = new InMemoryMediaAdapter();
    const session = makeSession(media);
    while (session.getSnapshot().status !== "ready") await Promise.resolve();
    const staleBinding = session.getSnapshot().playback.mediaBinding;

    await session.perform({ type: "close", reason: "navigation" });
    const closed = session.getSnapshot();
    media.emit({ type: "played", binding: staleBinding });
    media.emit({ type: "time", binding: staleBinding, mediaTimeSec: 20 });

    expect(session.getSnapshot()).toBe(closed);
    expect(closed.playback.state).toBe("paused");
  });
});

/** Animation frames the test runs one at a time. */
class ManualFrames implements DisplayFrameScheduler {
  private next = 1;
  private readonly pending = new Map<number, (nowMs: number) => void>();
  request = (callback: (nowMs: number) => void) => {
    const id = this.next;
    this.next += 1;
    this.pending.set(id, callback);
    return id;
  };
  cancel = (id: number) => {
    this.pending.delete(id);
  };
  get scheduled() {
    return this.pending.size;
  }
  run(nowMs: number) {
    const callbacks = [...this.pending.values()];
    this.pending.clear();
    for (const callback of callbacks) callback(nowMs);
  }
}

const DISPLAY_SEC = 1 / 60;

type FrameCallback = (now: number, metadata: { mediaTime: number }) => void;

/** A fake deck with `requestVideoFrameCallback`: `present` delivers a frame, as the browser does before its rAF. */
function withFrameCallbacks(element: FakeVideoElement) {
  return Object.assign(element, {
    callbacks: [] as FrameCallback[],
    requestVideoFrameCallback(callback: FrameCallback) {
      this.callbacks.push(callback);
      return this.callbacks.length;
    },
    cancelVideoFrameCallback() {},
    present(mediaTime: number) {
      this.callbacks.at(-1)?.(0, { mediaTime });
    },
  });
}

/**
 * The real session, the real two-deck browser adapter over fake `<video>` elements, and the display clock on manual
 * frames. The proxy starts at source 6 s, so media seconds are source seconds minus 6; the clip is source 10–40 s.
 */
async function decks(
  deletedRanges: Array<{ startSec: number; endSec: number }>,
  { frameCallbacks = false }: { frameCallbacks?: boolean } = {},
) {
  const adapter = createBrowserStudioMediaAdapter();
  const a = frameCallbacks ? withFrameCallbacks(new FakeVideoElement()) : new FakeVideoElement();
  const b = frameCallbacks ? withFrameCallbacks(new FakeVideoElement()) : new FakeVideoElement();
  adapter.attachDeck(0, a as unknown as HTMLVideoElement);
  adapter.attachDeck(1, b as unknown as HTMLVideoElement);
  const handoffs: number[] = [];
  // The adapter has one listener, the session's: record hand-offs on their way to it.
  const subscribe = adapter.subscribe.bind(adapter);
  adapter.subscribe = (listener) =>
    subscribe((event) => {
      if (event.type === "handoff") handoffs.push(event.mediaTimeSec);
      listener(event);
    });
  const session = makeSession(adapter, "writer", new ManualRuntime(), makeDocument(deletedRanges));
  while (session.getSnapshot().status !== "ready") await Promise.resolve();
  const frames = new ManualFrames();
  const display = createDisplayClock(session, adapter, frames);
  const stop = display.start();
  a.loadMetadata();
  a.settleSeek();
  b.loadMetadata();
  b.settleSeek();
  let now = 0;
  const displayed: number[] = [];
  /** Decks that took a seek while they stayed the active deck through a display frame. */
  const activeSeeks: number[] = [];
  const active = () => (a.visible ? a : b);
  const standby = () => (a.visible ? b : a);
  const view = {
    session,
    adapter,
    a,
    b,
    frames,
    display,
    displayed,
    activeSeeks,
    handoffs,
    active,
    standby,
    stop,
    seek(editedTimeSec: number) {
      session.dispatch({ type: "playback.seek", editedTimeSec });
      active().settleSeek();
      standby().settleSeek();
    },
    async play() {
      session.dispatch({ type: "playback.play" });
      await Promise.resolve();
    },
    /** Plays `seconds` of display frames; the standby's park lands within the frame unless `standbyReady` is false. */
    async run(seconds: number, { standbyReady = true } = {}) {
      for (let elapsed = 0; elapsed < seconds - 1e-9; elapsed += DISPLAY_SEC) {
        const deck = active();
        const seeksBefore = deck.seeks.length;
        deck.advance(DISPLAY_SEC, false);
        now += DISPLAY_SEC * 1_000;
        frames.run(now);
        displayed.push(display.getSnapshot());
        if (active() === deck && deck.seeks.length !== seeksBefore) activeSeeks.push(deck.seeks.at(-1)!);
        // The element reports its time (the presented-frame cadence the session clock follows).
        active().dispatchEvent(new Event("timeupdate"));
        if (standbyReady) standby().settleSeek();
        await Promise.resolve();
      }
    },
  };
  return view;
}

const nonDecreasing = (values: readonly number[]) => values.every((value, index) => index === 0 || value >= values[index - 1]! - 1e-9);

describe("two decks hand playback across cuts (decisions.md D18)", () => {
  test("one cut: the parked standby takes over on the cut frame, with no seek and no hold", async () => {
    // Source 20–22 removed: media 14–16. Edited 9 is source 19.
    const view = await decks([{ startSec: 20, endSec: 22 }]);
    view.seek(9);
    expect(view.standby().seeks.at(-1)).toBe(16);
    // What the footage canvas reads on each tick: the time and the deck on screen, together.
    const ticks: { timeSec: number; deck: unknown }[] = [];
    const unsubscribe = view.display.subscribe(() =>
      ticks.push({ timeSec: view.display.getSnapshot(), deck: view.display.activeVideoElement() }),
    );
    await view.play();
    expect(view.frames.scheduled).toBe(1);
    await view.run(1.5);
    unsubscribe();
    expect(view.handoffs).toEqual([16]);
    // Every tick before the cut reads the outgoing deck; the first one past it, and every later one, the incoming.
    expect(ticks.filter((tick) => tick.timeSec < 10 - 1e-9).every((tick) => tick.deck === view.a)).toBe(true);
    expect(ticks.filter((tick) => tick.timeSec >= 10).every((tick) => tick.deck === view.b)).toBe(true);
    expect(ticks.some((tick) => tick.timeSec >= 10)).toBe(true);
    expect(view.active()).toBe(view.b);
    expect(view.activeSeeks).toEqual([]);
    expect(nonDecreasing(view.displayed)).toBe(true);
    // The frame of the hand-off advances: no held pose across the cut.
    const cutIndex = view.displayed.findIndex((time) => time >= 10);
    expect(view.displayed[cutIndex]!).toBeGreaterThan(view.displayed[cutIndex - 1]!);
    const playback = view.session.getSnapshot().playback;
    expect(playback.state).toBe("playing");
    expect(playback.editedTimeSec).toBeCloseTo(10.5, 1);
    view.stop();
  });

  test("three cuts 200 ms apart alternate the decks and never seek the playing one", async () => {
    const view = await decks([
      { startSec: 20, endSec: 21 },
      { startSec: 21.2, endSec: 22 },
      { startSec: 22.2, endSec: 23 },
    ]);
    view.seek(9.5);
    await view.play();
    await view.run(1.2);
    expect(view.handoffs).toEqual([15, 16, 17]);
    expect(view.active()).toBe(view.b);
    expect(view.activeSeeks).toEqual([]);
    expect(nonDecreasing(view.displayed)).toBe(true);
    expect(view.session.getSnapshot().playback.state).toBe("playing");
    view.stop();
  });

  test("a standby not ready at the cut holds the last kept frame, then hands off when its seek lands", async () => {
    const view = await decks([]);
    view.seek(9);
    await view.play();
    // The cut appears ahead while playing: the standby's park on it is still seeking when playback gets there.
    view.session.dispatch({
      type: "document.edit",
      action: { type: "deleteRange", range: { startSec: 20, endSec: 22 } },
    });
    view.active().settleSeek();
    expect(view.b.seeking).toBe(true);
    await view.run(1.2, { standbyReady: false });
    expect(view.handoffs).toEqual([]);
    expect(view.a.paused).toBe(true);
    // The session still plays: the hold is the adapter's, not a user pause.
    expect(view.session.getSnapshot().playback.state).toBe("playing");
    const held = view.display.getSnapshot();
    expect(held).toBeLessThanOrEqual(10);
    view.b.settleSeek();
    expect(view.handoffs).toEqual([16]);
    expect(view.active()).toBe(view.b);
    expect(view.b.paused).toBe(false);
    await view.run(0.2);
    expect(view.display.getSnapshot()).toBeGreaterThan(held);
    expect(nonDecreasing(view.displayed)).toBe(true);
    view.stop();
  });

  test("a user seek mid-arm re-arms from the new playhead", async () => {
    const view = await decks([{ startSec: 20, endSec: 22 }]);
    view.seek(9);
    await view.play();
    await view.run(0.3);
    // Past the cut: no cut lies ahead, so nothing hands off.
    view.seek(12);
    expect(view.adapter.tick(0)).not.toBeNull();
    await view.run(1);
    expect(view.handoffs).toEqual([]);
    // Back before it: the standby parks on the cut again and takes over there.
    view.seek(9.5);
    expect(view.standby().seeks.at(-1)).toBe(16);
    await view.run(1);
    expect(view.handoffs).toEqual([16]);
    expect(view.activeSeeks).toEqual([]);
    view.stop();
  });

  test("an edit that moves the next cut re-parks the standby on the new one", async () => {
    const view = await decks([{ startSec: 20, endSec: 22 }]);
    view.seek(5);
    await view.play();
    await view.run(0.2);
    view.session.dispatch({
      type: "document.edit",
      action: { type: "deleteRange", range: { startSec: 16, endSec: 17 } },
    });
    view.active().settleSeek();
    // Media 10–11 now comes first.
    expect(view.standby().seeks.at(-1)).toBe(11);
    await view.run(1);
    expect(view.handoffs).toEqual([11]);
    view.stop();
  });

  test("the end of the clip parks after the last hand-off, with a tail cut", async () => {
    const view = await decks([
      { startSec: 20, endSec: 22 },
      { startSec: 24, endSec: 40 },
    ]);
    view.seek(9.5);
    await view.play();
    await view.run(3);
    expect(view.handoffs).toEqual([16]);
    const playback = view.session.getSnapshot().playback;
    expect(playback.state).toBe("paused");
    expect(playback.editedTimeSec).toBe(playback.durationSec);
    // The display loop stopped with playback.
    expect(view.frames.scheduled).toBe(0);
    view.stop();
  });

  test("a standby that fails to load degrades to seeking the active deck across the cut", async () => {
    const view = await decks([{ startSec: 20, endSec: 22 }]);
    view.seek(9.5);
    view.b.fail();
    await view.play();
    await view.run(1);
    expect(view.handoffs).toEqual([16]);
    expect(view.active()).toBe(view.a);
    expect(view.a.seeks.at(-1)).toBe(16);
    expect(view.session.getSnapshot().playback.state).toBe("playing");
    expect(view.session.getSnapshot().playback.editedTimeSec).toBeGreaterThan(10);
    view.stop();
  });
});

describe("the footage scene follows the presented frame (autoframing report finding 6, decision D)", () => {
  test("a camera boundary between two frames switches footage and captions on the frame that crosses it", async () => {
    // No cuts: edited t is source 10 + t, media t + 4. Frames every 1/30 s from media 6 (edited 2).
    const view = await decks([], { frameCallbacks: true });
    const frameSec = 1 / 30;
    const firstPts = 6;
    const editedOf = (mediaTimeSec: number) => mediaTimeSec - 4;
    // Layout Evidence puts a camera boundary at the midpoint between the old shot's last frame and the new one's first.
    const boundary = editedOf(firstPts + 10 * frameSec) + frameSec / 2;
    const scenes = [
      { id: "old-shot", startSec: 0, endSec: boundary },
      { id: "new-shot", startSec: boundary, endSec: 30 },
    ];
    const sceneAt = (timeSec: number) => compositionSceneAt(scenes, timeSec)?.id;
    view.seek(2);
    await view.play();
    expect(view.session.getSnapshot().playback.state).toBe("playing");
    const deck = view.a as ReturnType<typeof withFrameCallbacks>;
    let presentedPts = firstPts;
    deck.present(presentedPts);
    const ticksPerFrame = 4;
    let now = 0;
    let displayAheadOfFrame = false;
    for (let tick = 1; tick <= 20 * ticksPerFrame; tick += 1) {
      deck.advance(frameSec / ticksPerFrame, false);
      // The browser runs the frame callbacks before the animation frame that uploads the frame.
      if (tick % ticksPerFrame === 0) {
        presentedPts = firstPts + (tick / ticksPerFrame) * frameSec;
        deck.present(presentedPts);
      }
      now += (frameSec / ticksPerFrame) * 1_000;
      view.frames.run(now);
      const content = sceneAt(editedOf(presentedPts));
      const footage = sceneAt(view.display.presentedTime());
      const captions = sceneAt(view.session.getSnapshot().playback.editedTimeSec);
      expect({ tick, footage, captions }).toEqual({ tick, footage: content, captions: content });
      if (sceneAt(view.display.getSnapshot()) !== content) displayAheadOfFrame = true;
    }
    // The display clock alone would have drawn the old frame with the new layout on some tick.
    expect(displayAheadOfFrame).toBe(true);
    expect(sceneAt(view.display.presentedTime())).toBe("new-shot");
    view.stop();
  });

  test("before the first frame after a seek the footage follows the element's time; paused it is the playhead", async () => {
    const view = await decks([], { frameCallbacks: true });
    view.seek(2);
    expect(view.display.presentedTime()).toBe(2);
    await view.play();
    view.active().advance(0.05, false);
    view.frames.run(16);
    // No frame presented yet: the deck's own time (media 6.05 is edited 2.05).
    expect(view.display.presentedTime()).toBeCloseTo(2.05, 9);
    view.session.dispatch({ type: "playback.pause" });
    expect(view.display.presentedTime()).toBe(view.session.getSnapshot().playback.editedTimeSec);
    view.stop();
  });

  /** What the footage canvas paints on each notification: the scene of the frame on screen and the deck it uploads. */
  const paintsOf = (view: Awaited<ReturnType<typeof decks>>, sceneAt: (timeSec: number) => string | undefined) => {
    const painted: { scene: string | undefined; presentedSec: number; deck: unknown }[] = [];
    const unsubscribe = view.display.subscribe(() =>
      painted.push({
        scene: sceneAt(view.display.presentedTime()),
        presentedSec: view.display.presentedTime(),
        deck: view.display.activeVideoElement(),
      }),
    );
    return { painted, unsubscribe };
  };

  test("a frame presented while the display time is pinned repaints the footage across a camera boundary", async () => {
    // No cuts: edited t is media t − 4. 34 ms then 33 ms frames; the camera boundary sits between media 6.034 and 6.067.
    const view = await decks([], { frameCallbacks: true });
    const boundary = 6.0505 - 4;
    const sceneAt = (timeSec: number) =>
      compositionSceneAt(
        [
          { id: "old-shot", startSec: 0, endSec: boundary },
          { id: "new-shot", startSec: boundary, endSec: 30 },
        ],
        timeSec,
      )?.id;
    view.seek(2);
    await view.play();
    const deck = view.a as ReturnType<typeof withFrameCallbacks>;
    const { painted, unsubscribe } = paintsOf(view, sceneAt);
    deck.present(6);
    deck.advance(0.034, false);
    deck.present(6.034);
    // The adapter learned 34 ms frames, so the display runs on to 6.0675 inside the 6.034 frame.
    deck.advance(0.0335, false);
    view.frames.run(16);
    const pinned = view.display.getSnapshot();
    expect(painted.at(-1)?.scene).toBe("old-shot");
    // The next frame comes 33 ms later, behind the display time: the display stays pinned, the frame on screen changes.
    deck.present(6.067);
    view.frames.run(32);
    expect(view.display.getSnapshot()).toBe(pinned);
    expect(sceneAt(view.display.presentedTime())).toBe("new-shot");
    expect(painted.at(-1)?.scene).toBe("new-shot");
    unsubscribe();
    view.stop();
  });

  test("without requestVideoFrameCallback the footage follows the element's time and repaints only when it moves", async () => {
    const view = await decks([]);
    view.seek(2);
    await view.play();
    const { painted, unsubscribe } = paintsOf(view, () => undefined);
    view.a.advance(0.02, false);
    view.frames.run(16);
    expect(view.display.presentedTime()).toBeCloseTo(2.02, 9);
    expect(painted.at(-1)?.presentedSec).toBeCloseTo(2.02, 9);
    const count = painted.length;
    // A display tick on which the element did not move paints nothing new.
    view.frames.run(24);
    expect(painted.length).toBe(count);
    view.a.advance(0.02, false);
    view.frames.run(32);
    expect(painted.length).toBe(count + 1);
    expect(painted.at(-1)?.presentedSec).toBeCloseTo(2.04, 9);
    unsubscribe();
    view.stop();
  });

  test("a deck swap or a new decoded frame at an unchanged edited time still repaints", async () => {
    const view = await decks([]);
    view.seek(2);
    await view.play();
    const outgoing = {} as HTMLVideoElement;
    const incoming = {} as HTMLVideoElement;
    let element = outgoing;
    let frameKey = 1;
    // Media that stays at one time: the display and the presented frame both map to edited 2.5 on every tick.
    const media = {
      tick: () => 6.5,
      presentedFrameMediaTime: () => 6.5,
      activeVideoElement: () => element,
      activeVideoFrameKey: () => frameKey,
    };
    const frames = new ManualFrames();
    const clock = createDisplayClock(view.session, media, frames);
    const stop = clock.start();
    let paints = 0;
    clock.subscribe(() => {
      paints += 1;
    });
    frames.run(16);
    const settled = paints;
    frames.run(32);
    expect(paints).toBe(settled);
    element = incoming;
    frames.run(48);
    expect(paints).toBe(settled + 1);
    frameKey = 2;
    frames.run(64);
    expect(paints).toBe(settled + 2);
    expect(clock.getSnapshot()).toBe(2.5);
    stop();
    view.stop();
  });

  test("across a two-deck hand-off the footage reads the incoming deck's frame with the incoming deck", async () => {
    // Source 20–22 removed: media 14–16. Edited 10 is source 22, the incoming deck's media 16.
    const view = await decks([{ startSec: 20, endSec: 22 }], { frameCallbacks: true });
    view.seek(9.5);
    await view.play();
    const { painted, unsubscribe } = paintsOf(view, () => undefined);
    const frameSec = 1 / 30;
    let now = 0;
    for (let tick = 0; tick < 60; tick += 1) {
      const deck = view.active() as ReturnType<typeof withFrameCallbacks>;
      deck.advance(DISPLAY_SEC, false);
      // Each deck presents its frames on the 1/30 s grid of its own media time.
      deck.present(Math.floor(deck.currentTime / frameSec + 1e-9) * frameSec);
      now += DISPLAY_SEC * 1_000;
      view.frames.run(now);
      view.standby().settleSeek();
      await Promise.resolve();
    }
    unsubscribe();
    expect(view.handoffs).toEqual([16]);
    expect(painted.some((paint) => paint.deck === view.b)).toBe(true);
    // Before the hand-off every paint reads the outgoing deck and a frame before the cut; from it on, the incoming.
    for (const paint of painted) {
      expect({ incoming: paint.deck === view.b, pastCut: paint.presentedSec >= 10 - 1e-9 }).toEqual({
        incoming: paint.presentedSec >= 10 - 1e-9,
        pastCut: paint.deck === view.b,
      });
    }
    view.stop();
  });
});
