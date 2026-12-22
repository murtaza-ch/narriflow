import { describe, expect, spyOn, test } from "bun:test";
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
function harness(options: { unusable: boolean; refused?: string }) {
  const calls = { admit: 0, unusable: 0, settled: [] as string[], registered: [] as string[][] };
  const preparation = {
    admitForGroup: async () => { calls.admit++; return { kind: "failed" as const, code: "clip_preparation_stale" as const, preparationId, bindingHash: "a".repeat(64), dueAt: new Date(Date.now() + 60_000), dispatchIds: [] }; },
    unusableWithinTransaction: async () => { calls.unusable++; return options.unusable; },
    readReadyForGroup: async () => { throw new Error("a failed admission never reads a ready preparation"); },
  };
  const dependencies = { toolchainFingerprint: "b".repeat(64), maxAdmittedGroups: 4, preparation, inputStorage: { write: async () => { throw new Error("no write"); }, read: async () => { throw new Error("no read"); } },
    snapshot: async () => { throw new Error("no snapshot"); }, register: async (ids: readonly string[]) => { calls.registered.push([...ids]); if (options.refused && ids.includes(options.refused)) throw new Error("Queue unavailable"); } } as unknown as RenderGroupExecutionDependencies;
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

  test("a settled group stays terminal when the wakes its settlement committed cannot be delivered", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { service, calls } = harness({ unusable: true, refused: "d-settled" });
      expect(await service.prepareExecution(reference)).toEqual({ kind: "terminal" });
      expect(calls.registered.at(-1)).toContain("d-settled");
    } finally { warn.mockRestore(); }
  });
});

describe("wakes for the groups a preparation granted a permit", () => {
  const dueAt = new Date("2026-12-22T10:45:00.000Z");
  /** The outcomes of the first and last locked transaction, over a group whose input is already stored. */
  function outcomes(first: Record<string, unknown>, last?: Record<string, unknown>, refused: readonly string[] = []) {
    const registered: string[][] = [];
    const service = new RenderGroupExecutionService({} as PrismaClient, { toolchainFingerprint: "b".repeat(64), maxAdmittedGroups: 4,
      preparation: { admitForGroup: async () => ({ kind: "wait", preparationId, bindingHash: "a".repeat(64), dueAt, dispatchIds: ["d-preparation"] }) },
      register: async (ids: readonly string[]) => { registered.push([...ids]); if (ids.some(entry => refused.includes(entry))) throw new Error("Queue unavailable"); } } as unknown as RenderGroupExecutionDependencies);
    const domain = service.domain as unknown as Record<string, unknown>;
    domain.prepareInputDeadline = async () => first;
    domain.admitPreparedExecution = async () => last;
    return { service, registered };
  }

  test("a waiting render is left to the driver, which alone calls Modal", async () => {
    const group = { id: reference.subject.id, inputStorageKey: "input" }, prepared = { kind: "waiting", deliveryId: "d-watchdog", dispatchIds: ["d-watchdog", "d-native"] };
    const { service, registered } = outcomes({ kind: "ready", group, dispatchIds: ["d-own"], deadlineDispatchId: "d-own" }, prepared);
    expect(await service.prepareExecution(reference)).toEqual(prepared as never);
    expect(registered).toEqual([["d-own"]]);
  });
  const ready = (inputStorageKey: string | null) => ({ kind: "ready", group: { id: id(), inputStorageKey }, parent: { id: id() }, deadlineAt: dueAt, deadlineDispatchId: "d-own", dispatchIds: ["d-own", "d-other"] });

  test("are delivered for every outcome that carries them, and a failed delivery never fails the step", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const kind of ["capacity_wait", "superseded", "terminal"]) {
        const outcome = { kind, ...(kind === "capacity_wait" ? { dueAt } : {}), dispatchIds: ["d-other"] };
        for (const refused of [[], ["d-other"]]) {
          const first = outcomes(outcome, undefined, refused);
          expect(await first.service.prepareExecution(reference)).toMatchObject({ kind: kind as "terminal" });
          expect(first.registered).toEqual([["d-other"]]);
          const last = outcomes({ ...ready("input"), dispatchIds: ["d-own"] }, outcome, refused);
          expect(await last.service.prepareExecution(reference)).toMatchObject({ kind: kind as "terminal" });
          expect(last.registered).toEqual([["d-own"], ["d-other"]]);
        }
      }
      expect(warn.mock.calls).toHaveLength(6);
    } finally { warn.mockRestore(); }
  });

  test("go out before the group's own watchdog, whose failure does repeat the step", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const other = outcomes(ready(null), undefined, ["d-other"]);
      // The driver delivers what this names and fails with it, so another group's wake is not in it.
      expect(await other.service.prepareExecution(reference)).toEqual({ kind: "dependency_wait", dueAt, deadlineDispatchId: "d-own", dispatchIds: ["d-own", "d-preparation"] });
      expect(other.registered).toEqual([["d-other"], ["d-own"]]);
      const own = outcomes(ready(null), undefined, ["d-own"]);
      await expect(own.service.prepareExecution(reference)).rejects.toThrow("Queue unavailable");
      expect(own.registered).toEqual([["d-other"], ["d-own"]]);
    } finally { warn.mockRestore(); }
  });

  test("a sleep still depends on the group's own watchdog", async () => {
    const { service } = outcomes({ kind: "sleep", dueAt, dispatchIds: ["d-own"] }, undefined, ["d-own"]);
    await expect(service.prepareExecution(reference)).rejects.toThrow("Queue unavailable");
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
