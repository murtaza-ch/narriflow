import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { buildGenerationContentPack, USER_ERROR_MESSAGES } from "@narriflow/validators";
import * as mediaCleanup from "./media-cleanup";
import * as libraryIndex from "./library-index";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";

const PROJECT = "00000000-0000-4000-8000-000000000001", RUN = "00000000-0000-4000-8000-000000000002", ATTEMPT = "00000000-0000-4000-8000-000000000003", PACK_ID = "00000000-0000-4000-8000-000000000004";

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); setSystemTime(); });

/** Completes a transcript whose row names `previous`, and returns what was admitted for cleanup. */
async function complete(previous: string | null, next: string | null) {
  const admitted: unknown[] = [], stored: unknown[] = [];
  const tx = {
    $queryRaw: async () => [],
    workflowRun: {
      findFirst: async () => ({ id: RUN, idempotencyKey: "auto", deploymentEpoch: 1, contentPackId: null }),
      upsert: async () => ({ id: "child", attemptId: null }), updateMany: async () => ({ count: 1 }),
      findUnique: async () => null, findUniqueOrThrow: async () => ({ id: "child" }),
    },
    transcript: {
      findUnique: async () => ({ workflowAttemptId: ATTEMPT, providerJobId: null, providerModel: "scribe_v2", rawStorageKey: previous }),
      upsert: async ({ update }: { update: { rawStorageKey: string | null } }) => { stored.push(update.rawStorageKey); return { id: "transcript" }; },
    },
    project: { updateMany: async () => ({ count: 1 }) },
  };
  spies.push(spyOn(mediaCleanup, "admitMediaCleanupObligations").mockImplementation((async (_tx: unknown, rows: unknown[]) => { admitted.push(...rows); return rows.length; }) as never));
  spies.push(spyOn(libraryIndex, "queueLibraryIndex").mockImplementation((async () => {}) as never));
  const lifecycle = new WorkflowRunLifecycle({ prisma: {} as never });
  for (const [method, answer] of [["appendEvent", { id: "event" }], ["emitFinishedOperations", undefined], ["dispatchRunWithinTransaction", { reference: { dispatchId: "child-dispatch" } }]] as const)
    spies.push(spyOn(lifecycle as never, method as never).mockImplementation((async () => answer) as never));
  await (lifecycle as unknown as { completeTranscriptWithin(...args: unknown[]): Promise<string> }).completeTranscriptWithin(tx,
    { workflowRunId: RUN, projectId: PROJECT, stage: "stt", attemptId: ATTEMPT, attemptCount: 1 },
    { provider: "elevenlabs", providerModel: "scribe_v2", providerJobId: null, languageCode: "en", languageConfidence: 1, text: "", utterances: [], speakerCount: 0, durationSeconds: 10, rawStorageKey: next }, {});
  expect(stored).toEqual([next]);
  return admitted;
}

test("transcribing again schedules the replaced raw result for deletion, which nothing names any more", async () => {
  setSystemTime(new Date("2026-12-15T10:00:00.000Z"));
  // A delivery that started before the first one settled may still be storing the old key.
  const cleanup = { origin: "transcript_replacement", cleanupClass: "transcript_raw", projectId: PROJECT, objectKey: "projects/p/transcripts/old.json",
    notBefore: new Date("2026-12-15T11:01:00.000Z") };
  expect(await complete("projects/p/transcripts/old.json", "projects/p/transcripts/new.json")).toEqual([cleanup]);
  // Supplied captions have no raw result of their own.
  expect(await complete("projects/p/transcripts/old.json", null)).toEqual([cleanup]);
});

test("a first result, or the same one again, schedules nothing", async () => {
  expect(await complete(null, "projects/p/transcripts/new.json")).toEqual([]);
  expect(await complete("projects/p/transcripts/new.json", "projects/p/transcripts/new.json")).toEqual([]);
});

