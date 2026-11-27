import { describe, expect, test } from "bun:test";
import { Prisma } from "@prisma/client";
import {
  buildGenerationContentPack,
  type DraftFinishing,
  FIRST_CONFIGURE_DRAFT_VERSION,
  finishingSettingsSchema,
  type FinishingSettings,
  type StoredGenerationDraft,
} from "@narriflow/validators";
import { ExpectedDomainFailureError } from "./expected-domain-failure";
import { createGenerationSetup } from "./generation-setup";
import { createPrismaGenerationSetupStore } from "./generation-setup-runtime";

const CREATOR = { actorUserId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-0000000000aa" };
const EDITOR = { actorUserId: "00000000-0000-4000-8000-000000000002", workspaceId: CREATOR.workspaceId };
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const RECIPE = { id: "00000000-0000-4000-8000-0000000000c1", revision: 4 };

const FINISH_TOP_3 = finishingSettingsSchema.parse({ topClips: 3, delivery: "ready_to_review" });
const FINISH_TOP_5 = finishingSettingsSchema.parse({ topClips: 5, delivery: "ready_to_review" });
const on = (settings: FinishingSettings): DraftFinishing => ({ state: "on", settings, recipe: RECIPE, reviewRoundsOnlyInAutopilot: false });
const off = (settings: FinishingSettings): DraftFinishing => ({ ...on(settings), state: "off" });
const setup = (finishing: DraftFinishing | null, clipCountTarget = 10): StoredGenerationDraft => ({
  contentPack: buildGenerationContentPack({ clipCountTarget }),
  languageCode: "en",
  finishing,
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const plain = (value: unknown) => (value === Prisma.DbNull ? null : value);

/**
 * A deterministic stand-in for the Postgres rows Configure touches, behind the
 * production store (`createPrismaGenerationSetupStore`). The Project row lock
 * (`SELECT … FOR UPDATE`) is a real mutex held until the transaction ends, so
 * draft writes and the commit queue the way they do in Postgres. `gates` can
 * hold a transaction back before it reaches the lock, for out-of-order writes.
 */
function fakeDatabase(options: { ingestStatus?: string }) {
  const project = {
    id: PROJECT,
    workspaceId: CREATOR.workspaceId,
    ingestStatus: options.ingestStatus ?? "downloading",
    createdByUserId: CREATOR.actorUserId as string | null,
    languageCode: null as string | null,
    updatedByUserId: null as string | null,
  };
  type PackRow = Record<string, unknown> & { id: string; draft: boolean; finishing: unknown; configureDraft: unknown };
  // The draft Commit writes with the Project.
  const packs: PackRow[] = [
    {
      id: "pack-1",
      projectId: PROJECT,
      ...buildGenerationContentPack(),
      draft: true,
      finishing: null,
      configureDraft: { version: FIRST_CONFIGURE_DRAFT_VERSION, languageCode: "en", finishing: on(FINISH_TOP_3) },
      createdAt: new Date(0),
    },
  ];
  const runs: Array<{ id: string; projectId: string; contentPackId: string; stage: string; settled: boolean; updatedAt: number }> = [];
  let clock = 0;
  let lock: Promise<void> = Promise.resolve();
  const gates: Array<Promise<void>> = [];

  const latestPack = () => packs.at(-1) ?? null;
  const runsOf = (packId: string) => runs.filter((run) => run.contentPackId === packId);

  const models = {
    project: {
      findFirst: async ({ where }: { where: { id: string; workspaceId: string } }) =>
        where.id === project.id && where.workspaceId === project.workspaceId ? { ingestStatus: project.ingestStatus, createdByUserId: project.createdByUserId } : null,
      findUnique: async ({ where }: { where: { id: string } }) => (where.id === project.id ? { ingestStatus: project.ingestStatus } : null),
      update: async ({ where, data }: { where: { id: string; workspaceId: string }; data: { languageCode: string | null; updatedByUserId: string } }) => {
        if (where.id !== project.id || where.workspaceId !== project.workspaceId) throw new Error("project_not_found");
        Object.assign(project, data);
        return project;
      },
    },
    workflowRun: {
      findFirst: async ({ where }: { where: { projectId: string; contentPackId?: string; stage?: string } }) => {
        const matching = runs.filter(
          (run) => run.projectId === where.projectId && (!where.contentPackId || run.contentPackId === where.contentPackId) && (!where.stage || run.stage === where.stage),
        );
        const latest = where.stage ? matching[0] : [...matching].sort((a, b) => b.updatedAt - a.updatedAt)[0];
        return latest ? { id: latest.id } : null;
      },
    },
    contentPack: {
      findFirst: async () => {
        const pack = latestPack();
        if (!pack) return null;
        return { ...pack, _count: { workflowRuns: runsOf(pack.id).length }, project: { languageCode: project.languageCode } };
      },
      updateMany: async ({ where, data }: { where: { id: string; draft: true }; data: Record<string, unknown> }) => {
        const pack = packs.find((row) => row.id === where.id);
        if (!pack?.draft || runsOf(pack.id).length > 0) return { count: 0 };
        for (const [key, value] of Object.entries(data)) pack[key] = plain(value);
        return { count: 1 };
      },
    },
  };

  const prisma = {
    ...models,
    async $transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      const gate = gates.shift();
      if (gate) await gate;
      let release = () => {};
      let locked = false;
      const tx = {
        ...models,
        async $queryRaw(strings: TemplateStringsArray) {
          const sql = strings.join("?");
          if (sql.includes('"ExecutionEpoch"')) return [{ epoch: 1, admissionOpen: true }];
          if (sql.includes('"Project"') && sql.includes("FOR UPDATE") && !locked) {
            locked = true;
            const previous = lock;
            const held = deferred();
            lock = previous.then(() => held.promise);
            release = held.resolve;
            await previous;
          }
          return [];
        },
      };
      try {
        return await work(tx);
      } finally {
        release();
      }
    },
  };

  /** Starts (or finds) the generation of a committed pack; one speech-to-text run per pack. */
  function startRun(packId: string) {
    const id = `run-for-${packId}`;
    const existing = runs.find((run) => run.id === id);
    if (existing) return existing;
    const run = { id, projectId: PROJECT, contentPackId: packId, stage: "stt", settled: false, updatedAt: ++clock };
    runs.push(run);
    return run;
  }

  return { prisma, project, packs, runs, gates, latestPack, startRun };
}

function harness(options: { ingestStatus?: string; admit?: (actorUserId: string, finishing: FinishingSettings) => Promise<void>; trigger?: () => Promise<void> } = {}) {
  const db = fakeDatabase(options);
  const frozen = new Map<string, { actorUserId: string | null; settings: FinishingSettings; settledOnFreeze: boolean }>();
  const admitted: Array<{ actorUserId: string; finishing: FinishingSettings }> = [];
  const triggers: string[] = [];

  // freezeCommittedPackOnItsGeneration over these rows: the first freeze of a
  // generation wins, as the Project's creator; a finished one transitions now.
  async function freezeOnGeneration(_tx: unknown, input: { projectId: string; contentPackId: string }) {
    const origin = db.runs.find((run) => run.contentPackId === input.contentPackId && run.stage === "stt");
    const pack = db.packs.find((row) => row.id === input.contentPackId);
    if (!origin || !pack?.finishing || frozen.has(origin.id)) return;
    frozen.set(origin.id, { actorUserId: db.project.createdByUserId, settings: pack.finishing as FinishingSettings, settledOnFreeze: origin.settled });
  }

  const service = createGenerationSetup({
    notFound: () => new Error("project_not_found"),
    async admitFinishing(scope, finishing) {
      admitted.push({ actorUserId: scope.actorUserId, finishing });
      await options.admit?.(scope.actorUserId, finishing);
    },
    // The start alone: it freezes nothing, so every freeze below is Configure's own.
    async trigger(_scope, _projectId, committed) {
      triggers.push(JSON.stringify(committed));
      await options.trigger?.();
      return { workflowRunId: db.startRun(committed.id).id };
    },
    store: createPrismaGenerationSetupStore(db.prisma as never, { freezeOnGeneration }),
  });

  return {
    ...db,
    service,
    frozen,
    admitted,
    triggers,
    /** The ingest worker: once ready, it hands a committed pack to generation and freezes its Finishing. */
    async ingestReady({ freeze = true } = {}) {
      db.project.ingestStatus = "ready";
      const pack = db.latestPack();
      if (!pack || pack.draft) return;
      db.startRun(pack.id);
      if (freeze) await freezeOnGeneration(null, { projectId: PROJECT, contentPackId: pack.id });
    },
  };
}

describe("Configure commits Finishing once", () => {
  test("Configure first: the pack, language and Finishing commit together, and the answer says what was committed", async () => {
    const h = harness();
    const result = await h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3), 8), 1);
    expect(result).toEqual({ started: false, ingestStatus: "downloading", committed: setup(on(FINISH_TOP_3), 8), finishing: "applied" });
    expect(h.latestPack()).toMatchObject({ draft: false, finishing: FINISH_TOP_3, clipCountTarget: 8, configureDraft: { finishing: on(FINISH_TOP_3) } });
    expect(h.project.languageCode).toBe("en");
    expect(h.admitted).toEqual([{ actorUserId: CREATOR.actorUserId, finishing: FINISH_TOP_3 }]);

    await h.ingestReady();
    expect([...h.frozen.values()]).toEqual([{ actorUserId: CREATOR.actorUserId, settings: FINISH_TOP_3, settledOnFreeze: false }]);
  });

  test("ingest first: finalize starts the generation and freezes its Finishing itself", async () => {
    const h = harness({ ingestStatus: "ready" });
    const result = await h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3)), 1);
    expect(result).toMatchObject({ started: true, ingestStatus: "ready", workflowRunId: "run-for-pack-1", finishing: "applied" });
    expect(h.triggers).toHaveLength(1);
    expect([...h.frozen.values()]).toEqual([{ actorUserId: CREATOR.actorUserId, settings: FINISH_TOP_3, settledOnFreeze: false }]);
    // The ingest worker acknowledging the same generation later changes nothing.
    await h.ingestReady();
    expect(h.runs).toHaveLength(1);
    expect(h.frozen.size).toBe(1);
  });

  test("a generation that already ran without its Finishing gets it on the next finalize, transitioned at once", async () => {
    const h = harness();
    await h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3)), 1);
    // The hand-off started the generation but never froze the Finishing, and the generation finished.
    await h.ingestReady({ freeze: false });
    h.runs[0]!.settled = true;
    expect(h.frozen.size).toBe(0);

    const replay = await h.service.finalize(CREATOR, PROJECT, setup(null, 4), 1);
    expect(replay).toEqual({ started: true, ingestStatus: "ready", workflowRunId: "run-for-pack-1", committed: setup(on(FINISH_TOP_3)), finishing: "applied" });
    expect([...h.frozen.values()]).toEqual([{ actorUserId: CREATOR.actorUserId, settings: FINISH_TOP_3, settledOnFreeze: true }]);
    expect(h.triggers).toHaveLength(0);
  });

  test("a retry after a lost response adopts what the first finalize committed, without accepting again", async () => {
    const h = harness();
    const first = await h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3), 8), 1);
    // The response is lost; the person tries again, even with other settings.
    const retry = await h.service.finalize(CREATOR, PROJECT, setup(off(FINISH_TOP_5), 4), 1);
    expect(retry).toEqual(first);
    expect(retry.committed.contentPack.clipCountTarget).toBe(8);
    expect(h.admitted).toHaveLength(1);

    await h.ingestReady();
    const afterReady = await h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_5), 4), 1);
    expect(afterReady).toEqual({ ...first, started: true, ingestStatus: "ready", workflowRunId: "run-for-pack-1" });
  });

  test("two concurrent finalizers: one transition wins and both answer with and start the same settings", async () => {
    const gate = deferred();
    const h = harness({ ingestStatus: "ready", admit: () => gate.promise });
    // Both read the draft and pass acceptance before either commits.
    const a = h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3), 8), 1);
    const b = h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_5), 4), 1);
    await Promise.resolve();
    gate.resolve();
    const [first, second] = await Promise.all([a, b]);
    expect(h.admitted).toHaveLength(2);
    expect(first.workflowRunId).toBe("run-for-pack-1");
    expect(second).toEqual(first);
    expect(first.committed).toEqual(setup(on(FINISH_TOP_3), 8));
    expect(h.runs).toHaveLength(1);
    expect(new Set(h.triggers).size).toBe(1);
    expect([...h.frozen.values()]).toEqual([{ actorUserId: CREATOR.actorUserId, settings: FINISH_TOP_3, settledOnFreeze: false }]);
  });

  test("a start refused after the commit answers with the committed settings, and a retry starts those", async () => {
    let refuse = true;
    const h = harness({
      ingestStatus: "ready",
      trigger: async () => {
        if (refuse) throw new ExpectedDomainFailureError({ code: "credits_exhausted", kind: "payment_required", message: "No credits left", details: { remainingCredits: 0 } });
      },
    });
    const refused = await h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3), 8), 1);
    expect(refused).toEqual({
      started: false,
      ingestStatus: "ready",
      committed: setup(on(FINISH_TOP_3), 8),
      finishing: "applied",
      startFailure: { code: "credits_exhausted", message: "No credits left", details: { remainingCredits: 0 } },
    });
    refuse = false;
    // Other settings on the retry change nothing: the commit stands.
    const retry = await h.service.finalize(CREATOR, PROJECT, setup(off(FINISH_TOP_5), 4), 1);
    expect(retry).toMatchObject({ started: true, committed: setup(on(FINISH_TOP_3), 8), finishing: "applied" });
    expect(h.frozen.size).toBe(1);
  });
});

