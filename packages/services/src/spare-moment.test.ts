import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createDatabaseTestContext } from "@narriflow/db/testing";
import { Prisma, type PrismaClient } from "@prisma/client";
import { buildGenerationContentPack, studioEditsSchema, type TranscriptUtterance } from "@narriflow/validators";
import { buildDetectedClipRows, prepareDetectedClipSeed } from "./clip-detection-persistence";
import * as clipPreparation from "./clip-preparation";
import { ClipService } from "./clip.service";
import { bindServiceTestEnvironment } from "./runtime-test-support";
import { decodeSpareMoment, encodeSpareMoment } from "./spare-moment";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";

const WORKSPACE = "00000000-0000-4000-8000-0000000000a1";
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const DETECTION = "00000000-0000-4000-8000-0000000000d1";
const SPARE = "00000000-0000-4000-8000-0000000000e1";
const MUSIC = "b1000000-0000-4000-8000-000000000001";
const ana = { workspaceId: WORKSPACE, actorUserId: "00000000-0000-4000-8000-000000000001" };
const ben = { workspaceId: WORKSPACE, actorUserId: "00000000-0000-4000-8000-000000000002" };

const slice: TranscriptUtterance[] = [{
  index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 10, endSec: 30, text: "So we go", confidence: null,
  words: [{ word: "So", startSec: 10, endSec: 11, confidence: null }, { word: "we", startSec: 11, endSec: 12, confidence: null }, { word: "go", startSec: 12, endSec: 30, confidence: null }],
}];
function prepared(options: { music?: boolean; cues?: boolean } = {}) {
  const kit = options.music ? { version: 1, profileId: "4d119c8d-acde-4d95-82a4-0e61210e61db", profileRevision: 3, name: "Kit", identity: {}, voice: {}, approvalRule: "none", style: null,
    audio: { music: [{ assetId: MUSIC, title: "Kit track", durationSec: 120 }], sfx: [] } } : null;
  const seed = prepareDetectedClipSeed({ brandSnapshot: null, brandProfileSnapshot: kit, sourceDurationSeconds: 60 }, buildGenerationContentPack({}), { pauseRanges: null, audioEvents: null, languageCode: "en" });
  return buildDetectedClipRows({ projectId: PROJECT, workflowRunId: DETECTION, seed, utterances: slice, llmMeta: { provider: "openai", model: "m", totalTokensUsed: 1 }, clips: [{
    startSec: 10, endSec: 30, title: "Why we go", hookText: "So we go", payoffText: null, reasoning: "r", category: "story", platformFit: ["tiktok"],
    hookStrengthScore: 50, emotionalIntensityScore: 50, storyCompletenessScore: 50, pacingScore: 50, durationOptimalityScore: 50,
    viralityScore: 71, tiktokScore: 50, youtubeScore: 50, instagramScore: 50, transcriptSlice: slice, emphasisWords: ["go"],
    ...(options.cues ? { brollCues: [{ atSec: 1, query: "road", reason: "motion" }] } : {}),
  }] })[0]!;
}
const stored = (options?: Parameters<typeof prepared>[0]) => JSON.parse(JSON.stringify(encodeSpareMoment(prepared(options)))) as Prisma.JsonObject;

type Row = Record<string, any>;
/** The where shapes these commands use. Relation filters are access checks, which the project table answers. */
function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, want]) => {
    if (["project", "clip", "workspace", "AND"].includes(key) || want === undefined) return true;
    if (key === "OR") return (want as Row[]).some((item) => matches(row, item));
    if (want && typeof want === "object" && !(want instanceof Date)) return want.in ? want.in.includes(row[key]) : true;
    return (row[key] ?? null) === want;
  });
}

