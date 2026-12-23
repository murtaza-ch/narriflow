import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { Prisma, type PrismaClient } from "@prisma/client";
import { EDITOR_PACKAGE_MAX_BYTES } from "@narriflow/validators";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import * as executionDispatch from "./execution-dispatch";
import { renderGroupExportIdentity } from "./render-group-contract";
import { renderArtifactBindingHash } from "./render-artifact";
import * as renderCapacity from "./render-capacity";
import { RenderGroupAttemptLost, RenderGroupLifecycle, type RenderGroupExecutionReference } from "./render-group-lifecycle";
import { bindServiceTestEnvironment } from "./runtime-test-support";
import * as workflowDispatch from "./workflow-dispatch";

/**
 * The parent's wake no longer re-appends each admitted group's operation
 * watchdog. That is safe because every command that gives a live group an
 * operation deadline, or a new generation under one, commits the watchdog for
 * exactly that (generation, deadline) in the same transaction:
 * permit grant, acquisition and a retry. These tests pin all three; the
 * restore redispatch is pinned in `execution-redispatch-render-group.test.ts`.
 */

const NOW = new Date("2026-12-20T12:00:00.000Z");
const DEADLINE = new Date(NOW.getTime() + 45 * 60_000);
const PROJECT = "00000000-0000-4000-8000-000000000001";
const CLIP = "00000000-0000-4000-8000-000000000002";
const WORKSPACE = "00000000-0000-4000-8000-000000000003";
const RUN = "00000000-0000-4000-8000-0000000000a1";
const WORK_SET = "00000000-0000-4000-8000-0000000000a2";
const GROUP = "00000000-0000-4000-8000-0000000000a3";
const TOKEN = "00000000-0000-4000-8000-0000000000a4";
const RENDER = "00000000-0000-4000-8000-0000000000a5";
const PREPARATION = "00000000-0000-4000-8000-0000000000a6";
const DRIVER = "00000000-0000-4000-8000-0000000000a7";
const HASH = "d".repeat(64);
const exportIdentity = renderGroupExportIdentity({ clipId: CLIP, exportId: null, editorRevision: 1, resolution: "1080p", watermark: false });
const driverReference: ExecutionDispatchReference = { dispatchId: DRIVER, deploymentEpoch: 1, kind: "operation_driver", subject: { kind: "render_group", id: GROUP }, generation: 2, inputHash: HASH };
const input = { inputStorageKey: "projects/p/render-groups/g/i.json", inputEtag: '"e"', inputByteLength: BigInt(10), inputChecksumSha256: "f".repeat(64) };

type Appended = executionDispatch.AppendExecutionDispatchInput;
const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

/** Records every obligation a command appends. */
function recordDispatches() {
  const appended: Appended[] = [];
  const record = async (_tx: unknown, value: Appended) => { appended.push(value); return { reference: { ...value, dispatchId: crypto.randomUUID() } }; };
  spies.push(spyOn(executionDispatch, "appendExecutionDispatch").mockImplementation(record as never));
  spies.push(spyOn(workflowDispatch, "appendWorkflowRunDispatch").mockImplementation((async () => ({ reference: { dispatchId: crypto.randomUUID(), deploymentEpoch: 1, kind: "render_run",
    subject: { kind: "workflow_run", id: RUN }, generation: 1, inputHash: HASH } })) as never));
  return appended;
}
const watchdogs = (appended: Appended[]) => appended.filter(value => value.deadlineKind === "operation");

/** One render group with one pending member, in the state the caller names.
 * Writes to the group persist, so a test can read what a command stored. */
