import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import { buildGenerationContentPack, finishingSettingsSchema, type GenerationDraft } from "@narriflow/validators";
import { brandTemplateService } from "./brand-template.service";
import { IngestJobLifecycle } from "./ingest-job-lifecycle";
import * as operationReceipts from "./operation-receipt-runtime";
import { ProcessingUsage } from "./processing-usage";
import { projectRetentionService } from "./project-retention.service";
import { projectService } from "./project.service";
import { packageRunKey } from "./render-run-kind";
import { withServiceEnvironment } from "./runtime-environment";
import { prismaUploadSessionPersistence } from "./upload-session.service";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";
import { workspaceService } from "./workspace.service";

/**
 * The production intake and start paths that write a Content Pack, run over a
 * fake at the Prisma boundary. Collaborators outside the write (usage, the
 * ingest queue, run admission) are stubbed on their classes; the write itself
 * is the service's own code. Where only the pack write matters, the ingest
 * enqueue that follows it stops the transaction.
 */

const SCOPE = { actorUserId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-0000000000aa" };
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const PACK = "00000000-0000-4000-8000-0000000000d1";
const RUN = "00000000-0000-4000-8000-0000000000e1";
const RECIPE = { id: "00000000-0000-4000-8000-0000000000c1", revision: 3 };
const FINISHING = finishingSettingsSchema.parse({ topClips: 3, copyPlatforms: ["tiktok"] });
const STOP = "stopped after the pack write";

const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of restores.splice(0)) spy.mockRestore();
});
function stub<T extends object, K extends keyof T>(target: T, key: K, implementation: T[K]) {
  const spy = spyOn(target, key as never).mockImplementation(implementation as never);
  restores.push(spy);
  return spy;
}

function member() {
  stub(workspaceService, "requireActor", (async () => ({ ...SCOPE, workspaceOwnerUserId: SCOPE.actorUserId, pricingTier: "pro" })) as never);
}

/** Raw queries the paths take: the execution epoch answers; locks and row locks return nothing. */
async function rawQuery(query: TemplateStringsArray | { strings: readonly string[] }) {
  const sql = Array.isArray(query) ? query.join("?") : (query as { strings: readonly string[] }).strings.join("?");
  if (sql.includes('"ExecutionEpoch"')) return [{ epoch: 1, admissionOpen: true }];
  if (sql.includes('FROM "User"')) return [{ id: SCOPE.actorUserId }];
  return [];
}

function inDatabase<T>(client: Record<string, unknown>, run: () => Promise<T>) {
  const database = createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) });
  return withServiceEnvironment({ R2_BUCKET: "test-bucket" }, () => withDatabaseScope(database, run));
}

function projectRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PROJECT,
    workspaceId: SCOPE.workspaceId,
    createdByUserId: SCOPE.actorUserId,
    folderId: null,
    title: "Episode 12",
    sourceMediaUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    sourceType: "youtube",
    sourceProvider: "youtube",
    sourceInput: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    sourceStorageKey: null,
    sourceMimeType: null,
    sourceSizeBytes: null,
    sourceDurationSeconds: null,
    sourceProbe: null,
    languageCode: "en",
    brandProfileId: null,
    brandTemplateId: null,
    ingestStatus: "queued",
    ingestErrorCode: null,
    ingestCompletedAt: null,
    notifyOnComplete: true,
    retentionPolicyKey: null,
    expiresAt: null,
    createdAt: new Date("2026-11-28T00:00:00Z"),
    ...overrides,
  };
}

/** The Commit's ingest job: its acquisition names the pack the Commit wrote. */
const commitJob = { id: "job-1", payload: { acquisition: { audioPolicy: "pending_pack", contentPackId: PACK } } };

