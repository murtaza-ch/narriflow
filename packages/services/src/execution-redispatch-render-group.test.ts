import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { Prisma } from "@prisma/client";
import * as executionDispatch from "./execution-dispatch";
import { redispatchRenderGroupPage } from "./execution-redispatch-pages";
import type { ExecutionRestorePage } from "./execution-restore";
import { renderGroupExportIdentity } from "./render-group-contract";

/**
 * Restore moves every live render group to a new generation, which fences out
 * the old generation's operation watchdog. An admitted group keeps its
 * deadline, so its restore redispatch must arm the watchdog for the new
 * generation next to the driver.
 */

const CUTOFF = new Date("2026-12-20T12:00:00.000Z");
const DEADLINE = new Date(CUTOFF.getTime() + 45 * 60_000);
const PROJECT = "00000000-0000-4000-8000-000000000001";
const CLIP = "00000000-0000-4000-8000-000000000002";
const WORKSPACE = "00000000-0000-4000-8000-000000000003";
const RUN = "00000000-0000-4000-8000-0000000000a1";
const WORK_SET = "00000000-0000-4000-8000-0000000000a2";
const GROUP = "00000000-0000-4000-8000-0000000000a3";
const RENDER = "00000000-0000-4000-8000-0000000000a5";
const page: ExecutionRestorePage = { snapshotEpoch: 1, fenceAboveEpoch: 1, deploymentEpoch: 2, cutoff: CUTOFF, after: null, limit: 16 };
const exportIdentity = renderGroupExportIdentity({ clipId: CLIP, exportId: null, editorRevision: 1, resolution: "1080p", watermark: false });

type Appended = executionDispatch.AppendExecutionDispatchInput;
const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

function transaction(group: Record<string, unknown>) {
  const run = { id: RUN, projectId: PROJECT, stage: "clip_rendering", status: "waiting", contentPackId: null, generation: 1, deploymentEpoch: 2, renderWorkSetGeneration: WORK_SET };
  const row = { id: GROUP, workflowRunId: RUN, workSetGeneration: WORK_SET, clipId: CLIP, exportIdentity, status: "running", generation: 3, deploymentEpoch: 2,
    operationDeadlineAt: null, createdAt: CUTOFF, members: [{ groupId: GROUP, clipRenderId: RENDER }], workflowRun: run, ...group };
  // The planner sends a composed `Prisma.sql` statement; the helpers send template strings.
  const query = async (statement: TemplateStringsArray | Prisma.Sql) => {
    const text = (Array.isArray(statement) ? statement : (statement as Prisma.Sql).strings).join("?");
    if (text.includes("FROM \"ExecutionEpoch\"")) return [{ epoch: 2, admissionOpen: false, changedAt: CUTOFF }];
    if (text.includes("FROM \"RenderGroup\" d")) return [{ id: GROUP, at: CUTOFF, workspaceId: WORKSPACE, projectId: PROJECT }];
    return [];
  };
  const models: Record<string, Record<string, () => unknown>> = {
    renderGroup: { findMany: () => [{ workflowRunId: RUN }], findUniqueOrThrow: () => row },
    project: { findUniqueOrThrow: () => ({ sourceRevision: 1 }) },
    transcript: { findUnique: () => null },
  };
  return new Proxy({}, {
    get(_target, model: string) {
      if (model === "then") return undefined;
      if (model === "$queryRaw") return query;
      return new Proxy({}, { get(_inner, method: string) {
        return async () => {
          const handler = models[model]?.[method];
          if (!handler) throw new Error(`unexpected ${model}.${method}`);
          return handler();
        };
      } });
    },
  }) as Prisma.TransactionClient;
}

function recordDispatches() {
  const appended: Appended[] = [];
  spies.push(spyOn(executionDispatch, "appendExecutionDispatch").mockImplementation((async (_tx: unknown, value: Appended) => {
    appended.push(value);
    return { reference: { ...value, dispatchId: `dispatch-${appended.length}` } };
  }) as never));
  return appended;
}

describe("restore redispatch of a render group", () => {
  test("an admitted group gets its driver and the new generation's watchdog", async () => {
    const appended = recordDispatches();
    const result = await redispatchRenderGroupPage(transaction({ operationDeadlineAt: DEADLINE }), page);
    expect(result.dispatchIds).toEqual(["dispatch-1", "dispatch-2"]);
    const [driver, watchdog] = appended;
    expect(driver).toMatchObject({ kind: "operation_driver", subject: { kind: "render_group", id: GROUP }, generation: 3, deploymentEpoch: 2, dueAt: CUTOFF });
    expect(driver?.deadlineKind).toBeUndefined();
    expect(watchdog).toEqual({ kind: "operation_driver", subject: { kind: "render_group", id: GROUP }, generation: 3, deploymentEpoch: 2, inputHash: driver!.inputHash,
      dueAt: DEADLINE, deadlineKind: "operation", observedDeadlineAt: DEADLINE });
  });

  test("a group never admitted to a slot gets only its driver", async () => {
    const appended = recordDispatches();
    const result = await redispatchRenderGroupPage(transaction({ status: "queued" }), page);
    expect(result.dispatchIds).toEqual(["dispatch-1"]);
    expect(appended.filter(value => value.deadlineKind === "operation")).toEqual([]);
  });
});
