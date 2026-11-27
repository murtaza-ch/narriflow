import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema, type StoredGenerationDraft } from "@narriflow/validators";
import { createGenerationSetup } from "./generation-setup";
import { createPrismaGenerationSetupStore } from "./generation-setup-runtime";

/**
 * Configure's own Finishing freeze as production wires it: the Postgres store
 * with its default freeze (`freezeCommittedPackOnItsGeneration`), over a fake
 * at the Prisma boundary. `log` records each lock and Finishing write in the
 * order the transaction takes them.
 */

const CREATOR = { actorUserId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-0000000000aa" };
const PROJECT = "00000000-0000-4000-8000-0000000000b1";
const PACK = "00000000-0000-4000-8000-0000000000d1";
const RUN = "00000000-0000-4000-8000-0000000000e1";
const FINISHING = finishingSettingsSchema.parse({ topClips: 3, delivery: "ready_to_review" });
const DRAFT: StoredGenerationDraft = { contentPack: buildGenerationContentPack(), languageCode: "en", finishing: null };

function fakeDatabase() {
  const log: string[] = [];
  const project = { id: PROJECT, workspaceId: CREATOR.workspaceId, ingestStatus: "ready", createdByUserId: CREATOR.actorUserId, languageCode: "en", sourceProbe: null };
  const pack = {
    id: PACK,
    projectId: PROJECT,
    ...buildGenerationContentPack(),
    draft: false,
    finishing: FINISHING as unknown,
    configureDraft: { version: 2, languageCode: "en", finishing: { state: "on", settings: FINISHING, recipe: null, reviewRoundsOnlyInAutopilot: false } },
    autopilotRuleId: null,
    autopilotAuthority: null,
    captionedVideo: null,
    createdAt: new Date(0),
  };
  // The generation the ingest hand-off started for the committed pack, without freezing its Finishing.
  const run = { id: RUN, projectId: PROJECT, contentPackId: PACK, stage: "stt", status: "running", errorCode: null, idempotencyKey: "auto", progress: 0.5, attemptId: null, updatedAt: new Date(0), createdAt: new Date(0) };
  const finishing: Array<Record<string, unknown> & { id: string; originRunId: string; state: string }> = [];
  let open = 0;

  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => typeof value !== "string" || row[key] === value);

  const models = {
    project: {
      findFirst: async () => ({ ingestStatus: project.ingestStatus, createdByUserId: project.createdByUserId }),
      findUnique: async () => project,
    },
    workflowRun: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => (matches(run, where) ? run : null),
      findUnique: async ({ where }: { where: { id: string } }) => (where.id === run.id ? run : null),
    },
    contentPack: {
      findFirst: async () => ({ ...pack, project: { languageCode: project.languageCode } }),
      findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === pack.id ? { ...pack, project: { id: project.id, workspaceId: project.workspaceId, createdByUserId: project.createdByUserId } } : null,
    },
    generationFinishing: {
      createMany: async ({ data }: { data: Array<Record<string, unknown> & { originRunId: string }> }) => {
        const row = data[0]!;
        if (finishing.some((existing) => existing.originRunId === row.originRunId)) return { count: 0 };
        log.push("finishing:insert");
        finishing.push({ ...row, id: `finishing-${finishing.length + 1}`, state: "waiting" });
        return { count: 1 };
      },
      findUnique: async ({ where }: { where: { originRunId?: string; id?: string } }) =>
        finishing.find((row) => row.originRunId === where.originRunId || row.id === where.id) ?? null,
      findUniqueOrThrow: async ({ where }: { where: { originRunId: string } }) => {
        const row = finishing.find((candidate) => candidate.originRunId === where.originRunId);
        if (!row) throw new Error("not found");
        return row;
      },
      updateMany: async ({ where, data }: { where: { id: string; state: string }; data: Record<string, unknown> }) => {
        const row = finishing.find((candidate) => candidate.id === where.id && candidate.state === where.state);
        if (!row) return { count: 0 };
        log.push(`finishing:${String(data.state)}`);
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    workflowEvent: { findMany: async () => [] },
  };

  async function $queryRaw(query: TemplateStringsArray | { strings: readonly string[]; values: unknown[] }, ...values: unknown[]) {
    const sql = Array.isArray(query) ? query.join("?") : (query as { strings: readonly string[] }).strings.join("?");
    const args = Array.isArray(query) ? values : (query as { values: unknown[] }).values;
    if (sql.includes('"ExecutionEpoch"')) {
      log.push("lock:epoch");
      return [{ epoch: 1, admissionOpen: true }];
    }
    if (sql.includes("pg_advisory_xact_lock")) {
      log.push(String(args[0]).startsWith("processing_usage:") ? "lock:usage" : `lock:project:${String(args[0])}`);
      return [{ locked: false }];
    }
    if (sql.includes("clock_timestamp")) return [{ now: new Date("2026-11-28T00:00:00Z") }];
    return [];
  }

  const prisma = {
    ...models,
    async $transaction<T>(work: (tx: unknown) => Promise<T>): Promise<T> {
      open += 1;
      log.push("tx:begin");
      try {
        return await work({ ...models, $queryRaw });
      } finally {
        log.push("tx:end");
        open -= 1;
      }
    },
  };
  return { prisma, run, finishing, log, openTransactions: () => open };
}

function setupOver(db: ReturnType<typeof fakeDatabase>) {
  return createGenerationSetup({
    notFound: () => new Error("project_not_found"),
    admitFinishing: async () => {},
    trigger: async () => {
      throw new Error("the generation already exists");
    },
    store: createPrismaGenerationSetupStore(db.prisma as never),
  });
}

describe("Configure's own Finishing freeze, as production wires it", () => {
  test("a finalize after the generation started freezes the committed Finishing onto it, as the Project's creator", async () => {
    const db = fakeDatabase();
    const result = await setupOver(db).finalize(CREATOR, PROJECT, DRAFT, 2);
    expect(result).toMatchObject({ started: true, workflowRunId: RUN, finishing: "applied" });
    expect(db.finishing).toHaveLength(1);
    expect(db.finishing[0]).toMatchObject({ originRunId: RUN, projectId: PROJECT, actorUserId: CREATOR.actorUserId, state: "waiting", settings: { topClips: 3, delivery: "ready_to_review" } });
  });

  test("the freeze holds the ingest hand-off's fence: epoch, then usage, then the Project generation lock, before it writes", async () => {
    const db = fakeDatabase();
    await setupOver(db).finalize(CREATOR, PROJECT, DRAFT, 2);
    const freeze = db.log.slice(db.log.lastIndexOf("tx:begin"));
    expect(freeze.slice(0, 4)).toEqual(["tx:begin", "lock:epoch", "lock:usage", `lock:project:${PROJECT}`]);
    expect(freeze.indexOf("finishing:insert")).toBeGreaterThan(3);
    expect(freeze.at(-1)).toBe("tx:end");
  });

  test("a row an earlier freeze left waiting on a generation that has since ended is transitioned on the next finalize", async () => {
    const db = fakeDatabase();
    const setup = setupOver(db);
    await setup.finalize(CREATOR, PROJECT, DRAFT, 2);
    // The generation failed, and its settlement ran before it could see the row.
    db.run.status = "failed";
    db.run.errorCode = "transcription_failed" as never;
    await setup.finalize(CREATOR, PROJECT, DRAFT, 2);
    expect(db.finishing).toHaveLength(1);
    expect(db.finishing[0]).toMatchObject({ state: "skipped", reason: "generation_failed" });
  });
});