function transaction(group: Record<string, unknown>, member: { invalidatedAt: Date | null } = { invalidatedAt: null }, options: { free?: number[]; locked?: boolean; wakeKind?: string } = {}) {
  const row = { id: GROUP, workflowRunId: RUN, workSetGeneration: WORK_SET, clipId: CLIP, exportIdentity, status: "queued", generation: 2, deploymentEpoch: 1,
    attemptToken: null, leaseOwner: null, leaseExpiresAt: null, heartbeatAt: null, nextAttemptAt: null, operationDeadlineAt: null, chargedAttemptCount: 0,
    capacityWaitSince: null, preparationId: PREPARATION, createdAt: NOW, ...input, ...group };
  const parent = { id: RUN, projectId: PROJECT, stage: "clip_rendering", status: "waiting", renderWorkSetGeneration: WORK_SET, deploymentEpoch: 1, progress: 0 };
  const created: Array<Record<string, unknown>> = [];
  const rows: Record<string, Record<string, (args: never) => unknown>> = {
    workflowRun: { findUnique: () => parent },
    renderGroup: {
      findUnique: () => ({ ...row, workflowRun: { ...parent, project: { workspaceId: WORKSPACE, sourceRevision: 1 } },
        preparation: { projectId: PROJECT, clipId: CLIP, deploymentEpoch: 1, sourceRevision: 1 } }),
      findUniqueOrThrow: () => ({ ...row }),
      findMany: () => [{ id: GROUP, clipId: CLIP, exportIdentity }],
      update: ({ data }: { data: Record<string, unknown> }) => {
        const generation = data.generation ? row.generation + 1 : row.generation;
        return { ...Object.assign(row, data, { generation }) };
      },
    },
    renderGroupMember: { findMany: () => [{ groupId: GROUP, clipRenderId: RENDER, ...member }] },
    clipRender: { findMany: () => [{ id: RENDER, clipId: CLIP, workflowRunId: RUN, resolution: "1080p", editorRevision: null, clip: { editorRevision: 1 }, exportVariant: null,
      exportVariantId: null, status: "pending", failureDisposition: null }] },
    project: { findUnique: () => ({ ingestStatus: "ready", sourceStorageKey: "sources/a.mp4", sourceRevision: 1 }),
      findFirst: () => ({ id: PROJECT, workspaceId: WORKSPACE, workspace: { pricingTier: "pro", status: "active" } }) },
    clipPreparation: { findUnique: () => ({ id: PREPARATION, status: "completed", projectId: PROJECT, clipId: CLIP, deploymentEpoch: 1, sourceRevision: 1 }) },
    executionAttempt: { findUnique: () => ({ attemptToken: TOKEN, ...input }), findMany: () => [],
      create: ({ data }: { data: Record<string, unknown> }) => { created.push(data); return data; } },
    renderGroupExecution: { create: ({ data }: { data: unknown }) => data },
  };
  const { free = [1], locked = false, wakeKind = null } = options, permits: Array<[number[], string[]]> = [];
  const query = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = Prisma.sql(strings, ...values).sql;
    if (text.includes('AS "free"')) return [{ free: free.length }];
    if (text.includes('p."slot" = ANY(') || text.includes("FOR UPDATE OF p SKIP LOCKED")) return locked ? [] : free.slice(0, 1).map(slot => ({ slot }));
    if (text.includes("FOR UPDATE SKIP LOCKED")) return [{ id: GROUP, generation: row.generation }];
    if (text.includes('UPDATE "RenderPermit"')) { permits.push(values as [number[], string[]]); return 1; }
    if (text.includes('SET "operationDeadlineAt"')) { Object.assign(row, { operationDeadlineAt: values[0], capacityWaitSince: null, nextAttemptAt: null }); return 1; }
    if (text.includes("ExecutionEpoch")) return [{ epoch: 1 }];
    if (text.includes("clock_timestamp")) return [{ now: NOW }];
    if (text.includes("SELECT * FROM \"ExecutionDispatch\" WHERE \"id\"")) return [{ id: DRIVER, deploymentEpoch: 1, kind: "operation_driver", subjectKind: "render_group", subjectId: GROUP,
      generation: 2, inputHash: HASH, deliveryKey: "ed_driver", dueAt: NOW, nextDeliveryAt: NOW, deliveryAttempts: 1, acknowledgedAt: NOW, destinationId: "d", wakeKind,
      deadlineKind: null, observedDeadlineAt: null, deadLetteredAt: null, errorCode: null }];
    if (text.includes("FROM \"Clip\"")) return [{ id: CLIP, editorRevision: 1 }];
    return [];
  };
  const tx = new Proxy({}, {
    get(_target, model: string) {
      if (model === "then") return undefined;
      if (model === "$queryRaw" || model === "$executeRaw") return query;
      if (model === "$transaction") return (operation: (inner: unknown) => Promise<unknown>) => operation(tx);
      return new Proxy({}, {
        get(_inner, method: string) {
          return async (args: never) => {
            const handler = rows[model]?.[method];
            if (!handler) throw new Error(`unexpected ${model}.${method}`);
            return handler(args);
          };
        },
      });
    },
  });
  return { tx: tx as Prisma.TransactionClient, row, permits, created };
}

