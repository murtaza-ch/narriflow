import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { executionDispatchReferenceSchema } from "@narriflow/validators/execution";
import type { Prisma, PrismaClient } from "@prisma/client";
import { buildCallbackPayload } from "./completion-callback";
import * as executionDispatch from "./execution-dispatch";
import { createGenerationFinishing, queueGenerationFinishing, type GenerationFinishingDependencies } from "./generation-finishing";
import { createOperationStatusReader } from "./operation-status";

/** What an accepted generation reports stays what its own detection run delivered, whatever happens to the clips later. */

const id = (suffix: string) => `00000000-0000-4000-8000-0000000000${suffix}`;
const WORKSPACE = id("a1"), PROJECT = id("b1"), ORIGIN = id("d0"), DETECTION = id("d1"), FINISHING = id("f1"), EXPORT = id("f2");
const FIRST = id("c2"), SECOND = id("c1"), PROMOTED = id("e1");

type Row = Record<string, any>;
function fixture(options: { captioned?: boolean; summary?: Row | null } = {}) {
  const run = { projectId: PROJECT, errorCode: null, contentPackId: id("ab"), progress: 100, status: "completed" };
  const clip = (clipId: string, index: number, viralityScore: number) => ({ id: clipId, projectId: PROJECT, workflowRunId: DETECTION, index, viralityScore, editorRevision: 0, category: "story", startSec: 0, endSec: 20, deletedRanges: [], sceneBlocks: [] });
  const state = {
    runs: [{ ...run, id: ORIGIN, stage: "stt", idempotencyKey: "g" }, { ...run, id: DETECTION, stage: "moment_detection", idempotencyKey: "g__moment_detection",
      selectionSummary: options.summary === undefined ? { deliveredClipIds: [FIRST, SECOND], clipsDelivered: 2, spareMoments: 3, belowFloor: false, uncheckedWindows: 0, emptyLengths: [] } : options.summary }] as Row[],
    clips: [clip(FIRST, 0, 80), clip(SECOND, 1, 70)],
    finishing: { id: FINISHING, workspaceId: WORKSPACE, projectId: PROJECT, originRunId: ORIGIN, actorUserId: id("01"), deploymentEpoch: 1, generation: 0, state: "due", reason: null, attempts: 0, picks: null,
      settings: { topClips: 3, minScore: 0, aspectRatios: ["9:16"], resolution: "1080p", copyPlatforms: [], delivery: "ready_to_review", queueAccountIds: [] }, autopilotRuleId: null, autopilotAuthority: null, dueAt: null, operationDeadlineAt: null, nextAttemptAt: null } as Row,
    promote: () => { state.clips.push(clip(PROMOTED, 2, 99)); },
    remove: (clipId: string) => { state.clips = state.clips.filter((item) => item.id !== clipId); },
  };
  const renderIds = [id("91"), id("92")];
  const event = { event: "workflow.stage.updated", projectId: PROJECT, workflowRunId: DETECTION, stage: "moment_detection", status: "completed", progress: 100, emittedAt: new Date(0).toISOString() };
  const events: Row[] = options.captioned
    ? [{ ...event, seq: 2, generationExport: { exportId: EXPORT, clipId: FIRST }, generationExportResult: { exportId: EXPORT, state: "completed", failureCode: null, items: [{ id: id("93"), state: "completed", failureCode: null }] } }]
    : [{ ...event, seq: 2, generationRenderResults: renderIds.map((renderId) => ({ renderId, status: "completed", errorCode: null })) },
      { ...event, seq: 1, followUpWorkflowRunId: id("d2"), generationRenders: renderIds.map((renderId, index) => ({ renderId, clipId: [FIRST, SECOND][index] })) }];
  const client = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes('"ExecutionEpoch"')) return [{ epoch: 1, admissionOpen: true }];
      if (sql.includes("clock_timestamp()")) return [{ now: new Date() }];
      if (sql.includes('"captionedVideo"')) return options.captioned ? [{ framing: "fit", aspectRatios: ["9:16"] }] : [];
      return [];
    },
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(client),
    workspace: { findUnique: async () => null },
    project: { findFirst: async () => ({ id: PROJECT }), findUnique: async () => ({ sourceProbe: null }) },
    workflowRun: { findFirst: async ({ where }: Row) => state.runs.find((item) => (where.id ? item.id === where.id : item.idempotencyKey === where.idempotencyKey)) ?? null },
    workflowEvent: { findMany: async ({ where }: Row) => (where.workflowRunId === DETECTION ? events.map((payload) => ({ payload })) : []) },
    clipRender: { findMany: async () => [] },
    clipExport: { findUnique: async () => null, findMany: async () => [] },
    executionDispatch: { findUnique: async () => null },
    clip: { findMany: async ({ where }: Row) => state.clips.filter((item) => where.id.in.includes(item.id)) },
    generationFinishing: { findUnique: async () => state.finishing, findUniqueOrThrow: async () => state.finishing,
      update: async ({ data }: Row) => { const { generation, ...rest } = data; Object.assign(state.finishing, rest, { generation: generation?.increment ? state.finishing.generation + 1 : generation ?? state.finishing.generation }); return { ...state.finishing }; } },
  };
  const status = () => createOperationStatusReader(client as unknown as PrismaClient).readTrusted({ workspaceId: WORKSPACE }, { kind: "generation", id: ORIGIN });
  return { state, client, status, callback: async () => buildCallbackPayload({ eventId: id("99"), workspaceId: WORKSPACE, createdAt: new Date(0), status: await status() }) };
}
const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of restores.splice(0)) spy.mockRestore(); });

