import { describe, expect, test } from "bun:test";
import type { Measure, Piece } from "@narriflow/caption-scene";
import { buildMotionGraphic } from "@narriflow/motion-graphics";
import { DEFAULT_CAPTION_PRESET, editorDocumentSchema, studioEditsSchema, studioMotionGraphicSchema } from "@narriflow/validators";
import { createMotionGraphicSettle, motionGraphicHold, motionGraphicHoldSeek } from "./motion-graphic-hold";
import { createMotionGraphicProgramsLoader } from "./motion-graphic-scene";
import { createSessionPlaybackClock } from "./playback-clock";
import { textLayerSeekTarget } from "./text-layer-commands";
import { createStudioEditingSession } from "./studio-editing-session";

/** A square that fades in over 0.5 s from `fromMs`, holds, and fades out over the last 0.5 s. */
function fading(fromMs: number, toMs: number): Piece {
  return {
    id: "mg:g:square",
    kind: "shape",
    z: 0,
    fromMs,
    toMs,
    path: [["M", 0, 0], ["L", 10, 0], ["L", 10, 10], ["Z"]],
    fill: { colour: "#FFFFFF" },
    track: { x: [[fromMs, 100]], y: [[fromMs, 100]], o: [[fromMs, 0], [fromMs + 500, 1], [toMs - 500, 1], [toMs, 0]] },
  };
}

describe("motionGraphicHold", () => {
  test("the hold runs from the settle to the outro; the poster is the tile's, 250 ms into it", () => {
    const hold = motionGraphicHold([fading(13_000, 18_000)], { startSec: 13, endSec: 18 }, [{ startSec: 13, endSec: 18 }])!;
    expect(hold.posterSec).toBeCloseTo(13.75, 1);
    expect(hold.held).toHaveLength(1);
    expect(hold.held[0]!.startSec).toBeCloseTo(13.5, 1);
    expect(hold.held[0]!.endSec).toBeCloseTo(17.5, 1);
  });

  test("a paused playhead at the block's first frame (nothing drawn yet) moves to the poster; inside the hold it stays", () => {
    const hold = motionGraphicHold([fading(13_000, 18_000)], { startSec: 13, endSec: 18 }, [{ startSec: 13, endSec: 18 }])!;
    expect(motionGraphicHoldSeek(hold, 13)).toBeCloseTo(13.75, 1);
    expect(motionGraphicHoldSeek(hold, 13.2)).toBeCloseTo(13.75, 1);
    expect(motionGraphicHoldSeek(hold, 15)).toBeNull();
    expect(motionGraphicHoldSeek(hold, 17.4)).toBeNull();
    // During the outro, and outside the block, it moves back to the poster.
    expect(motionGraphicHoldSeek(hold, 17.8)).toBeCloseTo(13.75, 1);
    expect(motionGraphicHoldSeek(hold, 20)).toBeCloseTo(13.75, 1);
  });

  test("an inserted scene cutting the hold short: the still moment before it is no hold; the graphic shows after it", () => {
    // The plan window is 13–20 s with an inserted scene at 13.6–15.6 s (the graphic is cut there): it is still for only
    // 0.1 s before the scene, less than the tile rule's 300 ms, so it settles when it comes back after the scene.
    const visible = [{ startSec: 13, endSec: 13.6 }, { startSec: 15.6, endSec: 20 }];
    const hold = motionGraphicHold([fading(13_000, 20_000)], { startSec: 13, endSec: 20 }, visible)!;
    expect(hold.posterSec).toBeCloseTo(15.85, 1);
    expect(hold.held).toEqual([{ startSec: 15.6, endSec: expect.closeTo(19.5, 1) }]);
    expect(motionGraphicHoldSeek(hold, 14.5)).toBeCloseTo(15.85, 1);
    expect(motionGraphicHoldSeek(hold, 13.55)).toBeCloseTo(15.85, 1);
    expect(motionGraphicHoldSeek(hold, 16)).toBeNull();
  });

  test("an inserted scene inside a settled hold: no hold inside the scene, held again after it", () => {
    const visible = [{ startSec: 13, endSec: 14.5 }, { startSec: 16, endSec: 20 }];
    const hold = motionGraphicHold([fading(13_000, 20_000)], { startSec: 13, endSec: 20 }, visible)!;
    expect(hold.posterSec).toBeCloseTo(13.75, 1);
    expect(hold.held).toHaveLength(2);
    expect(motionGraphicHoldSeek(hold, 14)).toBeNull();
    expect(motionGraphicHoldSeek(hold, 15)).toBeCloseTo(13.75, 1);
    expect(motionGraphicHoldSeek(hold, 17)).toBeNull();
  });

  test("an inserted scene over the whole intro: the hold starts once the graphic is still after the scene", () => {
    const visible = [{ startSec: 15, endSec: 18 }];
    const hold = motionGraphicHold([fading(13_000, 18_000)], { startSec: 13, endSec: 18 }, visible)!;
    expect(hold.held[0]!.startSec).toBeCloseTo(15, 1);
    expect(motionGraphicHoldSeek(hold, 13.2)).toBeCloseTo(15.25, 1);
  });

  test("nothing drawn: no hold", () => {
    expect(motionGraphicHold([], { startSec: 0, endSec: 4 }, [{ startSec: 0, endSec: 4 }])).toBeNull();
  });

  test("a graphic that never settles: every drawn frame counts, shown at its midpoint", () => {
    const spinning: Piece = { ...fading(0, 4000), track: { x: [[0, 0], [4000, 400]], y: [[0, 100]], o: [[0, 1]] } };
    const hold = motionGraphicHold([spinning], { startSec: 0, endSec: 4 }, [{ startSec: 0, endSec: 4 }])!;
    expect(hold.posterSec).toBeCloseTo(2, 1);
    expect(motionGraphicHoldSeek(hold, 0.5)).toBeNull();
    expect(motionGraphicHoldSeek(hold, 5)).toBeCloseTo(2, 1);
  });

  test("a real Bar chart added at 13 s draws nothing at its first frame and is still at its poster", () => {
    const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
    const graphic = studioMotionGraphicSchema.parse({ id: "g", templateId: "bar-chart-classic", startSec: 13, endSec: 18, centerX: 50, centerY: 40 });
    const built = buildMotionGraphic(graphic, { canvas: { width: 1080, height: 1920 }, measure, fromMs: 13_000, toMs: 18_000, zBase: 0, language: null })!;
    const hold = motionGraphicHold(built.pieces, { startSec: 13, endSec: 18 }, [{ startSec: 13, endSec: 18 }])!;
    expect(hold).not.toBeNull();
    const target = motionGraphicHoldSeek(hold, 13);
    expect(target).not.toBeNull();
    expect(target!).toBeGreaterThan(13);
    expect(target!).toBeLessThan(18);
    // Paused at the poster, a second selection leaves the playhead where it is.
    expect(motionGraphicHoldSeek(hold, target!)).toBeNull();
  });
});