const executionRef: RenderGroupExecutionReference = { groupId: GROUP, workflowRunId: RUN, workSetGeneration: WORK_SET, projectId: PROJECT, generation: 2, deploymentEpoch: 1, attemptToken: TOKEN,
  work: { clipId: CLIP, exportIdentity } as RenderGroupExecutionReference["work"] };

describe("every admitted render group has a live watchdog", () => {
  test("a grant binds a permit, sets the deadline and commits its watchdog together", bindServiceTestEnvironment(async () => {
    const appended = recordDispatches();
    const { tx, row, permits } = transaction({ nextAttemptAt: new Date(NOW.getTime() + 60_000), capacityWaitSince: NOW });
    const lifecycle = new RenderGroupLifecycle({ prisma: tx as unknown as PrismaClient, maxAdmittedGroups: 1 });
    const prepared = await lifecycle.prepareInputDeadline(driverReference);
    expect(prepared.kind).toBe("ready");
    const deadline = new Date(NOW.getTime() + 45 * 60_000);
    // The stored deadline and the watchdog's observed deadline are one value.
    expect(row.operationDeadlineAt).toEqual(deadline);
    expect(permits).toEqual([[[1], [GROUP]]]);
    expect(watchdogs(appended)).toEqual([{ deploymentEpoch: 1, generation: 2, kind: "operation_driver", subject: { kind: "render_group", id: GROUP }, inputHash: HASH,
      dueAt: deadline, deadlineKind: "operation", observedDeadlineAt: deadline }]);
  }));

  test("acquisition commits the watchdog for the deadline it records", bindServiceTestEnvironment(async () => {
    const appended = recordDispatches();
    const { tx } = transaction({ operationDeadlineAt: DEADLINE });
    const lifecycle = new RenderGroupLifecycle({ prisma: {} as PrismaClient, maxAdmittedGroups: 1 });
    await lifecycle.acquireExecution(tx, executionRef, { reference: { ...driverReference, kind: "modal_execution" }, attemptToken: TOKEN, owner: "owner-1", functionName: "render_group",
      leaseExpiresAt: new Date(NOW.getTime() + 120_000), operationDeadlineAt: DEADLINE } as never);
    expect(watchdogs(appended)).toEqual([{ deploymentEpoch: 1, generation: 2, kind: "operation_driver", subject: { kind: "render_group", id: GROUP }, inputHash: HASH,
      dueAt: DEADLINE, deadlineKind: "operation", observedDeadlineAt: DEADLINE }]);
  }));

  test("a retry moves the group to a new generation and re-arms the same deadline at it", bindServiceTestEnvironment(async () => {
    const appended = recordDispatches();
    const { tx, row } = transaction({ operationDeadlineAt: DEADLINE, nextAttemptAt: new Date(NOW.getTime() + 60_000) });
    const lifecycle = new RenderGroupLifecycle({ prisma: {} as PrismaClient, maxAdmittedGroups: 1 }) as unknown as { executionWakes(...args: unknown[]): Promise<{ dispatchIds: string[] }> };
    const wakes = await lifecycle.executionWakes(tx, executionRef, HASH, true);
    expect(row.generation).toBe(3);
    // The old generation's watchdog is fenced out by the generation check; the new one is armed here.
    expect(watchdogs(appended)).toEqual([{ deploymentEpoch: 1, generation: 3, kind: "operation_driver", subject: { kind: "render_group", id: GROUP }, inputHash: HASH,
      dueAt: DEADLINE, deadlineKind: "operation", observedDeadlineAt: DEADLINE }]);
    expect(wakes.dispatchIds).toHaveLength(4);
  }));

  test("acquisition refuses a group without the exact deadline its grant wrote, and never writes one", bindServiceTestEnvironment(async () => {
    recordDispatches();
    const lifecycle = new RenderGroupLifecycle({ prisma: {} as PrismaClient, maxAdmittedGroups: 1 });
    for (const operationDeadlineAt of [null, new Date(DEADLINE.getTime() - 1)]) {
      const { tx, row } = transaction({ operationDeadlineAt });
      await expect(lifecycle.acquireExecution(tx, executionRef, { reference: { ...driverReference, kind: "modal_execution" }, attemptToken: TOKEN, owner: "owner-1", functionName: "render_group",
        leaseExpiresAt: new Date(NOW.getTime() + 120_000), operationDeadlineAt: DEADLINE } as never)).rejects.toBeInstanceOf(RenderGroupAttemptLost);
      expect([row.status, row.operationDeadlineAt] as unknown[]).toEqual(["queued", operationDeadlineAt]);
    }
  }));

  test("a retry of a group never granted a permit has no deadline to arm", bindServiceTestEnvironment(async () => {
    const appended = recordDispatches();
    const { tx } = transaction({ nextAttemptAt: new Date(NOW.getTime() + 60_000) });
    const lifecycle = new RenderGroupLifecycle({ prisma: {} as PrismaClient, maxAdmittedGroups: 1 }) as unknown as { executionWakes(...args: unknown[]): Promise<{ dispatchIds: string[] }> };
    await lifecycle.executionWakes(tx, executionRef, HASH, true);
    expect(watchdogs(appended)).toEqual([]);
  }));
});