describe("an accepted generation's results", () => {
  test("name the delivered clips in rank order and the moments found past the limit", async () => {
    const f = fixture();
    expect(await f.status()).toMatchObject({ state: "completed", results: { projectId: PROJECT, clipIds: [FIRST, SECOND], moreMoments: 3 } });
  });

  test("and its callback do not change when a spare moment is added or a clip is deleted", async () => {
    const f = fixture(), status = await f.status(), callback = await f.callback();
    expect(callback?.data.clipIds).toEqual([FIRST, SECOND]);
    f.state.promote();
    expect([await f.status(), await f.callback()]).toEqual([status, callback]);
    f.state.remove(FIRST);
    expect([await f.status(), await f.callback()]).toEqual([status, callback]);
  });

  test("name no clips and no count before the detection run has finished", async () => {
    const f = fixture({ summary: null });
    f.state.runs[1]!.status = "running";
    expect(await f.status()).toMatchObject({ state: "working", results: { clipIds: [], moreMoments: null } });
  });

  test("of a captioned video name its one clip, after that clip is gone too", async () => {
    const f = fixture({ captioned: true, summary: { deliveredClipIds: [FIRST], clipsDelivered: 1, spareMoments: 0, belowFloor: false, uncheckedWindows: 0, emptyLengths: [] } });
    const before = await f.status();
    expect(before).toMatchObject({ state: "completed", results: { clipIds: [FIRST], exportId: EXPORT, moreMoments: 0 } });
    f.state.promote();
    f.state.remove(FIRST);
    expect(await f.status()).toEqual(before);
  });
});

describe("Finishing", () => {
  async function picks(change: (state: ReturnType<typeof fixture>["state"]) => void) {
    const f = fixture();
    change(f.state);
    const ledger = new Map<string, unknown>();
    restores.push(
      spyOn(executionDispatch, "appendExecutionDispatch").mockImplementation((async (_tx: unknown, { dueAt: _due, deadlineKind = null, observedDeadlineAt = null, ...input }: Row) => {
        const record = { reference: executionDispatchReferenceSchema.parse({ dispatchId: crypto.randomUUID(), ...input }), deadlineKind, observedDeadlineAt };
        ledger.set(record.reference.dispatchId, record);
        return record;
      }) as never),
      spyOn(executionDispatch, "readExecutionDispatch").mockImplementation((async (_tx: unknown, dispatchId: string) => ledger.get(dispatchId) ?? null) as never),
    );
    const finishing = createGenerationFinishing({ prisma: f.client as unknown as PrismaClient, register: async () => {}, requireActor: async () => ({ pricingTier: "business" }),
      createExport: async () => ({ export: { id: EXPORT, status: "queued" }, reused: false }) } as unknown as GenerationFinishingDependencies);
    const reference = await queueGenerationFinishing(f.client as unknown as Prisma.TransactionClient, FINISHING);
    await finishing.run(reference!);
    for (const spy of restores.splice(0)) spy.mockRestore();
    return (f.state.finishing.picks as Array<{ clipId: string }>).map((pick) => pick.clipId);
  }

  test("picks from the clips the run delivered that still exist, never from a moment added later", async () => {
    expect(await picks(() => {})).toEqual([FIRST, SECOND]);
    expect(await picks((state) => state.promote())).toEqual([FIRST, SECOND]);
    expect(await picks((state) => { state.promote(); state.remove(FIRST); })).toEqual([SECOND]);
  });
});