describe("the Finishing switch in the draft", () => {
  test("off keeps its settings, so a reload can turn it back on, and finalizing it off skips Finishing", async () => {
    const h = harness();
    expect(await h.service.saveDraft(CREATOR, PROJECT, setup(off(FINISH_TOP_3), 6), 1)).toEqual({ saved: true, version: 2 });
    expect(h.latestPack()).toMatchObject({ draft: true, finishing: null, configureDraft: { version: 2, finishing: off(FINISH_TOP_3) } });
    // Nothing is accepted by a draft write.
    expect(h.admitted).toHaveLength(0);

    const result = await h.service.finalize(CREATOR, PROJECT, setup(off(FINISH_TOP_3), 6), 2);
    expect(result).toMatchObject({ started: false, committed: { finishing: off(FINISH_TOP_3) }, finishing: "skipped" });
    expect(h.latestPack()).toMatchObject({ draft: false, finishing: null });
    expect(h.admitted).toHaveLength(0);
  });

  test("an import with no Finishing says none", async () => {
    const h = harness();
    expect(await h.service.finalize(CREATOR, PROJECT, setup(null), 1)).toMatchObject({ committed: { finishing: null }, finishing: "none" });
  });
});

describe("the draft is one value on the pack", () => {
  test("the language is saved and committed with the pack and its version, so one row says what the draft is", async () => {
    const h = harness();
    const spanish = { ...setup(off(FINISH_TOP_3), 6), languageCode: "es" };
    expect(await h.service.saveDraft(CREATOR, PROJECT, spanish, 1)).toEqual({ saved: true, version: 2 });
    expect(h.latestPack()).toMatchObject({ clipCountTarget: 6, configureDraft: { version: 2, languageCode: "es", finishing: off(FINISH_TOP_3) } });

    await h.service.finalize(CREATOR, PROJECT, { ...setup(on(FINISH_TOP_3), 8), languageCode: null }, 2);
    expect(h.latestPack()).toMatchObject({ draft: false, configureDraft: { version: 3, languageCode: null } });
    // The Project's own column is only what runs read; the committed answer comes from the pack.
    h.project.languageCode = "en";
    h.runs.push({ id: "run-for-pack-1", projectId: PROJECT, contentPackId: "pack-1", stage: "stt", settled: false, updatedAt: 99 });
    expect((await h.service.finalize(CREATOR, PROJECT, setup(null), 1)).committed.languageCode).toBeNull();
  });
});

