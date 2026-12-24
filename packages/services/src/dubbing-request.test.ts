import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { dubTargetLanguageSchema, userErrorMessage, type RequestClipDubInput } from "@narriflow/validators";
import { dubbingService } from "./dubbing.service";
import { withExecutionDispatches } from "./execution-dispatch-runtime";
import * as release from "./media-cleanup-release";
import { ProcessingUsage } from "./processing-usage";
import * as progressOutbox from "./progress-outbox";
import { withServiceEnvironment } from "./runtime-environment";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";
import { workspaceService } from "./workspace.service";

/**
 * What a dub costs, when it is free and what deleting one leaves, over a fake at the Prisma boundary. The
 * lifecycle's locks and hand-offs are stubbed and recorded; the clip document,
 * the segment plan, the price and the voice's identity are the real ones.
 */
const SCOPE = { actorUserId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-0000000000aa" };
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const CLIP = "00000000-0000-4000-8000-0000000000c1";

const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of restores.splice(0)) spy.mockRestore(); });
function stub<T extends object, K extends keyof T>(target: T, key: K, implementation: T[K]) {
  restores.push(spyOn(target, key as never).mockImplementation(implementation as never));
}

const words = (text: string, startSec: number) => text.split(" ").map((word, index) => ({ word, startSec: startSec + index * 0.5, endSec: startSec + index * 0.5 + 0.4, confidence: null }));
function clipRow(options: { endSec?: number; text?: string } = {}) {
  const spoken = words(options.text ?? "This is the first sentence.", 1);
  return {
    id: CLIP, projectId: PROJECT, index: 0, startSec: 0, endSec: options.endSec ?? 45, wholeSource: false, title: null, hookText: "Hook", category: "hook",
    transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "S1", startSec: 1, endSec: spoken.at(-1)!.endSec, text: options.text ?? "This is the first sentence.", confidence: null, words: spoken }] as unknown,
    captionPreset: null, brollUrl: null, brollCues: null, studioEdits: null, deletedRanges: null as unknown, emphasisWords: null, layoutEvidence: null, previewStorageKey: null,
    editorRevision: 3, editorDocumentVersion: 1, sceneBlocks: [], censorSegments: [], llmModel: "model",
    project: { id: PROJECT, workspaceId: SCOPE.workspaceId, sourceRevision: 1, languageCode: "en", transcript: { languageCode: "en" }, sourceDurationSeconds: 600, sourceProbe: null,
      workspace: { pricingTier: "pro" } },
  };
}