/** A paused Studio over a 30 s clip: its real playback clock and seek (`playback.seek`, as `seekTo` dispatches). */
async function pausedStudio() {
  const document = editorDocumentSchema.parse({ version: 1, clipStartSec: 10, clipEndSec: 40, captionPreset: DEFAULT_CAPTION_PRESET, transcriptSlice: [], studioEdits: studioEditsSchema.parse(undefined), brollUrl: null, deletedRanges: [] });
  const session = createStudioEditingSession(
    {
      userId: "user",
      projectId: "project",
      clipId: "clip",
      cloudRevision: 1,
      document,
      segments: [],
      preview: { sourceUrl: "https://cdn.example.com/source.mp4", sourcePurged: false, proxy: { url: "https://cdn.example.com/proxy.mp4", startSec: 6, durationSec: 38, waveformPeaksUrl: null }, automaticLayout: null },
    },
    {
      drafts: { load: async () => null, write: async () => "written", remove: async () => "removed" },
      coordination: { start: async () => ({ kind: "writer", generation: 1 }), takeOver: async () => ({ kind: "acquired", generation: 2, forced: false }), close: () => undefined },
      cloud: { loadHead: async () => ({ revision: 1, document }) },
      runtime: { now: () => 0, createId: () => "session", setTimeout: () => 0, clearTimeout: () => undefined },
    },
  );
  while (session.getSnapshot().status !== "ready") await Promise.resolve();
  const clock = createSessionPlaybackClock(session);
  const seekTo = (sec: number) => session.dispatch({ type: "playback.seek", editedTimeSec: sec });
  return { session, clock, seekTo };
}

/** The page's loader over an import that resolves (or fails) when the test says. */
function deferredPrograms() {
  let release!: (module: typeof import("@narriflow/motion-graphics")) => void;
  let fail!: (error: Error) => void;
  const loader = createMotionGraphicProgramsLoader(
    () =>
      new Promise((resolve, reject) => {
        release = resolve;
        fail = reject;
      }),
  );
  return {
    loader,
    release: async () => release(await import("@narriflow/motion-graphics")),
    fail: (error: Error) => fail(error),
  };
}

const flush = async () => {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
};