describe("draft saves apply in version order", () => {
  test("a save made against an older version is refused with the current one, and changes nothing", async () => {
    const h = harness();
    expect(await h.service.saveDraft(CREATOR, PROJECT, setup(off(FINISH_TOP_3)), 1)).toEqual({ saved: true, version: 2 });
    // The arrival save, delayed, lands after the switch was turned off.
    expect(await h.service.saveDraft(CREATOR, PROJECT, setup(on(FINISH_TOP_3)), 1)).toEqual({ saved: false, reason: "stale", version: 2 });
    expect(h.latestPack()).toMatchObject({ configureDraft: { version: 2, finishing: off(FINISH_TOP_3) } });
  });

  test("two saves against the same version race on the Project lock: whichever reaches it first wins", async () => {
    const h = harness();
    const late = deferred();
    h.gates.push(late.promise);
    // Sent first, held back before the database.
    const older = h.service.saveDraft(CREATOR, PROJECT, setup(on(FINISH_TOP_3), 3), 1);
    const newer = h.service.saveDraft(CREATOR, PROJECT, setup(off(FINISH_TOP_3), 7), 1);
    expect(await newer).toEqual({ saved: true, version: 2 });
    late.resolve();
    expect(await older).toEqual({ saved: false, reason: "stale", version: 2 });
    expect(h.latestPack()).toMatchObject({ clipCountTarget: 7, configureDraft: { version: 2, finishing: off(FINISH_TOP_3) } });
  });

  test("a save that lands after the commit never reopens or rewrites the committed settings", async () => {
    const h = harness();
    const late = deferred();
    h.gates.push(late.promise);
    const delayed = h.service.saveDraft(CREATOR, PROJECT, setup(null, 4), 1);
    await h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3), 8), 1);
    late.resolve();
    expect(await delayed).toEqual({ saved: false, reason: "closed" });
    expect(h.latestPack()).toMatchObject({ draft: false, finishing: FINISH_TOP_3, clipCountTarget: 8 });
  });
});