type Dub = Record<string, unknown> & { id: string; status: string };
function world(options: { clip?: ReturnType<typeof clipRow>; tier?: string } = {}) {
  const state = { clip: options.clip ?? clipRow(), dubs: [] as Dub[], debits: [] as Array<Record<string, unknown>>, exports: [] as Array<Record<string, unknown>>, events: [] as Array<Record<string, unknown>>, handoffs: 0, released: [] as unknown[] };
  const tier = options.tier ?? "pro";
  const fits = (row: Record<string, unknown>, where: Record<string, unknown>): boolean => Object.entries(where).every(([key, want]) => {
    const value = row[key] ?? null;
    if (want && typeof want === "object") return "in" in want ? (want.in as unknown[]).includes(value) : "not" in want ? value !== want.not : fits((value ?? {}) as Record<string, unknown>, want as Record<string, unknown>);
    return want === undefined || value === want;
  });
  const find = async ({ where: { project, ...where }, select }: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
    if (project) expect(project).toMatchObject({ workspaceId: SCOPE.workspaceId });
    const row = state.dubs.find((dub) => fits(dub, where));
    if (!row || !select?.reuses) return row ?? null;
    // The delete's read, with the dubs around it.
    const players = (id: unknown) => state.dubs.filter((dub) => dub.voiceDubId === id && dub.id !== row.id);
    const voice = state.dubs.find((dub) => dub.id === row.voiceDubId);
    return { ...row, reuses: players(row.id), voiceDub: voice ? { ...voice, reuses: players(voice.id) } : null };
  };
  const tx = {
    $queryRaw: async (query: TemplateStringsArray) => {
      const sql = query.join("?");
      return sql.includes('"ExecutionEpoch"') ? [{ epoch: 1, admissionOpen: true }] : sql.includes("clock_timestamp") ? [{ now: new Date("2026-12-24T10:00:00Z") }] : [];
    },
    workspace: { findUniqueOrThrow: async () => ({ status: "active", ownerUserId: SCOPE.actorUserId, pricingTier: tier }) },
    workspaceMember: { findUnique: async () => null },
    user: { findUnique: async () => ({ deletedAt: null }) },
    clip: { findFirst: async () => ({ ...state.clip, project: { ...state.clip.project, workspace: { pricingTier: tier } } }) },
    workflowRun: { findUniqueOrThrow: async () => ({ deploymentEpoch: 1 }), findFirst: async () => null },
    workflowEvent: { aggregate: async () => ({ _max: { seq: 7 } }) },
    clipDub: {
      findFirst: find, findUniqueOrThrow: find,
      findMany: async ({ where: { project: _project, ...where } }: { where: Record<string, unknown> }) => state.dubs.filter((row) => fits(row, where)),
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(state.dubs.find((row) => row.id === where.id)!, data),
      deleteMany: async ({ where }: { where: { id: { in: string[] } } }) => {
        // A dub goes with the dub whose voice it plays, as the foreign key says.
        state.dubs = state.dubs.filter((row) => ![row.id, row.voiceDubId].some((id) => where.id.in.includes(id as string)));
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: crypto.randomUUID(), provider: "openai", errorCode: null, videoErrorCode: null, translatedText: null, audioStorageKey: null, audioSizeBytes: null, durationSec: null,
          completedAt: null, voiceDubId: null, export: null, createdAt: new Date(), updatedAt: new Date(), ...data } as unknown as Dub;
        state.dubs.push(row);
        return row;
      },
    },
    dubCreditDebit: { create: async ({ data }: { data: Record<string, unknown> }) => void state.debits.push(data) },
    projectAnalyticsEvent: { create: async ({ data }: { data: Record<string, unknown> }) => void state.events.push(data) },
    clipExport: { upsert: async ({ create }: { create: Record<string, unknown> }) => { state.exports.push(create); return { ...create, id: "export-1" }; },
      delete: async ({ where }: { where: { id: string } }) => { for (const dub of state.dubs) if ((dub.export as { id: string } | null)?.id === where.id) dub.export = null; } },
  };
  const client = { ...tx, $transaction: async (work: (value: unknown) => Promise<unknown>) => work(tx) };
  const database = () => createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
  const run = <T>(work: () => Promise<T>) => withServiceEnvironment({ R2_BUCKET: "test-bucket" }, () => withDatabaseScope(database(), () => withExecutionDispatches(work)));

  stub(workspaceService, "requireActor", (async () => ({ ...SCOPE, workspaceOwnerUserId: SCOPE.actorUserId, pricingTier: tier })) as never);
  stub(WorkflowRunLifecycle.prototype, "lockRenderAdmissionWithinTransaction", (async () => ({ epoch: 1, admissionOpen: true })) as never);
  stub(WorkflowRunLifecycle.prototype, "handoffClipExportWithinTransaction", (async () => void state.handoffs++) as never);
  stub(WorkflowRunLifecycle.prototype, "admitWithHandoff", (async (input: Record<string, unknown>, handoff: (value: unknown, run: unknown) => Promise<{ id: string }>) => {
    const run = { id: crypto.randomUUID(), created: true }, dub = await handoff(tx, run);
    state.dubs.find((row) => row.id === dub.id)!.workflowRun = input;
    return { ...run, handoff: dub };
  }) as never);
  stub(release, "releaseExecutionFiles", (async (_tx: unknown, where: Record<string, unknown>) => void state.released.push(where)) as never);
  stub(progressOutbox, "flushProjectProgressDrains", (async () => []) as never);
  stub(ProcessingUsage.prototype, "admitFeatureDebit", (async () => ({ periodStart: new Date("2026-12-01T00:00:00Z"), remainingSeconds: 0 })) as never);

  const input = (overrides: Partial<RequestClipDubInput> = {}): RequestClipDubInput => ({ clipId: CLIP, aspectRatio: "9:16", targetLanguageCode: "es", voice: "marin", quotedCredits: 5, ...overrides });
  return {
    state,
    request: (overrides: Partial<RequestClipDubInput> = {}, key: string = crypto.randomUUID()) => run(() => dubbingService.requestClipDub(SCOPE, PROJECT, key, input(overrides))),
    quote: () => run(() => dubbingService.quoteClipDub(SCOPE, PROJECT, CLIP)),
    remove: (dubId: string) => run(() => dubbingService.deleteDub(SCOPE, PROJECT, dubId)),
    listed: async () => (await run(() => dubbingService.listProjectDubs(SCOPE, PROJECT))).map((dub) => dub.id),
    render: (dubId: string) => run(() => dubbingService.renderDubVideo(SCOPE, PROJECT, dubId)),
    download: (dubId: string) => run(() => dubbingService.getDubDownloadUrl(SCOPE, PROJECT, dubId)),
    /** The dub's video, in one format. */
    video: (dubId: string, status: string) => { state.dubs.find((row) => row.id === dubId)!.export = { id: `video-${dubId}`, status, errorCode: null, variants: [{ status, storageKey: status === "completed" ? `${dubId}.mp4` : null, sizeBytes: null, errorCode: null }] }; },
    /** The accepted dub's voice is ready. */
    complete: () => Object.assign(state.dubs.at(-1)!, { status: "completed", translatedText: "Hola.", audioStorageKey: "execution/1/t/o/audio", audioSizeBytes: 90n, durationSec: 4,
      audioArtifactId: crypto.randomUUID(), timingArtifactId: crypto.randomUUID(), completedAt: new Date() }),
  };
}
const refusal = async (promise: Promise<unknown>) => (await promise.then(() => { throw new Error("expected a refusal"); }, (error: unknown) => error)) as { code: string; message: string };