describe("a replayed browser Commit", () => {
  test("answers with the draft the first Commit stored, never the retry's settings", async () => {
    member();
    stub(IngestJobLifecycle.prototype, "queueExecutionWithinTransaction", (async () => null) as never);
    // The first Commit stored a portrait clip import with Finishing on; its answer was lost.
    const stored = { contentPack: buildGenerationContentPack({ defaultAspectRatio: "9:16", maxClips: 6 }), languageCode: "en", finishing: { state: "on", settings: FINISHING, recipe: RECIPE, reviewRoundsOnlyInAutopilot: false } };
    const client = {
      project: { findUnique: async () => ({ ...projectRow(), ingestJobs: [commitJob] }) },
      contentPack: { findFirst: async () => ({ id: PACK, projectId: PROJECT, ...stored.contentPack, draft: true, finishing: null, configureDraft: { version: 1, languageCode: "en", finishing: stored.finishing } }) },
      $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({ $queryRaw: rawQuery }),
    };
    // The retry carries the form as changed since: landscape, caption-only, no Finishing.
    const retry: GenerationDraft = { contentPack: buildGenerationContentPack({ mode: "caption_only", defaultAspectRatio: "16:9" }), languageCode: "auto", finishing: null };
    const answer = await inDatabase(client, () =>
      projectService.queueLinkIngest(SCOPE, { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", commitToken: "00000000-0000-4000-8000-0000000000f1" }, { draft: retry }),
    );
    expect("draft" in answer && answer.draft).toEqual({ ...stored, version: 1 });
  });
});

describe("a replayed browser Commit after a newer generation", () => {
  test("answers with the draft of the pack that Commit wrote, not the Project's latest pack", async () => {
    member();
    stub(IngestJobLifecycle.prototype, "queueExecutionWithinTransaction", (async () => null) as never);
    const stored = { contentPack: buildGenerationContentPack({ maxClips: 6 }), languageCode: "en", finishing: null };
    const committedPack = { id: PACK, projectId: PROJECT, ...stored.contentPack, draft: false, finishing: null, configureDraft: { version: 2, languageCode: "en", finishing: null } };
    // An explicit generation through REST since wrote a newer pack, with no Configure record.
    const newerPack = { id: "00000000-0000-4000-8000-0000000000d2", projectId: PROJECT, ...buildGenerationContentPack({ maxClips: 3 }), draft: false, finishing: null, configureDraft: null };
    const reads: unknown[] = [];
    const client = {
      project: { findUnique: async () => ({ ...projectRow(), ingestJobs: [commitJob] }) },
      contentPack: {
        findFirst: async (query: { where: { id?: string; projectId: string } }) => {
          reads.push(query.where);
          return query.where.id === PACK ? committedPack : newerPack;
        },
      },
      $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({ $queryRaw: rawQuery }),
    };
    const answer = await inDatabase(client, () =>
      projectService.queueLinkIngest(SCOPE, { url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", commitToken: "00000000-0000-4000-8000-0000000000f1" }, { draft: { ...stored, languageCode: "en" } }),
    );
    expect("draft" in answer && answer.draft).toEqual({ ...stored, version: 2 });
    expect(reads).toEqual([{ id: PACK, projectId: PROJECT }]);
  });
});

/** The Project page's start over a pack committed at 6 clips in French whose start was refused; `form` is what the page sends. */
async function startCommittedPack(form: { contentPack: ReturnType<typeof buildGenerationContentPack>; languageCode: string | null }) {
    member();
    stub(ProcessingUsage.prototype, "settle", (async () => ({ outcome: "settled" })) as never);
    const admitted: unknown[] = [];
    stub(WorkflowRunLifecycle.prototype, "admitTranscript", (async (input: unknown) => {
      admitted.push(input);
      return { id: RUN, created: true };
    }) as never);
    const frozen: unknown[] = [];
    const pack = {
      id: PACK,
      projectId: PROJECT,
      ...buildGenerationContentPack({ maxClips: 6 }),
      draft: false,
      finishing: FINISHING,
      defaultAspectRatio: "9:16",
      autopilotRuleId: null,
      autopilotAuthority: null,
      configureDraft: { version: 2, languageCode: "fr", finishing: { state: "on", settings: FINISHING, recipe: RECIPE, reviewRoundsOnlyInAutopilot: false } },
    };
    const tx = {
      $queryRaw: rawQuery,
      project: {
        findFirst: async () => ({ id: PROJECT }),
        findFirstOrThrow: async () => ({ ingestStatus: "ready", transcript: null }),
      },
      workflowRun: {
        // Nothing to reuse: the start was refused, so no run exists.
        findFirst: async () => null,
        findUnique: async () => ({ contentPackId: PACK, stage: "stt", projectId: PROJECT }),
      },
      contentPack: {
        findFirst: async () => ({ ...pack, project: { languageCode: "fr" }, _count: { workflowRuns: 0 } }),
        findUnique: async () => ({ ...pack, project: { id: PROJECT, workspaceId: SCOPE.workspaceId, createdByUserId: SCOPE.actorUserId } }),
      },
      generationFinishing: {
        createMany: async ({ data }: { data: unknown[] }) => {
          frozen.push(...data);
          return { count: 1 };
        },
      },
    };
    const client = {
      $transaction: async (work: (client: unknown) => Promise<unknown>) => work(tx),
      workflowEvent: { aggregate: async () => ({ _max: { seq: 4 } }) },
    };
    const start = inDatabase(client, () => projectService.triggerGeneration(SCOPE, PROJECT, { ...form, forceRegenerate: false }, "page-start-1"));
    return { start, admitted, frozen };
}

describe("the Project page's start", () => {
  test("starts a committed pack whose start was refused as committed, with its Finishing, when the page sends those settings", async () => {
    const { start, admitted, frozen } = await startCommittedPack({ contentPack: buildGenerationContentPack({ maxClips: 6 }), languageCode: "fr" });
    expect(await start).toMatchObject({ workflowRunId: RUN });
    expect(admitted).toEqual([expect.objectContaining({ contentPackId: PACK, contentPack: undefined, languageCode: undefined })]);
    expect(frozen).toEqual([expect.objectContaining({ originRunId: RUN, actorUserId: SCOPE.actorUserId, settings: expect.objectContaining({ topClips: 3, copyPlatforms: ["tiktok"] }) })]);
  });

  test("refuses other settings for a committed pack instead of starting it without them", async () => {
    for (const form of [
      { contentPack: buildGenerationContentPack({ maxClips: 4 }), languageCode: "fr" },
      { contentPack: buildGenerationContentPack({ maxClips: 6 }), languageCode: "en" },
    ]) {
      const { start, admitted, frozen } = await startCommittedPack(form);
      await expect(start).rejects.toMatchObject({ code: "generation_settings_committed", kind: "conflict" });
      expect(admitted).toHaveLength(0);
      expect(frozen).toHaveLength(0);
      for (const spy of restores.splice(0)) spy.mockRestore();
    }
  });
});

describe("intake pack writes carry Finishing", () => {
  test("an RSS import writes its pack with the Finishing and Recipe it was accepted with", async () => {
    member();
    stub(brandTemplateService, "resolveSnapshotForUser", (async () => null) as never);
    stub(projectRetentionService, "assignmentForWorkspace", (async () => null) as never);
    stub(ProcessingUsage.prototype, "reserve", (async () => undefined) as never);
    stub(IngestJobLifecycle.prototype, "enqueue", (async () => {
      throw new Error(STOP);
    }) as never);
    const packs: Array<Record<string, unknown>> = [];
    const tx = {
      $queryRaw: rawQuery,
      project: { create: async ({ data }: { data: Record<string, unknown> }) => ({ ...projectRow(), ...data }) },
      contentPack: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          packs.push(data);
          return { id: PACK, draft: false, ...data };
        },
      },
    };
    const client = { $transaction: async (work: (client: unknown) => Promise<unknown>) => work(tx) };
    const contentPack = buildGenerationContentPack({ maxClips: 7 });
    await expect(
      inDatabase(client, () =>
        projectService.importResolvedRssEpisodes(
          SCOPE,
          { rssUrl: "https://feeds.example.com/show.xml", episodes: [{ id: "ep-12", title: "Episode 12", enclosureUrl: "https://cdn.example.com/ep12.mp3" }] },
          { generationContext: { contentPack, languageCode: "en", finishing: FINISHING, recipe: RECIPE } },
        ),
      ),
    ).rejects.toThrow(STOP);
    expect(packs).toHaveLength(1);
    expect(packs[0]).toMatchObject({ projectId: expect.any(String), maxClips: 7, finishing: FINISHING, recipe: RECIPE });
  });

  test("an Upload Session's hand-off writes its pack with the Finishing and Recipe the session was opened with", async () => {
    stub(IngestJobLifecycle.prototype, "enqueue", (async () => {
      throw new Error(STOP);
    }) as never);
    const contentPack = buildGenerationContentPack({ maxClips: 5 });
    const session = {
      id: "00000000-0000-4000-8000-000000000051",
      status: "finalizing",
      reconciliationAttemptId: null,
      workspaceId: SCOPE.workspaceId,
      actorUserId: SCOPE.actorUserId,
      preallocatedProjectId: PROJECT,
      title: "Episode 12",
      fileName: "episode-12.mp4",
      storageKey: "uploads/episode-12.mp4",
      brandTemplateId: null,
      brandSnapshot: null,
      brandProfileId: null,
      brandProfileSnapshot: null,
      createdAt: new Date("2026-11-28T00:00:00Z"),
      generationSettings: { notifyOnComplete: true, languageCode: "en", contentPack, finishing: FINISHING, recipe: RECIPE },
    };
    const packs: Array<Record<string, unknown>> = [];
    const tx = {
      $queryRaw: rawQuery,
      uploadSession: { findUnique: async () => session },
      workspace: { findUniqueOrThrow: async () => ({ pricingTier: "pro" }) },
      project: { create: async ({ data }: { data: Record<string, unknown> }) => data },
      contentPack: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          packs.push(data);
          return { id: PACK, draft: false, ...data };
        },
      },
    };
    const client = { uploadSession: { findUnique: async () => session }, $transaction: async (work: (client: unknown) => Promise<unknown>) => work(tx) };
    await expect(
      inDatabase(client, () =>
        prismaUploadSessionPersistence.handoff({
          executionEpoch: 1,
          sessionId: session.id,
          queuedJobId: "00000000-0000-4000-8000-000000000061",
          verifiedSizeBytes: 1024,
          verifiedContentType: "video/mp4",
          verifiedEtag: "etag",
          reconciliationAttemptId: null,
          updatedAt: new Date("2026-11-28T00:01:00Z"),
        }),
      ),
    ).rejects.toThrow(STOP);
    expect(packs).toHaveLength(1);
    expect(packs[0]).toMatchObject({ projectId: PROJECT, maxClips: 5, finishing: FINISHING, recipe: RECIPE });
  });
});