describe("a finalize is made against the draft version it was made from", () => {
  test("one made against an older draft commits nothing and answers with the current draft", async () => {
    const h = harness({ ingestStatus: "ready" });
    // Another tab switched Finishing off.
    expect(await h.service.saveDraft(CREATOR, PROJECT, setup(off(FINISH_TOP_3), 6), 1)).toEqual({ saved: true, version: 2 });
    const stale = await h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3), 8), 1);
    expect(stale).toEqual({ stale: true, draft: { ...setup(off(FINISH_TOP_3), 6), version: 2 } });
    expect(h.latestPack()).toMatchObject({ draft: true, configureDraft: { version: 2 } });
    expect(h.admitted).toHaveLength(0);
    expect(h.triggers).toHaveLength(0);
    // Made against the draft it now shows, it commits.
    expect(await h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3), 8), 2)).toMatchObject({ started: true, finishing: "applied" });
  });

  test("a save that lands while the finalize is being accepted makes the finalize stale, under the Project lock", async () => {
    const checking = deferred();
    const release = deferred();
    const h = harness({
      admit: async () => {
        checking.resolve();
        await release.promise;
      },
    });
    const finalize = h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3), 8), 1);
    await checking.promise;
    expect(await h.service.saveDraft(CREATOR, PROJECT, setup(off(FINISH_TOP_3), 6), 1)).toEqual({ saved: true, version: 2 });
    release.resolve();
    expect(await finalize).toEqual({ stale: true, draft: { ...setup(off(FINISH_TOP_3), 6), version: 2 } });
    expect(h.latestPack()).toMatchObject({ draft: true, finishing: null, configureDraft: { version: 2, finishing: off(FINISH_TOP_3) } });
  });

  test("once committed, a replay with any version answers with what was committed", async () => {
    const h = harness();
    const first = await h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3), 8), 1);
    expect(await h.service.finalize(CREATOR, PROJECT, setup(off(FINISH_TOP_5), 4), 0)).toEqual(first);
  });
});