describe("a paused selection before the programs have loaded", () => {
  const graphic = studioMotionGraphicSchema.parse({ id: "g", templateId: "bar-chart-classic", startSec: 13, endSec: 18, centerX: 50, centerY: 40 });
  const visible = [{ startSec: 13, endSec: 18 }];
  const measure: Measure = (text, _face, sizePx) => ({ advance: [...text].length * 0.55 * sizePx, inkTop: -0.72 * sizePx, inkBottom: 0.2 * sizePx, ascent: 1.1 * sizePx, descent: 0.3 * sizePx });
  /** `motionGraphicHoldNow` with a fixed measure (no Canvas here). */
  const holdOf = (programs: typeof import("@narriflow/motion-graphics")) => {
    const built = programs.buildMotionGraphic(graphic, { canvas: { width: 1080, height: 1920 }, measure, fromMs: 13_000, toMs: 18_000, zBase: 0, language: null });
    return built ? motionGraphicHold(built.pieces, { startSec: 13, endSec: 18 }, visible) : null;
  };

  /** What `show` asks for: the hold seek with the programs, else the first visible frame. */
  function request(settle: ReturnType<typeof createMotionGraphicSettle>, studio: Awaited<ReturnType<typeof pausedStudio>>, loader: ReturnType<typeof deferredPrograms>["loader"]) {
    const playhead = studio.clock.getSnapshot();
    settle.request({
      id: graphic.id,
      programs: loader,
      clock: studio.clock,
      seekTo: studio.seekTo,
      target: (programs) => {
        const hold = programs ? holdOf(programs) : null;
        return hold ? motionGraphicHoldSeek(hold, playhead) : textLayerSeekTarget(visible, playhead);
      },
    });
  }

  test("waits for the load, without jumping first, then lands the Studio's clock in the settled hold", async () => {
    const studio = await pausedStudio();
    studio.seekTo(13);
    const programs = deferredPrograms();
    const settle = createMotionGraphicSettle();
    request(settle, studio, programs.loader);
    await flush();
    expect(studio.clock.getSnapshot()).toBe(13);
    await programs.release();
    await flush();
    const module = programs.loader.peek()!;
    const hold = holdOf(module)!;
    const landed = studio.clock.getSnapshot();
    expect(studio.session.getSnapshot().playback.state).toBe("paused");
    expect(landed).toBeGreaterThan(13);
    expect(landed).toBeLessThan(18);
    expect(motionGraphicHoldSeek(hold, landed)).toBeNull();
  });

  test("with the programs loaded it seeks at once", async () => {
    const studio = await pausedStudio();
    studio.seekTo(13);
    const programs = deferredPrograms();
    programs.loader.load();
    await programs.release();
    await flush();
    request(createMotionGraphicSettle(), studio, programs.loader);
    expect(studio.clock.getSnapshot()).toBeGreaterThan(13);
  });

  test("a seek by the user while it waits cancels it", async () => {
    const studio = await pausedStudio();
    studio.seekTo(13);
    const programs = deferredPrograms();
    request(createMotionGraphicSettle(), studio, programs.loader);
    studio.seekTo(5);
    await programs.release();
    await flush();
    expect(studio.clock.getSnapshot()).toBe(5);
  });

  test("playback starting while it waits cancels it", async () => {
    const studio = await pausedStudio();
    studio.seekTo(13);
    const programs = deferredPrograms();
    const settle = createMotionGraphicSettle();
    request(settle, studio, programs.loader);
    studio.session.dispatch({ type: "playback.play" });
    settle.keep(graphic.id, studio.session.getSnapshot().playback.state === "playing", [graphic]);
    studio.session.dispatch({ type: "playback.pause" });
    await programs.release();
    await flush();
    expect(studio.clock.getSnapshot()).toBe(13);
  });

  test("another selection, or the graphic deleted, while it waits cancels it; the same selection keeps it", async () => {
    for (const [selectedId, graphics, settles] of [["other", [graphic], false], [null, [graphic], false], [graphic.id, [], false], [graphic.id, [graphic], true]] as const) {
      const studio = await pausedStudio();
      studio.seekTo(13);
      const programs = deferredPrograms();
      const settle = createMotionGraphicSettle();
      request(settle, studio, programs.loader);
      settle.keep(selectedId, false, graphics);
      await programs.release();
      await flush();
      expect(studio.clock.getSnapshot() > 13).toBe(settles);
    }
  });

  test("a newer request replaces it; a failed load falls back to the first visible frame", async () => {
    const studio = await pausedStudio();
    studio.seekTo(20);
    const programs = deferredPrograms();
    const settle = createMotionGraphicSettle();
    request(settle, studio, programs.loader);
    settle.cancel();
    programs.fail(new Error("offline"));
    await flush();
    expect(studio.clock.getSnapshot()).toBe(20);

    const retry = deferredPrograms();
    request(settle, studio, retry.loader);
    retry.fail(new Error("offline"));
    await flush();
    expect(studio.clock.getSnapshot()).toBe(13);
  });
});
