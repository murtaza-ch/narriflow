import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema, type FinishingSettings } from "@narriflow/validators";
import { ExpectedDomainFailureError } from "./expected-domain-failure";
import { createGenerationSetup, type GenerationSetup, type SetupPack } from "./generation-setup";

const CREATOR = { actorUserId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-0000000000aa" };
const EDITOR = { actorUserId: "00000000-0000-4000-8000-000000000002", workspaceId: CREATOR.workspaceId };
const PROJECT = "00000000-0000-4000-8000-0000000000b1";

const FINISH_TOP_3 = finishingSettingsSchema.parse({ topClips: 3, delivery: "ready_to_review" });
const FINISH_TOP_5 = finishingSettingsSchema.parse({ topClips: 5, delivery: "ready_to_review" });
const setup = (finishing: FinishingSettings | null, clipCountTarget = 10): GenerationSetup => ({
  contentPack: buildGenerationContentPack({ clipCountTarget }),
  languageCode: "en",
  finishing,
});

/**
 * One Project with the draft pack Commit wrote, in memory. `commit` and
 * `writeDraft` apply the same predicate as the Prisma store (the latest pack
 * is still an unbound draft), atomically. Starting a generation binds the
 * pack to one run per pack and freezes its Finishing once, as the Project's
 * creator, the way `freezePackFinishing` does from either side.
 */
function harness(options: { ingestStatus?: string; gate?: Promise<void> } = {}) {
  const project = { ingestStatus: options.ingestStatus ?? "downloading", createdByUserId: CREATOR.actorUserId, languageCode: null as string | null };
  const pack: { id: string; draft: boolean; contentPack: GenerationSetup["contentPack"]; finishing: FinishingSettings | null } = {
    id: "pack-1",
    draft: true,
    contentPack: buildGenerationContentPack(),
    finishing: null,
  };
  const runs: Array<{ id: string; packId: string }> = [];
  const frozen = new Map<string, { actorUserId: string | null; settings: FinishingSettings }>();
  const admitted: Array<{ actorUserId: string; finishing: FinishingSettings }> = [];
  const triggers: string[] = [];

  const read = (): SetupPack => ({ id: pack.id, draft: pack.draft, contentPack: pack.contentPack, finishing: pack.finishing, languageCode: project.languageCode });
  const start = (): { workflowRunId: string } => {
    const runId = `run-for-${pack.id}`;
    if (!runs.some((run) => run.id === runId)) runs.push({ id: runId, packId: pack.id });
    if (pack.finishing && !frozen.has(runId)) frozen.set(runId, { actorUserId: project.createdByUserId, settings: pack.finishing });
    return { workflowRunId: runId };
  };
  const writeWhileDraft = (value: GenerationSetup, draft: boolean) => {
    if (!pack.draft || runs.some((run) => run.packId === pack.id)) return false;
    Object.assign(pack, { contentPack: value.contentPack, finishing: value.finishing, draft });
    project.languageCode = value.languageCode;
    return true;
  };

  const service = createGenerationSetup({
    notFound: () => new Error("project_not_found"),
    async admitFinishing(scope, finishing) {
      admitted.push({ actorUserId: scope.actorUserId, finishing });
      await options.gate;
    },
    async trigger(_scope, _projectId, committed) {
      triggers.push(JSON.stringify(committed));
      return start();
    },
    store: {
      project: async () => project,
      latestRunId: async () => runs.at(-1)?.id ?? null,
      latestPack: async () => read(),
      writeDraft: async (_scope, _projectId, value) => writeWhileDraft(value, true),
      commit: async (_scope, _projectId, value) => writeWhileDraft(value, false),
      ingestStatus: async () => project.ingestStatus,
    },
  });

  return {
    service,
    project,
    pack,
    runs,
    frozen,
    admitted,
    triggers,
    /** The ingest worker: once ready, it hands a committed pack to generation. */
    ingestReady() {
      project.ingestStatus = "ready";
      if (!pack.draft) start();
    },
  };
}

describe("Configure commits Finishing once", () => {
  test("Configure first: the pack, language and Finishing commit together, and ingest freezes that Finishing as the creator", async () => {
    const h = harness();
    expect(await h.service.finalize(CREATOR, PROJECT, setup(FINISH_TOP_3))).toEqual({ started: false, ingestStatus: "downloading", finishing: "committed" });
    expect(h.pack).toMatchObject({ draft: false, finishing: FINISH_TOP_3 });
    expect(h.project.languageCode).toBe("en");
    expect(h.admitted).toEqual([{ actorUserId: CREATOR.actorUserId, finishing: FINISH_TOP_3 }]);

    h.ingestReady();
    expect([...h.frozen.values()]).toEqual([{ actorUserId: CREATOR.actorUserId, settings: FINISH_TOP_3 }]);
  });

  test("ingest first: finalize starts the generation itself with the committed pack, which freezes the Finishing once", async () => {
    const h = harness({ ingestStatus: "ready" });
    const result = await h.service.finalize(CREATOR, PROJECT, setup(FINISH_TOP_3));
    expect(result).toEqual({ started: true, ingestStatus: "ready", workflowRunId: "run-for-pack-1", finishing: "committed" });
    expect(h.triggers).toHaveLength(1);
    // The ingest worker acknowledging the same generation later changes nothing.
    h.ingestReady();
    expect(h.runs).toHaveLength(1);
    expect([...h.frozen.values()]).toEqual([{ actorUserId: CREATOR.actorUserId, settings: FINISH_TOP_3 }]);
  });

  test("a reloaded draft keeps its Finishing, and switching it off clears it from the draft", async () => {
    const h = harness();
    expect(await h.service.saveDraft(CREATOR, PROJECT, setup(FINISH_TOP_3, 6))).toBe(true);
    expect(h.pack).toMatchObject({ draft: true, finishing: FINISH_TOP_3 });
    // Nothing is accepted by a draft write.
    expect(h.admitted).toHaveLength(0);

    expect(await h.service.saveDraft(CREATOR, PROJECT, setup(null, 6))).toBe(true);
    expect(h.pack).toMatchObject({ draft: true, finishing: null });
    expect(await h.service.finalize(CREATOR, PROJECT, setup(null, 6))).toEqual({ started: false, ingestStatus: "downloading" });
    expect(h.pack.finishing).toBeNull();
  });

  test("a draft write after the commit never reopens or rewrites the committed settings", async () => {
    const h = harness();
    await h.service.finalize(CREATOR, PROJECT, setup(FINISH_TOP_3, 8));
    expect(await h.service.saveDraft(CREATOR, PROJECT, setup(null, 4))).toBe(false);
    expect(h.pack).toMatchObject({ draft: false, finishing: FINISH_TOP_3 });
    expect(h.pack.contentPack.clipCountTarget).toBe(8);
  });

  test("a retry after a lost response adopts what the first finalize committed, without accepting again", async () => {
    const h = harness();
    const first = await h.service.finalize(CREATOR, PROJECT, setup(FINISH_TOP_3, 8));
    // The response is lost; the person tries again, even with other settings.
    const retry = await h.service.finalize(CREATOR, PROJECT, setup(FINISH_TOP_5, 4));
    expect(retry).toEqual(first);
    expect(h.pack).toMatchObject({ finishing: FINISH_TOP_3 });
    expect(h.pack.contentPack.clipCountTarget).toBe(8);
    expect(h.admitted).toHaveLength(1);

    h.ingestReady();
    const afterReady = await h.service.finalize(CREATOR, PROJECT, setup(FINISH_TOP_5, 4));
    expect(afterReady).toEqual({ started: true, ingestStatus: "ready", workflowRunId: "run-for-pack-1" });
  });

  test("two concurrent finalizers: one transition wins and both start the same frozen settings", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const h = harness({ ingestStatus: "ready", gate });
    // Both read the draft and pass acceptance before either commits.
    const a = h.service.finalize(CREATOR, PROJECT, setup(FINISH_TOP_3, 8));
    const b = h.service.finalize(CREATOR, PROJECT, setup(FINISH_TOP_5, 4));
    await Promise.resolve();
    release();
    const [first, second] = await Promise.all([a, b]);
    expect(h.admitted).toHaveLength(2);
    expect(first.workflowRunId).toBe("run-for-pack-1");
    expect(second.workflowRunId).toBe(first.workflowRunId);
    expect(h.runs).toHaveLength(1);
    expect(h.pack).toMatchObject({ draft: false, finishing: FINISH_TOP_3 });
    // Every start was handed the one committed pack.
    expect(new Set(h.triggers).size).toBe(1);
    expect([...h.frozen.values()]).toEqual([{ actorUserId: CREATOR.actorUserId, settings: FINISH_TOP_3 }]);
  });
});