describe("only the import's creator commits Finishing", () => {
  test("anyone else finalizing commits the import without it, and every answer says why", async () => {
    const h = harness({ ingestStatus: "ready" });
    const result = await h.service.finalize(EDITOR, PROJECT, setup(on(FINISH_TOP_3)), 1);
    expect(result).toMatchObject({ started: true, committed: { finishing: on(FINISH_TOP_3) }, finishing: "dropped_not_creator" });
    expect(h.latestPack()).toMatchObject({ draft: false, finishing: null });
    expect(h.admitted).toHaveLength(0);
    expect(h.frozen.size).toBe(0);
    // The creator's later finalize, in another tab, is told the same.
    expect(await h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3)), 1)).toEqual(result);
  });

  test("a creator whose acceptance fails after an editor committed adopts that commit instead of the refusal", async () => {
    const checking = deferred();
    const refuse = deferred();
    const h = harness({
      ingestStatus: "ready",
      admit: async () => {
        checking.resolve();
        await refuse.promise;
        throw new ExpectedDomainFailureError({ code: "queue_account_unavailable", kind: "conflict", message: "Reconnect the account" });
      },
    });
    const creator = h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3)), 1);
    await checking.promise;
    const editor = await h.service.finalize(EDITOR, PROJECT, setup(on(FINISH_TOP_3)), 1);
    refuse.resolve();
    expect(await creator).toEqual(editor);
    expect(editor).toMatchObject({ started: true, finishing: "dropped_not_creator" });
  });

  test("an unexpected failure during acceptance is reported, even when another finalizer committed meanwhile", async () => {
    const checking = deferred();
    const fail = deferred();
    const h = harness({
      ingestStatus: "ready",
      admit: async () => {
        checking.resolve();
        await fail.promise;
        throw new Error("connection terminated");
      },
    });
    const creator = h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3)), 1);
    await checking.promise;
    await h.service.finalize(EDITOR, PROJECT, setup(on(FINISH_TOP_3)), 1);
    fail.resolve();
    await expect(creator).rejects.toThrow("connection terminated");
  });

  test("a refused acceptance with no other commit commits nothing, so the person can change the settings and try again", async () => {
    const h = harness({
      admit: async () => {
        throw new ExpectedDomainFailureError({ code: "plan_feature_required", kind: "payment_required", message: "Finishing needs Pro" });
      },
    });
    await expect(h.service.finalize(CREATOR, PROJECT, setup(on(FINISH_TOP_3)), 1)).rejects.toMatchObject({ code: "plan_feature_required" });
    expect(h.latestPack()).toMatchObject({ draft: true, configureDraft: { version: 1 } });
    expect(await h.service.finalize(CREATOR, PROJECT, setup(off(FINISH_TOP_3)), 1)).toMatchObject({ finishing: "skipped" });
  });
});