/** One Project over in-memory tables. A transaction that throws leaves them as they were, like PostgreSQL. */
function fixture(options: { music?: boolean; live?: boolean; ingestStatus?: string } = {}) {
  const state = {
    epochOpen: true, accessible: true, log: [] as string[], wakes: [] as string[], isolation: [] as Array<string | null>,
    clip: [{ id: "00000000-0000-4000-8000-0000000000c1", projectId: PROJECT, workflowRunId: DETECTION, index: 4 }] as Row[],
    clipRender: [] as Row[], operationReceipt: [] as Row[],
    spareMoment: [{ id: SPARE, projectId: PROJECT, workflowRunId: DETECTION, rank: 0, clip: stored(options) }] as Row[],
    workflowRun: [{ id: DETECTION, projectId: PROJECT, stage: "moment_detection", status: "completed", idempotencyKey: "d", contentPack: { defaultAspectRatio: "1:1", maxClips: 3 },
      selectionSummary: { deliveredClipIds: ["00000000-0000-4000-8000-0000000000c1"], clipsDelivered: 1, spareMoments: 1, belowFloor: true, uncheckedWindows: 2, emptyLengths: [] } }] as Row[],
  };
  type Table = "clip" | "clipRender" | "operationReceipt" | "spareMoment" | "workflowRun";
  const clash = () => new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" });
  const insert = (name: Table, data: Row) => {
    const row = { id: crypto.randomUUID(), ...(name === "clipRender" ? { workflowRunId: null } : {}), ...data };
    if (name === "clip" && state.clip.some((clip) => clip.id === row.id || clip.workflowRunId === row.workflowRunId && clip.index === row.index)) throw clash();
    state[name].push(row);
    return row;
  };
  const table = (name: Table) => {
    const find = async ({ where }: Row) => {
      const key = Object.keys(where).find((item) => item.includes("_"));
      return state[name].find((row) => matches(row, key ? where[key] : where)) ?? null;
    };
    return {
      findFirst: find, findUnique: find,
      findUniqueOrThrow: async (query: Row) => { const row = await find(query); if (!row) throw new Error(`${name} missing`); return row; },
      findMany: async ({ where }: Row) => state[name].filter((row) => matches(row, where)),
      count: async ({ where }: Row) => state[name].filter((row) => matches(row, where)).length,
      create: async ({ data }: Row) => insert(name, data),
      createMany: async ({ data }: Row) => { for (const row of data) insert(name, row); return { count: data.length }; },
      updateMany: async ({ where, data }: Row) => { const rows = state[name].filter((row) => matches(row, where)); for (const row of rows) Object.assign(row, data); return { count: rows.length }; },
      delete: async ({ where }: Row) => { state[name] = state[name].filter((row) => !matches(row, where)); },
    };
  };
  const project = { id: PROJECT, workspaceId: WORKSPACE, ingestStatus: options.ingestStatus ?? "downloading", workflowEventSeq: 7, sourceDurationSeconds: 60, sourceProbe: null, workspace: { pricingTier: "creator" } };
  const client = {
    $queryRaw: async (first: TemplateStringsArray | Prisma.Sql, ...values: unknown[]) => {
      const sql = Array.isArray(first) ? (first as unknown as string[]).join("?") : (first as Prisma.Sql).text;
      if (sql.includes("pg_advisory_xact_lock_shared")) { state.log.push("library lock"); return [{ locked: false }]; }
      if (sql.includes('"ExecutionEpoch"')) { state.log.push("epoch"); return [{ epoch: 1, admissionOpen: state.epochOpen }]; }
      if (sql.includes("pg_advisory_xact_lock")) {
        const name = String(values[0]);
        state.log.push(name.includes("add_spare_moment") ? "receipt lock" : name.startsWith("processing_usage") ? "usage lock" : "project admission lock");
        return [{ locked: false }];
      }
      if (sql.includes('FROM "Project"')) { state.log.push("project row"); return []; }
      if (sql.includes("databaseNow")) return [{ databaseNow: new Date() }];
      if (sql.includes("clock_timestamp()")) return [{ now: new Date() }];
      if (sql.includes('"userId" IS NULL')) { state.log.push("library rows"); return options.live ? [{ id: MUSIC }] : []; }
      if (sql.includes('FROM "SpareMoment"')) return state.spareMoment.map(({ id, clip }) => ({ id, title: clip.title, firstLine: clip.hookText, score: clip.viralityScore, startSec: clip.startSec, endSec: clip.endSec, deletedRanges: clip.deletedRanges, sceneBlocks: clip.sceneBlocks }));
      return [];
    },
    $transaction: async (run: (tx: unknown) => Promise<unknown>, settings?: { isolationLevel?: string }) => {
      state.isolation.push(settings?.isolationLevel ?? null);
      const before = structuredClone(state);
      try { return await run({ ...client }); } catch (error) { Object.assign(state, before, { log: state.log }); throw error; }
    },
    project: { findFirst: async () => (state.accessible ? project : null), findUnique: async () => project, findUniqueOrThrow: async () => project },
    completionCallback: { findMany: async () => [] },
    renderGroupMember: { findMany: async ({ where }: Row) => where.clipRenderId.in.map((clipRenderId: string) => ({ clipRenderId })) },
    clipRender: table("clipRender"), operationReceipt: table("operationReceipt"), spareMoment: table("spareMoment"), workflowRun: table("workflowRun"),
    clip: {
      ...table("clip"),
      findMany: async (query: Row) => (await table("clip").findMany(query)).map((row) => ({ ...row, renders: state.clipRender.filter((render) => render.clipId === row.id && !render.exportVariantId) })),
      findFirst: async (query: Row) => { const row = await table("clip").findFirst(query); return row && { editorRevision: 0, status: "detected", previewStorageKey: null, createdAt: new Date(0), project, ...row, brollCues: row.brollCues === Prisma.JsonNull ? null : row.brollCues,
        renders: [] }; },
      aggregate: async ({ where }: Row) => ({ _max: { index: state.clip.filter((row) => matches(row, where)).reduce<number | null>((max, row) => Math.max(max ?? 0, row.index), null) } }),
    },
  };
  // The run insert and the dispatch ledger are SQL of their own; what matters here is which run is admitted and woken.
  restores.push(
    spyOn(WorkflowRunLifecycle.prototype as any, "admitWithinTransaction").mockImplementation((async (_tx: unknown, input: Row) => ({ id: insert("workflowRun", { ...input, status: "queued", deploymentEpoch: 1, renderWorkSetFrozenAt: null }).id, created: true })) as never),
    spyOn(WorkflowRunLifecycle.prototype, "dispatchRunWithinTransaction").mockImplementation((async (_tx: unknown, id: string) => { state.wakes.push(id); return { reference: { dispatchId: id } }; }) as never),
  );
  const context = createDatabaseTestContext();
  context.client = client as unknown as PrismaClient;
  const asked: string[] = [];
  const service = new ClipService({ authorizeActor: async (_scope, capability) => { asked.push(capability); }, libraryOwner: async () => ({ userId: null, workspaceId: WORKSPACE }) });
  const bound = <Args extends unknown[], T>(run: (...args: Args) => Promise<T>) => bindServiceTestEnvironment(context.bind(run));
  const renderRuns = () => state.workflowRun.filter((run) => run.stage === "clip_rendering");
  const activeRun = (data: Row = {}) => insert("workflowRun", { projectId: PROJECT, stage: "clip_rendering", status: "running", idempotencyKey: "other", deploymentEpoch: 1, renderWorkSetFrozenAt: null, ...data });
  return { state, client, asked, activeRun, renderRuns,
    add: bound((actor = ana, id = SPARE) => service.addSpareMoment(actor, PROJECT, id)), list: bound(() => service.listSpareMoments(ana, PROJECT)), facts: bound(() => service.listClipReviewFacts(ana, PROJECT)) };
}
const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of restores.splice(0)) spy.mockRestore(); });