describe("only the import's creator commits Finishing", () => {
  test("anyone else finalizing gets the import without Finishing and is told why", async () => {
    const h = harness({ ingestStatus: "ready" });
    const result = await h.service.finalize(EDITOR, PROJECT, setup(FINISH_TOP_3));
    expect(result).toMatchObject({ started: true, finishing: "dropped_not_creator" });
    expect(h.pack).toMatchObject({ draft: false, finishing: null });
    expect(h.admitted).toHaveLength(0);
    expect(h.frozen.size).toBe(0);
  });

  test("a refused acceptance commits nothing, so the person can change the settings and try again", async () => {
    const h = harness();
    const refusing = createGenerationSetup({
      notFound: () => new Error("project_not_found"),
      admitFinishing: async () => {
        throw new ExpectedDomainFailureError({ code: "plan_feature_required", kind: "payment_required", message: "Finishing needs Pro" });
      },
      trigger: async () => ({ workflowRunId: "never" }),
      store: {
        project: async () => h.project,
        latestRunId: async () => null,
        latestPack: async () => ({ ...h.pack, languageCode: null }),
        writeDraft: async () => true,
        commit: async () => {
          throw new Error("must not commit");
        },
        ingestStatus: async () => "ready",
      },
    });
    await expect(refusing.finalize(CREATOR, PROJECT, setup(FINISH_TOP_3))).rejects.toMatchObject({ code: "plan_feature_required" });
    expect(h.pack.draft).toBe(true);
  });
});
