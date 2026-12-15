import { describe, expect, test } from "bun:test";
import { compositionAssetRef } from "@narriflow/composition-plan";
import {
  DEFAULT_CAPTION_PRESET,
  editorDocumentSchema,
  studioEditsSchema,
  type ClipLayoutEvidence,
  type ClipLayoutEvidenceFailure,
  type ClipLayoutEvidenceOutcome,
  type EditorDocument,
} from "@narriflow/validators";
import {
  createStudioEditingSession,
  type StudioSessionDependencies,
  type StudioSessionSnapshot,
} from "./studio-editing-session";

function makeDocument(startSec = 10, endSec = 40): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: startSec,
    clipEndSec: endSec,
    captionPreset: DEFAULT_CAPTION_PRESET,
    transcriptSlice: [],
    studioEdits: studioEditsSchema.parse(undefined),
    brollUrl: null,
    deletedRanges: [],
  });
}

/** Evidence in source seconds over the proxy's padded range (6..44 s), whatever the clip later trims or cuts. */
function makeLayoutEvidence(): ClipLayoutEvidence {
  return {
    version: 2,
    engine: "scene-evidence-v2",
    sourceIdentity: compositionAssetRef("source", "project"),
    analyzedAtISO: "2026-12-04T00:00:00.000Z",
    rangeStartSec: 6,
    rangeEndSec: 44,
    sourceWidth: 1920,
    sourceHeight: 1080,
    facecam: null,
    contentMotion: null,
    scenes: [
      {
        startSec: 6,
        endSec: 44,
        content: "camera",
        group: false,
        facecam: false,
        subjects: [],
      },
    ],
  };
}