describe("a group refused a render permit", () => {
  const prepare = async (options: Parameters<typeof transaction>[2], group: Record<string, unknown> = {}) => {
    const appended = recordDispatches(), { tx, row, permits } = transaction(group, undefined, options);
    const prepared = await new RenderGroupLifecycle({ prisma: tx as unknown as PrismaClient, maxAdmittedGroups: 1 }).prepareInputDeadline(driverReference);
    return { prepared, row, permits, appended };
  };

  test("waits in line for its wake, without a deadline, a permit or a retry time", bindServiceTestEnvironment(async () => {
    const { prepared, row, permits, appended } = await prepare({ free: [] });
    expect(prepared).toEqual({ kind: "capacity_wait", dueAt: new Date(NOW.getTime() + 60 * 60_000), dispatchIds: [] });
    expect([row.capacityWaitSince, row.operationDeadlineAt, row.nextAttemptAt, row.status] as unknown[]).toEqual([NOW, null, null, "queued"]);
    expect([permits, appended]).toEqual([[], []]);
  }));

  test("reads again in 5 to 10 seconds only when a permit was free and out of reach", bindServiceTestEnvironment(async () => {
    const { prepared } = await prepare({ free: [1], locked: true });
    // The group id's first 16 bits are zero, so its spread is too.
    expect(prepared).toEqual({ kind: "capacity_wait", dueAt: new Date(NOW.getTime() + 5_000), dispatchIds: [] });
  }));

  test("keeps its place when it is refused again", bindServiceTestEnvironment(async () => {
    const since = new Date(NOW.getTime() - 600_000);
    expect((await prepare({ free: [] }, { capacityWaitSince: since })).row.capacityWaitSince as unknown).toEqual(since);
  }));

  test("carries the wakes of the groups it granted, whichever wake ran it", bindServiceTestEnvironment(async () => {
    spies.push(spyOn(renderCapacity, "grantRenderPermits").mockImplementation(async () => ({ now: NOW, selfDeadlineAt: null, dispatchIds: ["d-other"], sawFree: false })));
    expect((await prepare({})).prepared).toMatchObject({ kind: "capacity_wait", dispatchIds: ["d-other"] });
    expect((await prepare({ wakeKind: "preparation_outcome" })).prepared).toEqual({ kind: "superseded", dispatchIds: ["d-other"] });
  }));

  test("a granted group carries them beside its own watchdog", bindServiceTestEnvironment(async () => {
    spies.push(spyOn(renderCapacity, "grantRenderPermits").mockImplementation(async () => ({ now: NOW, selfDeadlineAt: DEADLINE, dispatchIds: ["d-other"], sawFree: false })));
    const { prepared } = await prepare({});
    expect(prepared.kind === "ready" ? prepared.dispatchIds : []).toEqual([prepared.kind === "ready" ? prepared.deadlineDispatchId : "", "d-other"]);
  }));
});