/** Admits a generation over a stored transcript and reports which run it dispatched and what it wrote. */
async function regenerate(change: { transcript?: Record<string, unknown> | null; project?: Record<string, unknown>; audioId?: string | null; languageCode?: string | null; captionedVideo?: unknown } = {}) {
  const queued: unknown[] = [], languages: unknown[] = [], dispatched: string[] = [], completed: unknown[] = [], children: unknown[] = [], admissions: unknown[] = [];
  const transcript = change.transcript === null ? null : { status: "completed", provider: "elevenlabs", providerModel: "scribe_v3", languageCode: "en", sourceRevision: 1, sourceAudioId: "audio", ...change.transcript };
  const run = { id: RUN, projectId: PROJECT, idempotencyKey: "again", deploymentEpoch: 1, contentPackId: PACK_ID };
  const audioId = change.audioId === undefined ? "audio" : change.audioId;
  const tx = {
    $queryRaw: async () => [],
    contentPack: { create: async () => ({ id: PACK_ID }), findUnique: async () => ({ ...buildGenerationContentPack({ maxClips: 5 }), ...(change.captionedVideo ? { mode: "caption_only", captionedVideo: change.captionedVideo } : {}) }) },
    project: {
      findUniqueOrThrow: async () => ({ languageCode: "en", sourceRevision: 1, sourceProbe: null, ...change.project, transcript }),
      update: async ({ data }: { data: { languageCode: string | null } }) => { languages.push(data.languageCode); },
    },
    sourceAudio: { findUnique: async () => audioId ? { id: audioId } : null },
    transcript: { upsert: async ({ update }: { update: unknown }) => { queued.push(update); } },
    workflowRun: {
      findUnique: async () => null, findFirst: async () => null, findUniqueOrThrow: async () => run,
      upsert: async ({ create }: { create: unknown }) => { children.push(create); return { id: "child", attemptId: null }; },
      updateMany: async ({ where, data }: { where: unknown; data: { status: string } }) => { completed.push({ where, status: data.status }); return { count: 1 }; },
    },
  };
  const lifecycle = new WorkflowRunLifecycle({ prisma: {} as never });
  for (const [method, answer] of [["appendEvent", { id: "event" }], ["lockAdmissionProject", undefined]] as const)
    spies.push(spyOn(lifecycle as never, method as never).mockImplementation((async () => answer) as never));
  spies.push(spyOn(lifecycle as never, "admitWithinTransaction" as never).mockImplementation((async () => { admissions.push(RUN); return { id: RUN, created: true }; }) as never));
  spies.push(spyOn(lifecycle, "dispatchRunWithinTransaction").mockImplementation((async (_tx: unknown, id: string) => { dispatched.push(id); return { reference: { dispatchId: id } }; }) as never));
  const refused = (error: unknown) => ({ error, id: null });
  const admitted = await lifecycle.admitTranscript({ projectId: PROJECT, idempotencyKey: "again", contentPack: buildGenerationContentPack({ maxClips: 5 }),
    ...(change.languageCode === undefined ? { languageCode: "en" } : { languageCode: change.languageCode }), transcriptProvider: "elevenlabs", transcriptProviderModel: "scribe_v3" }, tx as never).catch(refused);
  const error = "error" in admitted ? admitted.error : null;
  if (!error) expect(admitted).toEqual({ id: RUN, created: true });
  return { queued, languages, dispatched, completed, children, admissions, error };
}

test("clips made again from the same audio and language start from the saved transcript", async () => {
  const again = await regenerate();
  expect(again.dispatched).toEqual(["child"]);
  expect(again.completed).toEqual([{ where: { id: RUN, status: "queued" }, status: "completed" }]);
  expect(again.children).toEqual([{ deploymentEpoch: 1, projectId: PROJECT, idempotencyKey: "again__moment_detection", stage: "moment_detection", status: "queued", progress: 0, contentPackId: PACK_ID }]);
  // The transcript stays completed, so a failure later never loses it.
  expect(again.queued).toEqual([]);
  expect(again.languages).toEqual([]);
});

test("a transcript made with automatic detection is kept, whether or not its language was pinned", async () => {
  for (const transcript of [{ providerModel: "scribe_v2", languageCode: "ur" }, { providerModel: "scribe_v2", languageCode: "en" }, { providerModel: "scribe_v3", languageCode: "en" }])
    expect((await regenerate({ project: { languageCode: null }, languageCode: null, transcript })).dispatched).toEqual(["child"]);
});

test("anything that could change the words transcribes again", async () => {
  const changes: Array<Parameters<typeof regenerate>[0]> = [
    { transcript: null }, { transcript: { status: "failed" } }, { transcript: { provider: "supplied_captions", providerModel: null } }, { transcript: { provider: "none", providerModel: null } },
    { transcript: { sourceRevision: 0 } }, { transcript: { sourceAudioId: null } }, { audioId: "other" }, { audioId: null },
    { languageCode: "ur" }, { languageCode: null }, { project: { languageCode: null } },
    { transcript: { providerModel: "scribe_v1" } }, { transcript: { providerModel: null } }, { transcript: { providerModel: "scribe_v2" } },
    { captionedVideo: { framing: "fit", aspectRatios: ["9:16"], resolution: "1080p", captions: { source: "none" } } },
  ];
  for (const change of changes) {
    const again = await regenerate(change);
    expect({ change, dispatched: again.dispatched, queued: again.queued.length, completed: again.completed.length }).toEqual({ change, dispatched: [RUN], queued: 1, completed: 0 });
  }
});

test("a generation that must transcribe is refused while the good transcript is untouched, when the import took no audio", async () => {
  const supplied = { transcript: { provider: "supplied_captions", providerModel: null, sourceAudioId: null }, audioId: null };
  const refused = await regenerate({ ...supplied, project: { ingestStatus: "ready" } });
  expect(refused.error).toMatchObject({ code: "source_audio_unavailable", kind: "unprocessable", message: USER_ERROR_MESSAGES.source_audio_unavailable });
  expect({ queued: refused.queued, languages: refused.languages, dispatched: refused.dispatched, admissions: refused.admissions }).toEqual({ queued: [], languages: [], dispatched: [], admissions: [] });

  // A running import can still bring its audio, and these generations never read it.
  const probe = { durationSec: 10, video: null };
  for (const change of [
    { ...supplied, project: { ingestStatus: "normalizing" } },
    { ...supplied, project: { ingestStatus: "ready", sourceProbe: { ...probe, audio: null } } },
    { ...supplied, project: { ingestStatus: "ready" }, captionedVideo: { framing: "fit", aspectRatios: ["9:16"], resolution: "1080p", captions: { source: "none" } } },
    { project: { ingestStatus: "ready" }, languageCode: "ur" },
  ]) {
    const admitted = await regenerate(change);
    expect({ change, error: admitted.error, dispatched: admitted.dispatched }).toEqual({ change, error: null, dispatched: [RUN] });
  }
});