test("a fresh generation waits for the Project's own work, and never for an Editor Package", async () => {
  member();
  stub(ProcessingUsage.prototype, "settle", (async () => ({ outcome: "settled" })) as never);
  stub(WorkflowRunLifecycle.prototype, "admitTranscript", (async () => { throw new Error(STOP); }) as never);
  const regenerate = async (live: string[]) => {
    const tx = {
      $queryRaw: rawQuery,
      project: { findFirst: async () => ({ id: PROJECT, ingestStatus: "ready", transcript: { status: "completed" } }) },
      workflowRun: {
        findFirst: async ({ where }: { where: { status: unknown; NOT?: { idempotencyKey: { startsWith: string } } } }) => {
          const run = live.find((key) => !where.NOT || !key.startsWith(where.NOT.idempotencyKey.startsWith));
          return run ? { id: RUN } : null;
        },
      },
      clipRender: { findFirst: async () => null },
    };
    stub(operationReceipts, "getOperationReceiptExecutor", (() => ({ execute: ({ mutate }: { mutate(tx: unknown): Promise<unknown> }) => mutate(tx) })) as never);
    return inDatabase({}, () => projectService.triggerGeneration(SCOPE, PROJECT,
      { contentPack: buildGenerationContentPack({ maxClips: 6 }), languageCode: "en", forceRegenerate: true }, "again", { mutation: { clientIdempotencyKey: "again" } as never }));
  };
  await expect(regenerate([packageRunKey(PROJECT)])).rejects.toThrow(STOP);
  await expect(regenerate([packageRunKey(PROJECT), `export:${PROJECT}:0`])).rejects.toMatchObject({ code: "project_has_active_workflow" });
});