describe("the stored row", () => {
  test("comes back as the same Clip columns, with and without B-roll cues", () => {
    for (const cues of [false, true]) {
      const { projectId: _project, workflowRunId: _run, index: _index, ...row } = prepared({ cues });
      expect(stored({ cues })).toMatchObject({ version: 1, brollCues: cues ? [{ query: "road" }] : null });
      expect(decodeSpareMoment(stored({ cues }))).toEqual(row as never);
    }
    expect(decodeSpareMoment(stored()).brollCues).toBe(Prisma.JsonNull);
  });
  test("of another version is refused", () => {
    expect(() => decodeSpareMoment({ ...stored(), version: 2 })).toThrow("spare_moment_version_unsupported");
    expect(() => decodeSpareMoment(null)).toThrow("spare_moment_version_unsupported");
  });
});

describe("adding a spare moment", () => {
  test("makes the Clip with the spare's id after the run's last clip, and one render in the run's shape", async () => {
    const f = fixture();
    const added = await f.add();
    expect(f.asked.slice(0, 2)).toEqual(["content.edit", "processing.consume"]);
    expect(added.clip).toMatchObject({ id: SPARE, projectId: PROJECT, index: 5, title: "Why we go", hookText: "So we go", viralityScore: 71 });
    expect(f.state.spareMoment).toEqual([]);
    expect(f.renderRuns()).toMatchObject([{ id: added.workflowRunId, status: "queued" }]);
    expect(f.state.clipRender).toMatchObject([{ clipId: SPARE, aspectRatio: "ratio_1_1", resolution: "1080p", status: "pending", workflowRunId: added.workflowRunId }]);
    expect(f.state.wakes).toEqual([added.workflowRunId!]);
    expect(f.state.operationReceipt).toMatchObject([{ command: "add_spare_moment", clientIdempotencyKey: SPARE, resourceType: "workflow_run", resourceId: added.workflowRunId,
      result: { selection: [{ id: f.state.clipRender[0]!.id, clipId: SPARE, deferredToDrain: false }], response: { workflowRunId: added.workflowRunId, clipCount: 1, variantCount: 1 } } }]);
  });

  test("takes the locks in the shared order, the library lock first and only for a row that names a library file", async () => {
    const plain = fixture();
    await plain.add();
    expect(plain.state.log.slice(0, 6)).toEqual(["epoch", "receipt lock", "epoch", "usage lock", "project admission lock", "project row"]);
    const named = fixture({ music: true });
    await named.add();
    expect(named.state.log.slice(0, 8)).toEqual(["library lock", "epoch", "receipt lock", "epoch", "usage lock", "project admission lock", "project row", "library rows"]);
  });

  test("refuses a ready Project without a usable source video, and lets a render wait for a video still being imported", async () => {
    const live = spyOn(clipPreparation, "projectHasLiveSource").mockImplementation(async () => false);
    restores.push(live);
    const gone = fixture({ ingestStatus: "ready" });
    await expect(gone.add()).rejects.toMatchObject({ code: "source_unavailable", kind: "unprocessable" });
    expect(gone.renderRuns()).toEqual([]);
    expect(gone.state.spareMoment).toHaveLength(1);
    expect((await fixture({ ingestStatus: "downloading" }).add()).workflowRunId).not.toBeNull();
    live.mockImplementation(async () => true);
    expect((await fixture({ ingestStatus: "ready" }).add()).workflowRunId).not.toBeNull();
  });

  test("drops library media that was deleted since the run, and keeps what is live", async () => {
    const blocks = (row: Row) => studioEditsSchema.parse(row.studioEdits).music.blocks.length;
    const gone = fixture({ music: true });
    expect(blocks(gone.state.spareMoment[0]!.clip)).toBe(1);
    expect(blocks((await gone.add()).clip)).toBe(0);
    expect(blocks((await fixture({ music: true, live: true }).add()).clip)).toBe(1);
  });

  test("retried after a lost wake, wakes the unfrozen run it joined and admits nothing more", async () => {
    const f = fixture(), run = f.activeRun();
    expect((await f.add()).workflowRunId).toBe(run.id);
    expect(f.state.clipRender).toMatchObject([{ workflowRunId: run.id, status: "pending" }]);
    f.state.wakes = [];
    expect((await f.add()).workflowRunId).toBe(run.id);
    expect(f.state.wakes).toEqual([run.id]);
    expect([f.state.clip.length, f.state.clipRender.length, f.renderRuns().length, f.state.operationReceipt.length]).toEqual([2, 1, 1, 1]);
  });

  test("retried after a frozen run settled into its drain, wakes that drain", async () => {
    const f = fixture(), parent = f.activeRun({ renderWorkSetFrozenAt: new Date() });
    await f.add();
    expect(f.state.clipRender).toMatchObject([{ status: "pending", workflowRunId: null }]);
    expect(f.state.operationReceipt[0]!.result.selection).toMatchObject([{ deferredToDrain: true }]);
    f.state.workflowRun.find((run) => run.id === parent.id)!.status = "completed";
    const drain = f.activeRun({ idempotencyKey: `drain-${parent.id}`, status: "queued" });
    f.state.clipRender[0]!.workflowRunId = drain.id;
    f.state.wakes = [];
    expect((await f.add()).workflowRunId).toBe(parent.id);
    expect(f.state.wakes).toEqual([drain.id]);
  });

  test("retried after its render finished, leaves the finished render alone", async () => {
    const f = fixture(), { workflowRunId } = await f.add();
    f.state.workflowRun.find((run) => run.id === workflowRunId)!.status = "completed";
    Object.assign(f.state.clipRender[0]!, { status: "completed", storageKey: "renders/one.mp4" });
    f.state.wakes = [];
    expect((await f.add()).workflowRunId).toBe(workflowRunId);
    expect(f.state.wakes).toEqual([]);
    expect(f.state.clipRender).toMatchObject([{ status: "completed", storageKey: "renders/one.mp4" }]);
  });

  test("by a second member returns the Clip the first one added and admits nothing", async () => {
    const f = fixture();
    await f.add(ana);
    f.state.wakes = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const second = await f.add(ben);
      expect(second).toMatchObject({ clip: { id: SPARE }, workflowRunId: null });
    }
    expect(f.state.wakes).toEqual([]);
    expect([f.state.clip.length, f.state.clipRender.length, f.renderRuns().length]).toEqual([2, 1, 1]);
    expect(f.state.operationReceipt[1]).toMatchObject({ actorUserId: ben.actorUserId, resourceType: "clip", resourceId: SPARE });
  });

  test("while admission is closed is refused and keeps the spare; an accepted one still replays", async () => {
    const f = fixture();
    f.state.epochOpen = false;
    await expect(f.add()).rejects.toMatchObject({ code: "execution_admission_closed" });
    expect([f.state.spareMoment.length, f.state.clip.length, f.state.operationReceipt.length]).toEqual([1, 1, 0]);
    f.state.epochOpen = true;
    const { workflowRunId } = await f.add();
    f.state.epochOpen = false;
    expect((await f.add()).workflowRunId).toBe(workflowRunId);
  });

  test("that clashes with a clip made by hand at the same index is a retryable conflict, never a replay", async () => {
    const f = fixture(), aggregate = f.client.clip.aggregate;
    // The other clip committed between the index read and the insert.
    f.client.clip.aggregate = async () => ({ _max: { index: 3 } });
    await expect(f.add()).rejects.toMatchObject({ code: "spare_moment_conflict", kind: "conflict" });
    expect([f.state.spareMoment.length, f.state.clip.length, f.state.clipRender.length, f.state.operationReceipt.length, f.state.wakes.length]).toEqual([1, 1, 0, 0, 0]);
    f.client.clip.aggregate = aggregate;
    expect((await f.add()).clip.index).toBe(5);
  });

  test("that PostgreSQL aborts for a deadlock is a retryable conflict too, and keeps the spare", async () => {
    const f = fixture(), aggregate = f.client.clip.aggregate;
    f.client.clip.aggregate = async () => { throw new Prisma.PrismaClientKnownRequestError("deadlock", { code: "P2034", clientVersion: "test" }); };
    await expect(f.add()).rejects.toMatchObject({ code: "spare_moment_conflict", kind: "conflict" });
    expect([f.state.spareMoment.length, f.state.clip.length, f.state.operationReceipt.length]).toEqual([1, 1, 0]);
    f.client.clip.aggregate = aggregate;
    expect((await f.add()).clip.id).toBe(SPARE);
  });

  test("that is gone, whose Clip was deleted, or whose Project is not accessible is refused with a typed error", async () => {
    const f = fixture();
    await expect(f.add(ana, crypto.randomUUID())).rejects.toMatchObject({ code: "spare_moment_unavailable", kind: "missing" });
    await f.add(ana);
    await f.add(ben);
    f.state.clip = f.state.clip.filter((clip) => clip.id !== SPARE);
    for (const actor of [ana, ben]) await expect(f.add(actor)).rejects.toMatchObject({ code: "spare_moment_unavailable" });
    const hidden = fixture();
    hidden.state.accessible = false;
    await expect(hidden.add()).rejects.toMatchObject({ code: "project_not_found" });
    expect(hidden.state.spareMoment).toHaveLength(1);
  });
});