let warn: { mockRestore(): void };
beforeEach(() => { warn = spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => warn.mockRestore());

describe("the price of a dub", () => {
  test.each([[45, 5], [60, 5], [61, 10], [180, 15]])("a clip of %d seconds costs %d credits", async (endSec, credits) => {
    expect(await world({ clip: clipRow({ endSec }) }).quote()).toEqual({ kind: "priced", credits, freeVoices: [] });
  });

  test("a clip that cannot be dubbed is quoted with the reason", async () => {
    expect(await world({ clip: clipRow({ endSec: 181 }) }).quote()).toMatchObject({ kind: "refused", message: expect.stringContaining("up to 3 minutes") });
    expect(await world({ tier: "creator" }).quote()).toMatchObject({ kind: "refused", message: expect.stringContaining("Pro") });
  });

  test("an accepted dub holds the clip's price, not the browser's", async () => {
    const w = world({ clip: clipRow({ endSec: 90 }) });
    const { dub, workflowRunId } = await w.request({ quotedCredits: 15 });
    expect(dub.status).toBe("queued");
    expect(workflowRunId).toBe(w.state.dubs[0]!.workflowRunId as string);
    expect(w.state.debits).toEqual([expect.objectContaining({ dubId: dub.id, debitSeconds: 600, projectId: PROJECT, clipId: CLIP })]);
  });

  test("a dub that costs more than the person was shown is not started", async () => {
    const w = world({ clip: clipRow({ endSec: 90 }) });
    expect((await refusal(w.request({ quotedCredits: 5 }))).code).toBe("dub_price_changed");
    expect([w.state.dubs, w.state.debits]).toEqual([[], []]);
  });

  test("Creator has no dubbing", async () => {
    expect((await refusal(world({ tier: "creator" }).request())).code).toBe("plan_feature_required");
  });
});

describe("a voice the clip already has is free", () => {
  async function dubbed() {
    const w = world();
    const first = await w.request();
    w.complete();
    return { w, first };
  }

  test("another format plays the same voice, with a video of its own and no charge", async () => {
    const { w, first } = await dubbed();
    expect(await w.quote()).toEqual({ kind: "priced", credits: 5, freeVoices: [{ targetLanguageCode: dubTargetLanguageSchema.parse("es"), voice: "marin" }] });
    const second = await w.request({ aspectRatio: "1:1", quotedCredits: 0 });
    expect(second.workflowRunId).toBeNull();
    expect(second.dub).toMatchObject({ status: "completed", aspectRatio: "1:1", translatedText: "Hola.", hasAudioAsset: true });
    expect(w.state.dubs[1]).toMatchObject({ voiceDubId: first.dub.id, audioStorageKey: "execution/1/t/o/audio", voiceSubjectHash: w.state.dubs[0]!.voiceSubjectHash });
    expect(w.state.debits).toHaveLength(1);
    expect(w.state.exports).toEqual([expect.objectContaining({ dubId: second.dub.id })]);
    expect(w.state.handoffs).toBe(1);
    // It counts as a finished dub at once; an accepted one counts when its voice is ready.
    expect(w.state.events).toEqual([{ projectId: PROJECT, clipId: CLIP, type: "dub_completed", metadata: { languageCode: "es", voice: "marin", aspectRatio: "1:1" } }]);
  });

  test("a new revision with the same words reuses the first voice, never a copy of it", async () => {
    const { w, first } = await dubbed();
    for (const editorRevision of [4, 5]) {
      w.state.clip.editorRevision = editorRevision;
      await w.request({ quotedCredits: 0 });
    }
    expect(w.state.dubs.map((dub) => dub.voiceDubId)).toEqual([null, first.dub.id, first.dub.id]);
    expect(w.state.debits).toHaveLength(1);
  });

  test("the same dub asked for again is the same dub", async () => {
    const { w, first } = await dubbed();
    expect((await w.request()).dub.id).toBe(first.dub.id);
    expect(w.state.dubs).toHaveLength(1);
  });

  test("a request sent again after a lost answer keeps its dub, also when the clip was edited since", async () => {
    const w = world(), key = crypto.randomUUID();
    const first = await w.request({}, key);
    w.complete();
    w.state.clip = { ...clipRow({ text: "This is another sentence." }), editorRevision: 4 };
    expect((await w.request({}, key)).dub.id).toBe(first.dub.id);
    expect(w.state.debits).toHaveLength(1);
    // The next request is for the new words.
    expect((await w.request()).dub.id).not.toBe(first.dub.id);
    expect(w.state.debits).toHaveLength(2);
  });

  test("other words, another language or another voice are a new dub", async () => {
    const { w } = await dubbed();
    w.state.clip = { ...clipRow({ text: "This is another sentence." }), editorRevision: 4 };
    expect((await refusal(w.request({ quotedCredits: 0 }))).code).toBe("dub_price_changed");
    for (const other of [{}, { targetLanguageCode: "fr" as const }, { voice: "cedar" as const }]) await w.request(other);
    expect(w.state.debits).toHaveLength(4);
  });

  test("a failed dub's voice is never reused", async () => {
    const w = world();
    await w.request();
    w.state.dubs[0]!.status = "failed";
    expect(await w.quote()).toMatchObject({ freeVoices: [] });
    await w.request();
    expect(w.state.debits).toHaveLength(2);
  });
});

describe("deleting a dub", () => {
  const voiceFiles = (...runs: unknown[]) => ({ attempt: { dispatch: { subjectKind: "workflow_run", subjectId: { in: runs } } } });
  const videoFile = (...ids: string[]) => ({ storageKey: { in: ids.map((id) => `${id}.mp4`) } });
  async function dubbed() {
    const w = world();
    const { dub } = await w.request();
    w.complete();
    w.video(dub.id, "completed");
    return { w, first: dub.id, run: w.state.dubs[0]!.workflowRunId };
  }

  test("takes its video and its voice, and the same dub costs credits again", async () => {
    const { w, first, run } = await dubbed();
    await w.remove(first);
    expect(w.state.dubs).toEqual([]);
    expect(w.state.released).toEqual([voiceFiles(run), videoFile(first)]);
    expect(await w.quote()).toMatchObject({ credits: 5, freeVoices: [] });
    await w.request();
    expect(w.state.debits).toHaveLength(2);
  });

  test("a voice another dub plays stays, hidden, and the deleted dub can be made again free", async () => {
    const { w, first } = await dubbed();
    const finishedAt = w.state.dubs[0]!.updatedAt;
    const second = (await w.request({ aspectRatio: "1:1", quotedCredits: 0 })).dub.id;
    await w.remove(first);
    expect(await w.listed()).toEqual([second]);
    expect(w.state.dubs[0]).toMatchObject({ id: first, removedAt: expect.any(Date), updatedAt: finishedAt, audioStorageKey: "execution/1/t/o/audio", export: null });
    // Only its video goes: the other dub still plays the voice.
    expect(w.state.released).toEqual([videoFile(first)]);
    for (const gone of [w.remove(first), w.render(first), w.download(first)]) expect((await refusal(gone)).code).toBe("dub_not_found");

    expect(await w.quote()).toMatchObject({ freeVoices: [{ voice: "marin" }] });
    const again = (await w.request({ quotedCredits: 0 })).dub.id;
    expect(await w.listed()).toEqual([second, again]);
    expect(w.state.dubs.at(-1)).toMatchObject({ voiceDubId: first });
    expect(w.state.debits).toHaveLength(1);
  });

  test("a hidden voice goes with the last dub that plays it", async () => {
    const { w, first, run } = await dubbed();
    const second = (await w.request({ aspectRatio: "1:1", quotedCredits: 0 })).dub.id, third = (await w.request({ aspectRatio: "16:9", quotedCredits: 0 })).dub.id;
    await w.remove(first);
    await w.remove(second);
    expect(w.state.dubs.map((dub) => dub.id)).toEqual([first, third]);
    w.state.released = [];
    await w.remove(third);
    expect(w.state.dubs).toEqual([]);
    expect(w.state.released).toContainEqual(voiceFiles(run));
  });

  test("deleting a dub that plays another's voice leaves that dub alone", async () => {
    const { w, first } = await dubbed();
    const second = (await w.request({ aspectRatio: "1:1", quotedCredits: 0 })).dub.id;
    await w.remove(second);
    expect(await w.listed()).toEqual([first]);
    expect(w.state.dubs[0]!.removedAt ?? null).toBeNull();
    expect(w.state.released).toEqual([voiceFiles(), videoFile()]);
  });

  test("the same request sent again after the delete makes the dub again, never the deleted one", async () => {
    const w = world(), key = crypto.randomUUID();
    const first = (await w.request({}, key)).dub.id;
    w.complete();
    await w.request({ aspectRatio: "1:1", quotedCredits: 0 });
    await w.remove(first);
    const replay = (await w.request({ quotedCredits: 0 }, key)).dub;
    expect(replay.id).not.toBe(first);
    expect(w.state.debits).toHaveLength(1);
  });

  test("is refused while the dub, its run or its video is being made; a failed one can go", async () => {
    const w = world();
    const { dub } = await w.request();
    const busy = async () => expect(await refusal(w.remove(dub.id))).toMatchObject({ code: "dub_delete_in_progress", kind: "conflict", message: userErrorMessage("dub_delete_in_progress") });
    await busy();
    w.state.dubs[0]!.status = "processing";
    await busy();
    // The dub failed, and its run has not ended yet: without the dub nothing would end it.
    w.state.dubs[0]!.status = "failed";
    w.state.dubs[0]!.workflowRun = { status: "running" };
    await busy();
    w.state.dubs[0]!.workflowRun = { status: "failed" };
    w.video(dub.id, "rendering");
    await busy();
    w.video(dub.id, "failed");
    await w.remove(dub.id);
    expect(w.state.dubs).toEqual([]);
  });
});