function waitForSnapshot(
  session: ReturnType<typeof createStudioEditingSession>,
  predicate: (snapshot: StudioSessionSnapshot) => boolean,
): Promise<StudioSessionSnapshot> {
  const current = session.getSnapshot();
  if (predicate(current)) return Promise.resolve(current);
  return new Promise((resolve) => {
    const unsubscribe = session.subscribe(() => {
      const next = session.getSnapshot();
      if (!predicate(next)) return;
      unsubscribe();
      resolve(next);
    });
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

class ManualRuntime {
  nowMs = 100;
  private nextTimerId = 1;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();

  now = () => this.nowMs;
  createId = () => "writer";
  random = () => 0.5;
  isOnline = () => true;
  clearTimeout = (id: number) => {
    this.timers.delete(id);
  };
  setTimeout = (callback: () => void, delayMs: number) => {
    const id = this.nextTimerId;
    this.nextTimerId += 1;
    this.timers.set(id, { at: this.nowMs + delayMs, callback });
    return id;
  };

  advance(ms: number): void {
    const target = this.nowMs + ms;
    while (true) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= target)
        .sort((left, right) => left[1].at - right[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.nowMs = due[1].at;
      due[1].callback();
    }
    this.nowMs = target;
  }
}

function makeDeterministicDependencies(
  cloudDocument: EditorDocument,
  options: {
    runtime?: ManualRuntime;
    preview?: StudioSessionDependencies["preview"];
    ownership?: "writer" | "reader";
    headDocument?: EditorDocument;
    headRevision?: number;
  } = {},
): StudioSessionDependencies {
  let revision = options.headRevision ?? 3;
  cloudDocument = options.headDocument ?? cloudDocument;
  return {
    drafts: {
      load: async () => null,
      write: async () => "written",
      remove: async () => "removed",
    },
    coordination: {
      start: async () => ({
        kind: options.ownership ?? "writer",
        generation: 1,
      }),
      takeOver: async () => ({ kind: "acquired", generation: 2, forced: false }),
      close: () => undefined,
    },
    cloud: {
      loadHead: async () => ({ revision, document: cloudDocument }),
      save: async ({ document }) => {
        revision += 1;
        cloudDocument = structuredClone(document);
        return { kind: "saved", revision, document: cloudDocument };
      },
    },
    ...(options.preview ? { preview: options.preview } : {}),
    runtime: options.runtime ?? new ManualRuntime(),
  };
}

describe("StudioEditingSession preview eligibility seam", () => {
  test("plays original source immediately when no proxy exists and upgrades when proxy arrives", async () => {
    const cloud = makeDocument();
    const runtime = new ManualRuntime();
    let proxyStatus: {
      previewUrl: string | null;
      previewStartSec: number;
      previewDurationSec: number | null;
      waveformPeaksUrl: string | null;
    } = { previewUrl: null, previewStartSec: 0, previewDurationSec: null, waveformPeaksUrl: null };
    const session = createStudioEditingSession(
      {
        userId: "user",
        projectId: "project",
        clipId: "clip",
        cloudRevision: 3,
        document: cloud,
        segments: [],
        preview: {
          sourceUrl: "https://cdn.example.com/source.mp4",
          sourcePurged: false,
          proxy: null,
          layoutEvidence: null,
        },
      },
      makeDeterministicDependencies(cloud, {
        runtime,
        preview: {
          fetchProxyStatus: async () => proxyStatus,
        },
      }),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
    expect(session.getSnapshot().preview.activeAsset).toEqual({
      kind: "source",
      url: "https://cdn.example.com/source.mp4",
      offsetSec: 0,
    });

    proxyStatus = {
      previewUrl: "https://cdn.example.com/proxy.mp4",
      previewStartSec: 6,
      previewDurationSec: 38,
      waveformPeaksUrl: "/preview-peaks?v=new",
    };
    expect(session.dispatch({ type: "preview.refresh-proxy" })).toEqual({ accepted: true });
    await waitForSnapshot(session, (snapshot) => snapshot.preview.activeAsset.kind === "proxy");
    expect(session.getSnapshot().preview.activeAsset).toEqual({
      kind: "proxy",
      url: "https://cdn.example.com/proxy.mp4",
      offsetSec: 6,
    });
  });

  test("retains a covering proxy across trims inside its padded window without reloading or polling", async () => {
    const cloud = makeDocument();
    const runtime = new ManualRuntime();
    let polls = 0;
    const session = createStudioEditingSession(
      {
        userId: "user",
        projectId: "project",
        clipId: "clip",
        cloudRevision: 3,
        document: cloud,
        segments: [],
        preview: {
          sourceUrl: "https://cdn.example.com/source.mp4",
          sourcePurged: false,
          proxy: {
            url: "https://cdn.example.com/proxy.mp4",
            startSec: 6,
            durationSec: 38,
            waveformPeaksUrl: "/preview-peaks?v=padded",
          },
          layoutEvidence: null,
        },
      },
      makeDeterministicDependencies(cloud, {
        runtime,
        preview: {
          fetchProxyStatus: async () => {
            polls += 1;
            return { previewUrl: null, previewStartSec: 0, previewDurationSec: null, waveformPeaksUrl: null };
          },
        },
      }),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");

    // 12..38 sits strictly inside the proxy's 6..44 padded window.
    await session.perform({
      type: "trim",
      startSec: 12,
      endSec: 38,
      transcriptSlice: [],
      segments: [],
    });
    expect(session.getSnapshot().preview.activeAsset).toEqual({
      kind: "proxy",
      url: "https://cdn.example.com/proxy.mp4",
      offsetSec: 6,
    });

    await session.perform({ type: "checkpoint-cloud" });
    runtime.advance(30_000);
    expect(session.getSnapshot().preview.activeAsset.kind).toBe("proxy");
    expect(session.getSnapshot().preview.waveformPeaksUrl).toBe("/preview-peaks?v=padded");
    expect(polls).toBe(0);
  });

  test("falls back to source immediately for a boundary edit outside the proxy window and reuses the exact proxy on undo", async () => {
    const session = createStudioEditingSession({
      document: makeDocument(),
      segments: [],
      preview: {
        sourceUrl: "https://cdn.example.com/source.mp4",
        sourcePurged: false,
        proxy: {
          url: "https://cdn.example.com/proxy.mp4",
          startSec: 6,
          durationSec: 38,
          waveformPeaksUrl: "/preview-peaks?v=old",
        },
        layoutEvidence: null,
      },
    });

    const original = session.getSnapshot().preview;
    expect(original.activeAsset.kind).toBe("proxy");
    expect(original.proxy?.windowFingerprint).toBe("10.000:40.000");

    // 4..40 extends past the proxy's 6..44 padded window.
    expect(
      await session.perform({
        type: "trim",
        startSec: 4,
        endSec: 40,
        transcriptSlice: [],
        segments: [],
      }),
    ).toEqual({ kind: "trimmed" });

    const trimmed = session.getSnapshot().preview;
    expect(trimmed.proxy).toBeNull();
    expect(trimmed.waveformPeaksUrl).toBeNull();
    expect(trimmed.activeAsset).toEqual({
      kind: "source",
      url: "https://cdn.example.com/source.mp4",
      offsetSec: 0,
    });

    session.dispatch({ type: "history.undo" });

    const undone = session.getSnapshot().preview;
    expect(undone.proxy?.url).toBe("https://cdn.example.com/proxy.mp4");
    expect(undone.waveformPeaksUrl).toBe("/preview-peaks?v=old");
    expect(undone.activeAsset.kind).toBe("proxy");
  });

  test("keeps layout evidence available across a deleted range and a trim, and polls for nothing", async () => {
    const cloud = makeDocument();
    const runtime = new ManualRuntime();
    let polls = 0;
    const session = createStudioEditingSession(
      {
        userId: "user",
        projectId: "project",
        clipId: "clip",
        cloudRevision: 3,
        document: cloud,
        segments: [],
        preview: {
          sourceUrl: "https://cdn.example.com/source.mp4",
          sourcePurged: false,
          proxy: { url: "https://cdn.example.com/proxy.mp4", startSec: 6, durationSec: 38, waveformPeaksUrl: null },
          layoutEvidence: makeLayoutEvidence(),
        },
      },
      makeDeterministicDependencies(cloud, {
        runtime,
        preview: {
          fetchProxyStatus: async () => ({ previewUrl: null, previewStartSec: 0, previewDurationSec: null, waveformPeaksUrl: null }),
          fetchLayout: async () => {
            polls += 1;
            return { evidence: null, preparing: true };
          },
        },
      }),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
    expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("available");

    session.dispatch({
      type: "document.edit",
      action: { type: "deleteRange", range: { startSec: 20, endSec: 22 } },
    });
    expect(session.getSnapshot().preview.layoutEvidence).not.toBeNull();
    expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("available");

    await session.perform({ type: "trim", startSec: 12, endSec: 38, transcriptSlice: [], segments: [] });
    await session.perform({ type: "checkpoint-cloud" });
    runtime.advance(60_000);
    expect(session.getSnapshot().preview.layoutEvidence).not.toBeNull();
    expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("available");
    expect(polls).toBe(0);
  });

  test("retires an invalidated proxy and waveform when the boundary save is acknowledged", async () => {
    const cloud = makeDocument();
    const session = createStudioEditingSession(
      {
        userId: "user",
        projectId: "project",
        clipId: "clip",
        cloudRevision: 3,
        document: cloud,
        segments: [],
        preview: {
          sourceUrl: "https://cdn.example.com/source.mp4",
          sourcePurged: false,
          proxy: {
            url: "https://cdn.example.com/proxy.mp4",
            startSec: 6,
            durationSec: 38,
            waveformPeaksUrl: "/preview-peaks?v=old",
          },
          layoutEvidence: makeLayoutEvidence(),
        },
      },
      makeDeterministicDependencies(cloud),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");

    await session.perform({
      type: "trim",
      startSec: 4,
      endSec: 40,
      transcriptSlice: [],
      segments: [],
    });
    expect(await session.perform({ type: "checkpoint-cloud" })).toEqual({
      kind: "cloud-current",
      revision: 4,
    });

    session.dispatch({ type: "history.undo" });

    const afterUndo = session.getSnapshot().preview;
    expect(afterUndo.proxy).toBeNull();
    expect(afterUndo.waveformPeaksUrl).toBeNull();
    expect(afterUndo.layoutEvidence).not.toBeNull();
    expect(afterUndo.layoutEvidenceStatus).toBe("available");
    expect(afterUndo.activeAsset.kind).toBe("source");
  });

  describe("a proxy that bakes in the caption highlight colour", () => {
    const BLUE = { ...DEFAULT_CAPTION_PRESET, highlightColor: "#2563eb" };
    async function sessionFor(audioOnly: boolean) {
      const cloud = makeDocument();
      const runtime = new ManualRuntime();
      const polls: Array<ReturnType<typeof deferred<{ previewUrl: string | null; previewStartSec: number; previewDurationSec: number | null; waveformPeaksUrl: string | null }>>> = [];
      const session = createStudioEditingSession(
        { userId: "user", projectId: "project", clipId: "clip", cloudRevision: 3, document: cloud, segments: [],
          preview: { audioOnly, sourceUrl: "https://cdn.example.com/source.mp3", sourcePurged: false,
            proxy: { url: "https://cdn.example.com/red.mp4", startSec: 6, durationSec: 38, waveformPeaksUrl: "/preview-peaks?v=red" }, layoutEvidence: null } },
        makeDeterministicDependencies(cloud, { runtime, preview: {
          fetchProxyStatus: () => { const poll = deferred<{ previewUrl: string | null; previewStartSec: number; previewDurationSec: number | null; waveformPeaksUrl: string | null }>(); polls.push(poll); return poll.promise; },
          fetchLayout: async () => ({ evidence: null, preparing: false }) } }),
      );
      await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
      return { session, runtime, polls };
    }

    test("an audio-only clip drops the old-colour waveform when the colour change is acknowledged, then re-acquires the proxy", async () => {
      const { session, runtime, polls } = await sessionFor(true);
      expect(session.getSnapshot().preview.proxy).not.toBeNull();
      session.dispatch({ type: "document.edit", action: { type: "setCaptionPreset", captionPreset: BLUE } });
      // Unacknowledged edits keep what is playing; the proxy retires with the acknowledged save, as a boundary edit does.
      expect(await session.perform({ type: "checkpoint-cloud" })).toEqual({ kind: "cloud-current", revision: 4 });
      const retired = session.getSnapshot().preview;
      expect(retired.proxy).toBeNull();
      expect(retired.waveformPeaksUrl).toBeNull();
      expect(retired.activeAsset.kind).toBe("source");
      expect(retired.windowFingerprint).toBe("10.000:40.000:#2563eb");
      runtime.advance(8_000);
      expect(polls).toHaveLength(1);
      polls[0]!.resolve({ previewUrl: "https://cdn.example.com/blue.mp4", previewStartSec: 6, previewDurationSec: 38, waveformPeaksUrl: "/preview-peaks?v=blue" });
      await waitForSnapshot(session, (snapshot) => snapshot.preview.proxy?.url.endsWith("blue.mp4") === true);
      expect(session.getSnapshot().preview.proxy).toMatchObject({ waveformPeaksUrl: "/preview-peaks?v=blue", windowFingerprint: "10.000:40.000:#2563eb" });
      expect(session.getSnapshot().preview.activeAsset.kind).toBe("proxy");
    });

    test("a video clip keeps its proxy through a colour change, and the colour is not in its fingerprint", async () => {
      const { session, polls } = await sessionFor(false);
      session.dispatch({ type: "document.edit", action: { type: "setCaptionPreset", captionPreset: BLUE } });
      await session.perform({ type: "checkpoint-cloud" });
      const preview = session.getSnapshot().preview;
      expect(preview.proxy).toMatchObject({ url: "https://cdn.example.com/red.mp4", windowFingerprint: "10.000:40.000" });
      expect(preview.activeAsset.kind).toBe("proxy");
      expect(polls).toHaveLength(0);
    });
  });

  test("adopts only a matching replacement proxy and ignores a stale poll response", async () => {
    const cloud = makeDocument();
    const runtime = new ManualRuntime();
    const polls: Array<ReturnType<typeof deferred<{
      previewUrl: string | null;
      previewStartSec: number;
      previewDurationSec: number | null;
      waveformPeaksUrl: string | null;
    }>>> = [];
    const session = createStudioEditingSession(
      {
        userId: "user",
        projectId: "project",
        clipId: "clip",
        cloudRevision: 3,
        document: cloud,
        segments: [],
        preview: {
          sourceUrl: "https://cdn.example.com/source.mp4",
          sourcePurged: false,
          proxy: {
            url: "https://cdn.example.com/original.mp4",
            startSec: 6,
            durationSec: 38,
            waveformPeaksUrl: "/preview-peaks?v=original",
          },
          layoutEvidence: null,
        },
      },
      makeDeterministicDependencies(cloud, {
        runtime,
        preview: {
          fetchProxyStatus: () => {
            const poll = deferred<{
              previewUrl: string | null;
              previewStartSec: number;
              previewDurationSec: number | null;
              waveformPeaksUrl: string | null;
            }>();
            polls.push(poll);
            return poll.promise;
          },
          fetchLayout: async () => ({ evidence: null, preparing: true }),
        },
      }),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");

    await session.perform({
      type: "trim",
      startSec: 4,
      endSec: 40,
      transcriptSlice: [],
      segments: [],
    });
    await session.perform({ type: "checkpoint-cloud" });
    runtime.advance(2_000);
    expect(polls).toHaveLength(1);

    await session.perform({
      type: "trim",
      startSec: 2,
      endSec: 48,
      transcriptSlice: [],
      segments: [],
    });
    await session.perform({ type: "checkpoint-cloud" });
    polls[0]!.resolve({
      previewUrl: "https://cdn.example.com/stale.mp4",
      previewStartSec: 0,
      previewDurationSec: 44,
      waveformPeaksUrl: "/preview-peaks?v=stale",
    });
    await Promise.resolve();
    expect(session.getSnapshot().preview.proxy).toBeNull();

    runtime.advance(2_000);
    expect(polls).toHaveLength(2);
    polls[1]!.resolve({
      previewUrl: "https://cdn.example.com/replacement.mp4",
      previewStartSec: 0,
      previewDurationSec: 52,
      waveformPeaksUrl: "/preview-peaks?v=replacement",
    });
    await waitForSnapshot(
      session,
      (snapshot) => snapshot.preview.proxy?.url.endsWith("replacement.mp4") === true,
    );

    expect(session.getSnapshot().preview.proxy).toMatchObject({
      url: "https://cdn.example.com/replacement.mp4",
      waveformPeaksUrl: "/preview-peaks?v=replacement",
      windowFingerprint: "2.000:48.000",
    });
    expect(session.getSnapshot().preview.activeAsset.kind).toBe("proxy");
  });

  test("polls while evidence is missing and adopts the first result whatever was edited meanwhile", async () => {
    const cloud = makeDocument();
    const runtime = new ManualRuntime();
    const polls: Array<ReturnType<typeof deferred<ClipLayoutEvidence | null>>> = [];
    const session = createStudioEditingSession(
      {
        userId: "user",
        projectId: "project",
        clipId: "clip",
        cloudRevision: 3,
        document: cloud,
        segments: [],
        preview: {
          sourceUrl: "https://cdn.example.com/source.mp4",
          sourcePurged: false,
          proxy: {
            url: "https://cdn.example.com/proxy.mp4",
            startSec: 6,
            durationSec: 38,
            waveformPeaksUrl: "/preview-peaks?v=current",
          },
          layoutEvidence: null,
        },
      },
      makeDeterministicDependencies(cloud, {
        runtime,
        preview: {
          fetchProxyStatus: async () => ({
            previewUrl: null,
            previewStartSec: 0,
            previewDurationSec: null,
            waveformPeaksUrl: null,
          }),
          fetchLayout: () => {
            const poll = deferred<ClipLayoutEvidence | null>();
            polls.push(poll);
            return poll.promise.then((evidence) => ({ evidence, preparing: true }));
          },
        },
      }),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");

    runtime.advance(2_000);
    expect(polls).toHaveLength(1);
    // An edit never invalidates a poll: evidence is source-time.
    session.dispatch({
      type: "document.edit",
      action: {
        type: "deleteRange",
        range: { startSec: 20, endSec: 22 },
      },
    });
    polls[0]!.resolve(makeLayoutEvidence());
    await waitForSnapshot(
      session,
      (snapshot) => snapshot.preview.layoutEvidence !== null,
    );

    expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("available");
    expect(session.getSnapshot().preview.layoutEvidence?.rangeStartSec).toBe(6);
    // Settled: nothing polls again.
    runtime.advance(60_000);
    expect(polls).toHaveLength(1);
  });

  describe("layout evidence follows the data, not a clock", () => {
    const failure = (): ClipLayoutEvidenceFailure => ({
      version: 2,
      engine: "scene-evidence-v2",
      sourceIdentity: compositionAssetRef("source", "project"),
      analyzedAtISO: "2026-12-05T00:00:00.000Z",
      state: "failed",
      reason: "analysis_unavailable",
    });
    const flush = async () => {
      for (let tick = 0; tick < 8; tick += 1) await Promise.resolve();
    };
    /** `layout.preparing` is what the server says about a render or export of the clip being queued or running. */
    async function openSession(
      layoutEvidence: ClipLayoutEvidenceOutcome | null,
      fetchEvidence: () => Promise<ClipLayoutEvidenceOutcome | null>,
    ) {
      const layout = { preparing: true };
      const fetchLayout = async () => ({ evidence: await fetchEvidence(), preparing: layout.preparing });
      const cloud = makeDocument();
      const runtime = new ManualRuntime();
      const session = createStudioEditingSession(
        {
          userId: "user",
          projectId: "project",
          clipId: "clip",
          cloudRevision: 3,
          document: cloud,
          segments: [],
          preview: {
            sourceUrl: "https://cdn.example.com/source.mp4",
            sourcePurged: false,
            proxy: null,
            layoutEvidence,
          },
        },
        makeDeterministicDependencies(cloud, { runtime, preview: { fetchLayout } }),
      );
      await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
      return { session, runtime, layout };
    }

    test("polls at most every 5 s, slows to 30 s after six minutes, and never stops while pending", async () => {
      const times: number[] = [];
      let runtimeRef: ManualRuntime | null = null;
      const { session, runtime } = await openSession(null, async () => {
        times.push(runtimeRef!.nowMs);
        return null;
      });
      runtimeRef = runtime;
      const startMs = runtime.nowMs;
      // The next read is scheduled when the previous one ends, which a step later than it started.
      const stepMs = 250;
      for (let elapsedMs = 0; elapsedMs < 600_000; elapsedMs += stepMs) {
        runtime.advance(stepMs);
        await flush();
      }

      expect(times[0]! - startMs).toBe(2_000);
      const slowAtMs = startMs + 6 * 60_000;
      for (let index = 0; index < times.length - 1; index += 1) {
        const gap = times[index + 1]! - times[index]!;
        if (times[index]! < slowAtMs) expect(gap).toBeLessThanOrEqual(5_000 + stepMs);
        else expect(gap).toBeGreaterThanOrEqual(30_000);
        if (times[index]! >= slowAtMs) expect(gap).toBeLessThanOrEqual(30_000 + stepMs);
      }
      // 5 s steady state, then 30 s: reads kept coming past the old six-minute stop.
      expect(times.some((time) => time > slowAtMs + 60_000)).toBe(true);
      expect(times.filter((time) => time <= slowAtMs).length).toBeGreaterThan(60);
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("pending");
      expect(session.getSnapshot().preview.layoutEvidence).toBeNull();
    });

    test("evidence that lands long after the old six-minute stop is adopted, and polling then stops", async () => {
      let calls = 0;
      const { session, runtime } = await openSession(null, async () => {
        calls += 1;
        return calls === 90 ? makeLayoutEvidence() : null;
      });
      for (let elapsedMs = 0; elapsedMs < 1_800_000 && calls < 90; elapsedMs += 1_000) {
        runtime.advance(1_000);
        await flush();
      }
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("available");
      const settledCalls = calls;
      runtime.advance(300_000);
      await flush();
      expect(calls).toBe(settledCalls);
    });

    test("a typed failure is failed, not pending, and a later success replaces it", async () => {
      let outcome: ClipLayoutEvidenceOutcome | null = failure();
      const { session, runtime } = await openSession(null, async () => outcome);
      runtime.advance(2_000);
      await flush();
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("failed");
      outcome = makeLayoutEvidence();
      runtime.advance(5_000);
      await flush();
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("available");
    });

    test("a render settling reads the evidence exactly once, with nothing polling around it", async () => {
      let reads = 0;
      const { session, runtime } = await openSession(makeLayoutEvidence(), async () => {
        reads += 1;
        return makeLayoutEvidence();
      });
      runtime.advance(60_000);
      await flush();
      expect(reads).toBe(0);

      expect(session.dispatch({ type: "preview.refresh-layout-evidence" })).toEqual({ accepted: true });
      await flush();
      expect(reads).toBe(1);
      runtime.advance(60_000);
      await flush();
      expect(reads).toBe(1);
    });

    test("partial coverage followed by an export settling leads to full coverage", async () => {
      const partial = { ...makeLayoutEvidence(), rangeEndSec: 25 };
      let reads = 0;
      const { session, runtime } = await openSession(partial, async () => {
        reads += 1;
        return makeLayoutEvidence();
      });
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("available");
      expect(session.getSnapshot().preview.layoutEvidence).toMatchObject({ rangeEndSec: 25 });
      // Partial is available and nothing polls for it.
      runtime.advance(60_000);
      await flush();
      expect(reads).toBe(0);

      session.dispatch({ type: "preview.refresh-layout-evidence" });
      await flush();
      expect(reads).toBe(1);
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("available");
      expect(session.getSnapshot().preview.layoutEvidence).toMatchObject({ rangeEndSec: 44 });
    });

    test("a settle that finds a failure keeps the measured evidence", async () => {
      const { session } = await openSession(makeLayoutEvidence(), async () => failure());
      session.dispatch({ type: "preview.refresh-layout-evidence" });
      await flush();
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("available");
      expect(session.getSnapshot().preview.layoutEvidence).toMatchObject({ rangeEndSec: 44 });
    });

    test("no evidence reads as pending while a render is in flight, unprepared when none is, and flips both ways", async () => {
      const { session, runtime, layout } = await openSession(null, async () => null);
      // Before the first read nothing says a render is not coming.
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("pending");
      expect(session.getSnapshot().preview.layoutPreparing).toBe(true);

      layout.preparing = false;
      runtime.advance(2_000);
      await flush();
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("unprepared");
      expect(session.getSnapshot().preview.layoutPreparing).toBe(false);

      // An export starts: the Studio re-reads once, and the clip is pending again.
      layout.preparing = true;
      session.dispatch({ type: "preview.refresh-layout-evidence" });
      await flush();
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("pending");
    });

    test("unprepared, then an export starts, then it settles into available", async () => {
      let evidence: ClipLayoutEvidenceOutcome | null = null;
      const { session, runtime, layout } = await openSession(null, async () => evidence);
      layout.preparing = false;
      runtime.advance(2_000);
      await flush();
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("unprepared");

      layout.preparing = true;
      session.dispatch({ type: "preview.refresh-layout-evidence" });
      await flush();
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("pending");

      evidence = makeLayoutEvidence();
      layout.preparing = false;
      session.dispatch({ type: "preview.refresh-layout-evidence" });
      await flush();
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("available");
    });

    test("a typed failure is failed whether or not anything is in flight", async () => {
      const { session, runtime, layout } = await openSession(null, async () => failure());
      layout.preparing = false;
      runtime.advance(2_000);
      await flush();
      expect(session.getSnapshot().preview.layoutEvidenceStatus).toBe("failed");
    });

    test("a settle during a read reads once more, so the result cannot predate it", async () => {
      const reads: Array<ReturnType<typeof deferred<ClipLayoutEvidenceOutcome | null>>> = [];
      const { session } = await openSession(makeLayoutEvidence(), () => {
        const read = deferred<ClipLayoutEvidenceOutcome | null>();
        reads.push(read);
        return read.promise;
      });
      session.dispatch({ type: "preview.refresh-layout-evidence" });
      session.dispatch({ type: "preview.refresh-layout-evidence" });
      session.dispatch({ type: "preview.refresh-layout-evidence" });
      expect(reads).toHaveLength(1);
      reads[0]!.resolve(null);
      await flush();
      expect(reads).toHaveLength(2);
      reads[1]!.resolve(null);
      await flush();
      expect(reads).toHaveLength(2);
    });
  });

  test("bounds proxy readiness polling", async () => {
    const cloud = makeDocument();
    const runtime = new ManualRuntime();
    let polls = 0;
    const session = createStudioEditingSession(
      {
        userId: "user",
        projectId: "project",
        clipId: "clip",
        cloudRevision: 3,
        document: cloud,
        segments: [],
        preview: {
          sourceUrl: "https://cdn.example.com/source.mp4",
          sourcePurged: false,
          proxy: null,
          layoutEvidence: null,
        },
      },
      makeDeterministicDependencies(cloud, {
        runtime,
        preview: {
          fetchProxyStatus: async () => {
            polls += 1;
            return {
              previewUrl: null,
              previewStartSec: 0,
              previewDurationSec: null,
              waveformPeaksUrl: null,
            };
          },
        },
      }),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");

    for (let attempt = 0; attempt < 45; attempt += 1) {
      runtime.advance(5_000);
      await Promise.resolve();
    }
    expect(polls).toBe(45);

    // Then one read every 30 s for as long as a preparation may run (45 minutes), and no more.
    runtime.advance(5_000);
    await Promise.resolve();
    expect(polls).toBe(45);
    for (let attempt = 0; attempt < 200; attempt += 1) {
      runtime.advance(30_000);
      await Promise.resolve();
    }
    expect(polls).toBe(45 + 90);
    expect(session.getSnapshot().preview.proxy).toBeNull();
  });

  const READY = { previewUrl: "https://cdn.example.com/late.mp4", previewStartSec: 6, previewDurationSec: 38, waveformPeaksUrl: "/preview-peaks?v=late" };
  const NOT_READY = { previewUrl: null, previewStartSec: 0, previewDurationSec: null, waveformPeaksUrl: null };
  const flush = async () => {
    for (let tick = 0; tick < 12; tick += 1) await Promise.resolve();
  };
  async function open(preview: { layoutEvidence?: ReturnType<typeof makeLayoutEvidence>; sourcePurged?: boolean } = {}) {
    const cloud = makeDocument();
    const runtime = new ManualRuntime();
    const server = { proxyReady: false, evidenceReady: false, preparing: true, proxyReads: 0, layoutReads: 0 };
    const session = createStudioEditingSession(
      {
        userId: "user", projectId: "project", clipId: "clip", cloudRevision: 3, document: cloud, segments: [],
        preview: { sourceUrl: "https://cdn.example.com/source.mp4", sourcePurged: false, proxy: null, layoutEvidence: null, ...preview },
      },
      makeDeterministicDependencies(cloud, {
        runtime,
        preview: {
          fetchProxyStatus: async () => {
            server.proxyReads += 1;
            return server.proxyReady ? READY : NOT_READY;
          },
          fetchLayout: async () => {
            server.layoutReads += 1;
            return { evidence: server.evidenceReady ? makeLayoutEvidence() : null, preparing: server.preparing };
          },
        },
      }),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
    const run = async (ms: number) => {
      for (let elapsed = 0; elapsed < ms; elapsed += 1_000) {
        runtime.advance(1_000);
        await flush();
      }
    };
    return { session, server, run };
  }

  describe("a long clip's proxy that is ready after twelve minutes", () => {
    test("is adopted with the layout evidence, while the render that needed both still runs", async () => {
      const { session, server, run } = await open();
      await run(12 * 60_000);
      expect(session.getSnapshot().preview.proxy).toBeNull();
      server.proxyReady = server.evidenceReady = true;
      session.dispatch({ type: "preview.refresh-layout-evidence" });
      await flush();
      expect(session.getSnapshot().preview.proxy?.url).toBe(READY.previewUrl);
    });

    test("is adopted within 30 s when no evidence comes with it", async () => {
      const { session, server, run } = await open();
      await run(12 * 60_000);
      server.proxyReady = true;
      await run(31_000);
      expect(session.getSnapshot().preview.proxy?.url).toBe(READY.previewUrl);
    });

    test("is read once when the preparation settles", async () => {
      const { server, run, session } = await open();
      await run(12 * 60_000);
      const before = server.proxyReads;
      server.preparing = false;
      session.dispatch({ type: "preview.refresh-layout-evidence" });
      await flush();
      expect(server.proxyReads).toBe(before + 1);
    });

    test("a new preparation starts over a poll that had stopped", async () => {
      const { session, server, run } = await open();
      server.preparing = false;
      await run(60 * 60_000);
      const stopped = server.proxyReads;
      await run(5 * 60_000);
      expect(server.proxyReads).toBe(stopped);

      server.preparing = true;
      session.dispatch({ type: "preview.refresh-layout-evidence" });
      await run(10_000);
      expect(server.proxyReads).toBeGreaterThan(stopped);
      server.proxyReady = true;
      await run(10_000);
      expect(session.getSnapshot().preview.proxy?.url).toBe(READY.previewUrl);
    });
  });

  describe("the poll that says when a preparation starts", () => {
    test("goes on while a clip with evidence needs its proxy, and stops once the proxy is adopted", async () => {
      const { session, server, run } = await open({ layoutEvidence: makeLayoutEvidence() });
      server.preparing = false;
      server.evidenceReady = true;
      await run(60 * 60_000);
      // Another session starts a preparation, and its proxy is ready twelve minutes later, before the render ends.
      server.preparing = true;
      await run(12 * 60_000);
      server.proxyReady = true;
      await run(31_000);
      expect(session.getSnapshot().preview.proxy?.url).toBe(READY.previewUrl);
      const reads = [server.proxyReads, server.layoutReads];
      await run(10 * 60_000);
      expect([server.proxyReads, server.layoutReads]).toEqual(reads);
    });

    test("evidence the session already has does not start the proxy reads over", async () => {
      const { server, run } = await open({ layoutEvidence: makeLayoutEvidence() });
      server.preparing = false;
      server.evidenceReady = true;
      await run(60 * 60_000);
      const reads = server.proxyReads;
      await run(10 * 60_000);
      expect(server.proxyReads).toBe(reads);
    });

    test("never runs for a clip whose source is gone", async () => {
      const { server, run } = await open({ sourcePurged: true });
      await run(60 * 60_000);
      expect([server.proxyReads, server.layoutReads]).toEqual([0, 0]);
    });
  });

  test("ignores a proxy response from a closed session generation", async () => {
    const cloud = makeDocument();
    const runtime = new ManualRuntime();
    const poll = deferred<{
      previewUrl: string | null;
      previewStartSec: number;
      previewDurationSec: number | null;
      waveformPeaksUrl: string | null;
    }>();
    const session = createStudioEditingSession(
      {
        userId: "user",
        projectId: "project",
        clipId: "clip",
        cloudRevision: 3,
        document: cloud,
        segments: [],
        preview: {
          sourceUrl: "https://cdn.example.com/source.mp4",
          sourcePurged: false,
          proxy: null,
          layoutEvidence: null,
        },
      },
      makeDeterministicDependencies(cloud, {
        runtime,
        preview: {
          fetchProxyStatus: () => poll.promise,
        },
      }),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
    runtime.advance(8_000);

    await session.perform({ type: "close", reason: "navigation" });
    poll.resolve({
      previewUrl: "https://cdn.example.com/late.mp4",
      previewStartSec: 6,
      previewDurationSec: 38,
      waveformPeaksUrl: "/preview-peaks?v=late",
    });
    await Promise.resolve();

    expect(session.getSnapshot().status).toBe("closed");
    expect(session.getSnapshot().preview.proxy).toBeNull();
  });

  test("a read-only session plays original source immediately when no proxy exists", async () => {
    const cloud = makeDocument();
    const session = createStudioEditingSession(
      {
        userId: "user",
        projectId: "project",
        clipId: "clip",
        cloudRevision: 3,
        document: cloud,
        segments: [],
        preview: {
          sourceUrl: "https://cdn.example.com/source.mp4",
          sourcePurged: false,
          proxy: null,
          layoutEvidence: null,
        },
      },
      makeDeterministicDependencies(cloud, { ownership: "reader" }),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
    expect(session.getSnapshot().preview.activeAsset).toEqual({
      kind: "source",
      url: "https://cdn.example.com/source.mp4",
      offsetSec: 0,
    });
  });

  test("never reuses assets invalidated before takeover refreshed the cloud head", async () => {
    const original = makeDocument();
    const remote = makeDocument(4, 46);
    const session = createStudioEditingSession(
      {
        userId: "user",
        projectId: "project",
        clipId: "clip",
        cloudRevision: 3,
        document: original,
        segments: [],
        preview: {
          sourceUrl: "https://cdn.example.com/source.mp4",
          sourcePurged: false,
          proxy: {
            url: "https://cdn.example.com/original.mp4",
            startSec: 6,
            durationSec: 38,
            waveformPeaksUrl: "/preview-peaks?v=original",
          },
          layoutEvidence: makeLayoutEvidence(),
        },
      },
      makeDeterministicDependencies(original, {
        ownership: "reader",
        headDocument: remote,
        headRevision: 4,
      }),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");

    expect(await session.perform({ type: "take-over" })).toMatchObject({
      kind: "ownership-acquired",
      cloudRevision: 4,
    });
    expect(session.getSnapshot().document).toMatchObject({
      clipStartSec: 4,
      clipEndSec: 46,
    });

    await session.perform({
      type: "trim",
      startSec: 10,
      endSec: 40,
      transcriptSlice: [],
      segments: [],
    });

    expect(session.getSnapshot().preview.proxy).toBeNull();
    expect(session.getSnapshot().preview.waveformPeaksUrl).toBeNull();
    // The proxy window moved, but evidence is source-time and stays.
    expect(session.getSnapshot().preview.layoutEvidence).not.toBeNull();
  });

  test("rejects a proxy status whose playable window does not cover the current clip", async () => {
    const cloud = makeDocument(10, 40);
    const runtime = new ManualRuntime();
    const session = createStudioEditingSession(
      {
        userId: "user",
        projectId: "project",
        clipId: "clip",
        cloudRevision: 3,
        document: cloud,
        segments: [],
        preview: {
          sourceUrl: "https://cdn.example.com/source.mp4",
          sourcePurged: false,
          proxy: null,
          layoutEvidence: null,
        },
      },
      makeDeterministicDependencies(cloud, {
        runtime,
        preview: {
          fetchProxyStatus: async () => ({
            previewUrl: "https://cdn.example.com/narrow.mp4",
            previewStartSec: 12,
            previewDurationSec: 20,
            waveformPeaksUrl: "/preview-peaks?v=narrow",
          }),
        },
      }),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
    session.dispatch({ type: "preview.refresh-proxy" });
    for (let tick = 0; tick < 6; tick += 1) await Promise.resolve();
    expect(session.getSnapshot().preview.proxy).toBeNull();
    expect(session.getSnapshot().preview.activeAsset.kind).toBe("source");
  });

  test("slows proxy polling when nothing is preparing and wakes immediately on refresh-proxy", async () => {
    const cloud = makeDocument();
    const runtime = new ManualRuntime();
    const proxyPolls: Array<ReturnType<typeof deferred<{
      previewUrl: string | null;
      previewStartSec: number;
      previewDurationSec: number | null;
      waveformPeaksUrl: string | null;
    }>>> = [];
    const session = createStudioEditingSession(
      {
        userId: "user",
        projectId: "project",
        clipId: "clip",
        cloudRevision: 3,
        document: cloud,
        segments: [],
        preview: {
          sourceUrl: "https://cdn.example.com/source.mp4",
          sourcePurged: false,
          proxy: null,
          layoutEvidence: null,
        },
      },
      makeDeterministicDependencies(cloud, {
        runtime,
        preview: {
          fetchProxyStatus: () => {
            const poll = deferred<{
              previewUrl: string | null;
              previewStartSec: number;
              previewDurationSec: number | null;
              waveformPeaksUrl: string | null;
            }>();
            proxyPolls.push(poll);
            return poll.promise;
          },
          fetchLayout: async () => ({ evidence: null, preparing: false }),
        },
      }),
    );
    await waitForSnapshot(session, (snapshot) => snapshot.status === "ready");
    // At 2 s both initial reads fire; layout reports preparing: false.
    runtime.advance(2_000);
    for (let tick = 0; tick < 6; tick += 1) await Promise.resolve();
    expect(proxyPolls).toHaveLength(1);
    proxyPolls[0]!.resolve({ previewUrl: null, previewStartSec: 0, previewDurationSec: null, waveformPeaksUrl: null });
    for (let tick = 0; tick < 6; tick += 1) await Promise.resolve();

    // Idle clip does not fire another proxy poll after 10 s (slow cadence is 30 s).
    runtime.advance(10_000);
    expect(proxyPolls).toHaveLength(1);

    // Push wake checks immediately; a second wake while in flight queues one follow-up read.
    session.dispatch({ type: "preview.refresh-proxy" });
    session.dispatch({ type: "preview.refresh-proxy" });
    expect(proxyPolls).toHaveLength(2);
    proxyPolls[1]!.resolve({ previewUrl: null, previewStartSec: 0, previewDurationSec: null, waveformPeaksUrl: null });
    for (let tick = 0; tick < 6; tick += 1) await Promise.resolve();
    expect(proxyPolls).toHaveLength(3);
    proxyPolls[2]!.resolve({
      previewUrl: "https://cdn.example.com/ready.mp4",
      previewStartSec: 6,
      previewDurationSec: 38,
      waveformPeaksUrl: "/preview-peaks?v=ready",
    });
    await waitForSnapshot(session, (snapshot) => snapshot.preview.activeAsset.kind === "proxy");
    expect(session.getSnapshot().preview.proxy?.url).toBe("https://cdn.example.com/ready.mp4");
  });

  test("degrades to unavailable when neither proxy nor source URL exists", () => {
    const session = createStudioEditingSession({
      document: makeDocument(),
      segments: [],
      preview: {
        sourceUrl: null,
        sourcePurged: true,
        proxy: null,
        layoutEvidence: null,
      },
    });
    expect(session.getSnapshot().preview.activeAsset).toEqual({
      kind: "unavailable",
      url: null,
      offsetSec: 0,
    });
  });
});