describe("reading spare moments", () => {
  test("lists the fields a row shows and what the installed run delivered", async () => {
    const f = fixture();
    expect(await f.list()).toEqual({
      spareMoments: [{ id: SPARE, title: "Why we go", durationSec: 20, score: 71, firstLine: "So we go" }],
      selection: { maxClips: 3, clipsDelivered: 1, belowFloor: true, uncheckedWindows: 2, emptyLengths: [] },
      emptyRun: null,
    });
    f.state.accessible = false;
    // One snapshot: a run installed between the reads cannot pair its notes with the moments it replaced.
    expect(f.state.isolation).toEqual(["RepeatableRead"]);
    await expect(f.list()).rejects.toMatchObject({ code: "project_not_found" });
  });
  test("the clip list counts the ones still there", async () => {
    const f = fixture();
    f.state.clip = [];
    expect(await f.facts()).toEqual({ items: [], nextCursor: null, moreMoments: 1 });
    await f.add();
    f.state.clip = [];
    expect((await f.facts()).moreMoments).toBe(0);
  });
  test("a Project with no finished detection run has none and no result facts", async () => {
    const f = fixture();
    f.state.spareMoment = [];
    f.state.workflowRun = [];
    expect(await f.list()).toEqual({ spareMoments: [], selection: null, emptyRun: null });
  });
  test("a run that found no clip says what it missed, apart from what the installed run delivered", async () => {
    const f = fixture();
    const emptyLengths = [{ range: "30_to_59s", reason: "no_cut" }, { range: "5_to_10m", reason: "search_failed" }];
    f.state.workflowRun.unshift({ id: "00000000-0000-4000-8000-0000000000d2", projectId: PROJECT, stage: "moment_detection", status: "failed", errorCode: "no_clips_detected", idempotencyKey: "e", contentPack: { maxClips: 5 },
      selectionSummary: { deliveredClipIds: [], clipsDelivered: 0, spareMoments: 0, belowFloor: false, uncheckedWindows: 1, emptyLengths } });
    expect(await f.list()).toMatchObject({ selection: { maxClips: 3, clipsDelivered: 1, uncheckedWindows: 2 }, emptyRun: { uncheckedWindows: 1, emptyLengths } });
    // Any other failure has no summary to read.
    f.state.workflowRun[0] = { ...f.state.workflowRun[0], errorCode: "selection_window_failed", selectionSummary: null };
    expect((await f.list()).emptyRun).toBeNull();
  });
});