describe("an Editor Package's group", () => {
  const EXPORT = "00000000-0000-4000-8000-0000000000b1";
  const packageIdentity = renderGroupExportIdentity({ clipId: CLIP, exportId: EXPORT, editorRevision: 1, resolution: "1080p", watermark: false, deliverable: "editor_package" });

  test("gets its deadline and watchdog at once, asks for no permit and never waits in line", bindServiceTestEnvironment(async () => {
    const grant = spyOn(renderCapacity, "grantRenderPermits");
    spies.push(grant);
    const appended = recordDispatches();
    // No permit is free, which would park any other group.
    const { tx, row, permits } = transaction({ exportIdentity: packageIdentity }, undefined, { free: [] });
    const prepared = await new RenderGroupLifecycle({ prisma: tx as unknown as PrismaClient, maxAdmittedGroups: 1 }).prepareInputDeadline(driverReference);
    expect(prepared.kind).toBe("ready");
    expect(grant).not.toHaveBeenCalled();
    expect([row.operationDeadlineAt, row.capacityWaitSince] as unknown[]).toEqual([DEADLINE, null]);
    expect(permits).toEqual([]);
    expect(watchdogs(appended)).toMatchObject([{ generation: 2, dueAt: DEADLINE, observedDeadlineAt: DEADLINE }]);
  }));

  test("runs as its own function: neither kind of group accepts the other's", bindServiceTestEnvironment(async () => {
    recordDispatches();
    const lifecycle = new RenderGroupLifecycle({ prisma: {} as PrismaClient, maxAdmittedGroups: 1 });
    const acquire = (identity: string, functionName: string) => lifecycle.acquireExecution(transaction({ exportIdentity: identity, operationDeadlineAt: DEADLINE }).tx,
      { ...executionRef, work: { clipId: CLIP, exportIdentity: identity } as RenderGroupExecutionReference["work"] },
      { reference: { ...driverReference, kind: "modal_execution" }, attemptToken: TOKEN, owner: "owner-1", functionName, leaseExpiresAt: new Date(NOW.getTime() + 120_000), operationDeadlineAt: DEADLINE } as never);
    await expect(acquire(packageIdentity, "render_group")).rejects.toBeInstanceOf(RenderGroupAttemptLost);
    await expect(acquire(exportIdentity, "editor_package")).rejects.toBeInstanceOf(RenderGroupAttemptLost);
    expect((await acquire(packageIdentity, "editor_package"))?.dispatchIds).toHaveLength(2);
  }));

  test("is dispatched to the function that builds packages, and a video group to the renderer", bindServiceTestEnvironment(async () => {
    recordDispatches();
    spies.push(spyOn(executionDispatch, "appendStableExecutionDispatch").mockImplementation((async (_tx: unknown, value: object) => ({ reference: { ...value, dispatchId: DRIVER } })) as never));
    for (const [identity, functionName] of [[packageIdentity, "editor_package"], [exportIdentity, "render_group"]] as const) {
      const { tx, created } = transaction({ exportIdentity: identity, operationDeadlineAt: DEADLINE });
      await new RenderGroupLifecycle({ prisma: tx as unknown as PrismaClient, maxAdmittedGroups: 1 }).admitPreparedExecution(driverReference);
      expect(created).toMatchObject([{ functionName, operationDeadlineAt: DEADLINE }]);
    }
  }));

  test("commits a ZIP and nothing else as its file, and a video group commits no ZIP", bindServiceTestEnvironment(async () => {
    const lifecycle = new RenderGroupLifecycle({ prisma: {} as PrismaClient, maxAdmittedGroups: 1 });
    const complete = spyOn(lifecycle, "completeClipRenderVariantWithinTransaction").mockResolvedValue(true);
    const commit = async (group: "render_group" | "editor_package", role: "render_variant" | "editor_package", contentType: string, byteLength = 10n) => {
      const identity = group === "editor_package" ? packageIdentity : exportIdentity;
      return lifecycle.commitArtifactExecution(transaction({ exportIdentity: identity }).tx, { ...executionRef, work: { clipId: CLIP, exportIdentity: identity } as RenderGroupExecutionReference["work"] },
        { reference: { ...driverReference, kind: "modal_execution" }, attemptToken: TOKEN, owner: "owner-1", functionName: group } as never,
        { role, renderId: RENDER, storageKey: "k", contentType, byteLength, durationSec: 4, bindingHash: await renderArtifactBindingHash({ inputHash: HASH, renderId: RENDER, role }) } as never);
    };
    await expect(commit("editor_package", "editor_package", "video/mp4")).rejects.toThrow("Invalid prepared render artifact");
    await expect(commit("editor_package", "render_variant", "video/mp4")).rejects.toThrow("Invalid prepared render artifact");
    await expect(commit("render_group", "render_variant", "application/zip")).rejects.toThrow("Invalid prepared render artifact");
    await expect(commit("render_group", "editor_package", "application/zip")).rejects.toThrow("Invalid prepared render artifact");
    await expect(commit("editor_package", "editor_package", "application/zip", BigInt(EDITOR_PACKAGE_MAX_BYTES) + 1n)).rejects.toThrow("Invalid prepared render artifact");
    expect(complete).not.toHaveBeenCalled();
    await commit("editor_package", "editor_package", "application/zip");
    await commit("render_group", "render_variant", "video/mp4");
    expect(complete).toHaveBeenCalledTimes(2);
  }));
});

