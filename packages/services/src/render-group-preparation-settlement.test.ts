import { describe, expect, test } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { RenderGroupExecutionService, capsuleMatchesWork, type RenderGroupExecutionDependencies } from "./render-group-execution";

const id = () => crypto.randomUUID();
const reference = { dispatchId: id(), deploymentEpoch: 1, kind: "modal_execution", subject: { kind: "render_group", id: id() }, generation: 1, inputHash: "e".repeat(64) } as ExecutionDispatchReference;
const preparationId = id();

/**
 * The real `prepareExecution` and the real `RenderGroupLifecycle.failPreparation`, over a fake domain and
 * preparation service: only the group's locked transaction state and the settlement write are faked.
 */
function harness(options: { unusable: boolean }) {
  const calls = { admit: 0, unusable: 0, settled: [] as string[], registered: [] as string[][] };
  const preparation = {
    admitForGroup: async () => { calls.admit++; return { kind: "failed" as const, code: "clip_preparation_stale" as const, preparationId, bindingHash: "a".repeat(64), dueAt: new Date(Date.now() + 60_000), dispatchIds: [] }; },
    unusableWithinTransaction: async () => { calls.unusable++; return options.unusable; },
    readReadyForGroup: async () => { throw new Error("a failed admission never reads a ready preparation"); },
  };
  const dependencies = { toolchainFingerprint: "b".repeat(64), maxAdmittedGroups: 4, preparation, inputStorage: { write: async () => { throw new Error("no write"); }, read: async () => { throw new Error("no read"); } },
    snapshot: async () => { throw new Error("no snapshot"); }, register: async (ids: readonly string[]) => { calls.registered.push([...ids]); } } as unknown as RenderGroupExecutionDependencies;
  const service = new RenderGroupExecutionService({} as PrismaClient, dependencies);
  const group = { id: reference.subject.id, status: "queued", attemptToken: null, preparationId, inputStorageKey: null, workSetGeneration: id(), generation: 1, deploymentEpoch: 1 };
  const lifecycle = service.domain as unknown as Record<string, unknown>;
  // The locked transaction: `tx.clipPreparation.findUnique` finds the linked row; settling records its code.
  lifecycle.transaction = async (operation: (tx: unknown) => Promise<unknown>) => operation({ clipPreparation: { findUnique: async () => ({ id: preparationId, status: "queued" }) } });
  lifecycle.prepareInputWithinTransaction = async () => ({ kind: "ready", group, parent: { id: id(), projectId: id() }, deadlineAt: new Date(Date.now() + 60_000), deadlineDispatchId: id(), dispatchIds: ["d-ready"] });
  lifecycle.expireQueuedExecution = async (_tx: unknown, _state: unknown, _reference: unknown, _event: string, code: string) => { calls.settled.push(code); return { dispatchIds: ["d-settled"] }; };
  return { service, calls };
}

describe("a declined settlement is retried, never terminal", () => {
  test("admission failed but the recheck no longer holds: prepareExecution throws retryable render_input_unavailable, settles nothing, and the next attempt admits again", async () => {
    const { service, calls } = harness({ unusable: false });
    await expect(service.prepareExecution(reference)).rejects.toThrow("render_input_unavailable");
    expect(calls.settled).toEqual([]);
    expect(calls.unusable).toBe(1);
    // The driver's next attempt starts from admission, not from a cached verdict.
    await expect(service.prepareExecution(reference)).rejects.toThrow("render_input_unavailable");
    expect(calls.admit).toBe(2);
    expect(calls.unusable).toBe(2);
    expect(calls.settled).toEqual([]);
  });

  test("with the recheck holding the group settles with the admission's code and prepareExecution is terminal", async () => {
    const { service, calls } = harness({ unusable: true });
    expect(await service.prepareExecution(reference)).toEqual({ kind: "terminal" });
    expect(calls.settled).toEqual(["clip_preparation_stale"]);
    expect(calls.registered.at(-1)).toEqual(["d-ready", "d-settled"]);
  });
});

describe("the render capsule's edit", () => {
  const input = (over: Partial<{ editorRevision: number; watermark: boolean }> = {}) => ({ edit: { editorRevision: over.editorRevision ?? 4 }, watermark: over.watermark ?? true }) as Parameters<typeof capsuleMatchesWork>[0];
  const configuration = ["automatic", id(), 4, 1, true];

  test("the frozen edit agrees with the group's configuration; an automatic group's work revision follows it", () => {
    expect(capsuleMatchesWork(input(), { editorRevision: 4 }, configuration)).toBe(true);
    expect(capsuleMatchesWork(input({ editorRevision: 5 }), { editorRevision: 4 }, configuration)).toBe(false);
    expect(capsuleMatchesWork(input(), { editorRevision: 5 }, configuration)).toBe(false);
    expect(capsuleMatchesWork(input({ watermark: false }), { editorRevision: 4 }, configuration)).toBe(false);
    // A non-automatic export carries its own revision; the work row's is not compared.
    expect(capsuleMatchesWork(input(), { editorRevision: null }, ["manual", id(), 4, 1, true])).toBe(true);
    expect(capsuleMatchesWork(input(), { editorRevision: 4 }, ["automatic", id(), 4, 1])).toBe(false);
    expect(capsuleMatchesWork(input(), { editorRevision: 4 }, "not an array")).toBe(false);
  });
});