describe("a settled group's permit", () => {
  test("goes to the next waiter in the commit that settles it, and a retry keeps its own", bindServiceTestEnvironment(async () => {
    recordDispatches();
    const requests: renderCapacity.RenderPermitRequest[] = [];
    spies.push(spyOn(renderCapacity, "grantRenderPermits").mockImplementation(async (_tx, request) => { requests.push(request); return { now: NOW, selfDeadlineAt: null, dispatchIds: ["d-next"], sawFree: false }; }));
    const lifecycle = new RenderGroupLifecycle({ prisma: {} as PrismaClient, maxAdmittedGroups: 7 }) as unknown as { executionWakes(...args: unknown[]): Promise<{ dispatchIds: string[] }> };
    const settled = await lifecycle.executionWakes(transaction({ status: "completed", operationDeadlineAt: DEADLINE }).tx, executionRef, HASH, false);
    expect(settled.dispatchIds.at(-1)).toBe("d-next");
    expect(requests).toEqual([{ max: 7, deploymentEpoch: 1 }]);
    await lifecycle.executionWakes(transaction({ operationDeadlineAt: DEADLINE }).tx, executionRef, HASH, true);
    expect(requests).toHaveLength(1);
  }));
});

describe("a group settled without a render permit", () => {
  test("settles no later than the grant its deadline implies, so render turns can tell it took no permit", bindServiceTestEnvironment(async () => {
    recordDispatches();
    // An editor save already superseded the group's only variant.
    const { tx, row, permits } = transaction({}, { invalidatedAt: new Date(NOW.getTime() - 60_000) }, { free: [] });
    const lifecycle = new RenderGroupLifecycle({ prisma: tx as unknown as PrismaClient, maxAdmittedGroups: 1 });
    expect((await lifecycle.prepareInputDeadline(driverReference)).kind).toBe("terminal");
    const settled = row as typeof row & { settledAt: Date; operationDeadlineAt: Date };
    expect(settled.status).toBe("superseded");
    expect(permits).toEqual([]);
    expect(settled.operationDeadlineAt).toEqual(DEADLINE);
    expect(settled.settledAt.getTime()).toBeLessThanOrEqual(settled.operationDeadlineAt.getTime() - renderCapacity.RENDER_OPERATION_MS);
  }));
});
