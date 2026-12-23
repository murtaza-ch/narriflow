import { afterEach, expect, spyOn, test } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { DubbingExecution } from "./dubbing-execution";
import * as executionDispatch from "./execution-dispatch";
import { ExportBundleExecution } from "./export-bundle-execution";
import * as progressOutbox from "./progress-outbox";
import * as publicationDispatch from "./publication-dispatch";
import { PublicationExecution } from "./publication-execution";
import * as publicationLocks from "./publication-locks";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";
import * as workspaceEvent from "./workspace-event";

const WATCHDOG = "watchdog", START = "start", DEADLINE = new Date("2026-12-23T10:45:00.000Z"), NOW = new Date("2026-12-23T10:00:00.000Z");
const reference = { dispatchId: crypto.randomUUID(), deploymentEpoch: 1, kind: "operation_driver", subject: { kind: "workflow_run", id: crypto.randomUUID() }, generation: 1, inputHash: "a".repeat(64) } as ExecutionDispatchReference;
const input = { inputStorageKey: "key", inputEtag: '"etag"', inputByteLength: 3n, inputChecksumSha256: "b".repeat(64) };
const run = { id: reference.subject.id, status: "queued", attemptId: null, leaseOwner: null, leaseExpiresAt: null, operationDeadlineAt: DEADLINE, nextAttemptAt: null, createdAt: NOW };

const spies: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); });

/** The ledger's two rows, by what each append asks for, and what the service registered itself. */
function ledger(functionName: string) {
  spies.push(spyOn(executionDispatch, "appendExecutionDispatch").mockImplementation((async (_tx: unknown, row: { kind: string }) =>
    ({ reference: { ...reference, kind: row.kind, dispatchId: row.kind === "modal_execution" ? START : WATCHDOG } })) as never));
  for (const [target, method] of [[workspaceEvent, "flushWorkspaceEvents"], [progressOutbox, "flushProjectProgressDrains"]] as const) spies.push(spyOn(target as never, method as never).mockImplementation((async () => []) as never));
  const registered: string[] = [];
  const attempt = { attemptToken: "token", functionName, operationDeadlineAt: DEADLINE, ...input };
  const tx = { executionDispatch: { findUnique: async () => null }, executionAttempt: { findMany: async () => [attempt] }, dubCreditDebit: { findUnique: async () => ({ state: "reserved" }) } };
  return { registered, register: async (ids: readonly string[]) => { registered.push(...ids); }, database: { $transaction: (work: (client: unknown) => unknown) => work(tx) } as unknown as PrismaClient };
}

test("a bundle or a dub leaves its Modal start to the driver, after the watchdog", async () => {
  const bundles = ledger("export_bundle");
  const bundle = new ExportBundleExecution(bundles.database, { toolchainFingerprint: "c".repeat(64), register: bundles.register } as never);
  spies.push(spyOn(bundle as never, "bundleState" as never).mockImplementation((async () => ({ run, now: NOW, bundle: { ...input, operationDeadlineAt: DEADLINE } })) as never));
  expect(await bundle.prepareExecution(reference)).toMatchObject({ kind: "waiting", deliveryId: WATCHDOG, dispatchIds: [WATCHDOG, START], deadline: { reference: { dispatchId: START } } });
  expect(bundles.registered).toEqual([WATCHDOG]);

  const dubs = ledger("dub_mix");
  const dub = new DubbingExecution(dubs.database, { toolchainFingerprint: "c".repeat(64), register: dubs.register } as never);
  spies.push(spyOn(dub as never, "current" as never).mockImplementation((async () => ({ run, now: NOW, deadlineAt: DEADLINE, dub: input })) as never));
  expect(await dub.prepareExecution(reference)).toMatchObject({ kind: "waiting", deliveryId: WATCHDOG, dispatchIds: [WATCHDOG, START], deadline: { reference: { dispatchId: START } } });
  expect(dubs.registered).toEqual([WATCHDOG]);
});

test("a publication leaves its Modal start to the driver, also when the step runs again after a lost start", async () => {
  const post = { ...reference, subject: { kind: "social_publication", id: crypto.randomUUID() } } as ExecutionDispatchReference;
  const { registered, register } = ledger("publication");
  spies.push(spyOn(executionDispatch, "readExecutionDispatch").mockImplementation((async (_database: unknown, id: string) => ({ reference: { ...post, dispatchId: id, ...(id === START ? { kind: "modal_execution" } : {}) } })) as never));
  spies.push(spyOn(publicationLocks, "lockPublicationPost").mockImplementation((async () => {}) as never));
  spies.push(spyOn(publicationDispatch, "recoverPublicationDispatches").mockImplementation((async () => ["next-wake", START]) as never));
  const tx = { publicationClaim: { findFirst: async () => null }, executionDispatch: { findMany: async () => [{ id: START }] } };
  const claim = { id: "token", executorOwner: null, operationDeadlineAt: DEADLINE };
  // The repair, the locked snapshot of a post whose start is already admitted, and its watchdog.
  const steps = [(work: (client: unknown) => unknown) => work(tx), async () => ({ kind: "existing", post: { ...post, id: post.subject.id }, claim, existing: { dispatchId: START } }), (work: (client: unknown) => unknown) => work(tx)];
  const domain = new PublicationExecution({ $transaction: (work: (client: unknown) => unknown) => steps.shift()!(work) } as unknown as PrismaClient, { register } as never);
  for (const [method, answer] of [["epoch", 1], ["expireAccountSlot", undefined]] as const) spies.push(spyOn(domain as never, method as never).mockImplementation((async () => answer) as never));
  expect(await domain.prepareExecution(post)).toMatchObject({ kind: "waiting", deliveryId: WATCHDOG, dispatchIds: [WATCHDOG, START], deadline: { reference: { dispatchId: START }, attemptToken: "token" } });
  expect(registered).toEqual(["next-wake"]);
});

test("past its deadline a bundle or a dub ends without its watchdog's delivery, which may be dead", async () => {
  const late = new Date(DEADLINE.getTime() + 1), dead = async () => { throw new Error("dispatch_dead_lettered"); };
  const bundle = new ExportBundleExecution(ledger("export_bundle").database, { toolchainFingerprint: "c".repeat(64), register: dead } as never);
  spies.push(spyOn(bundle as never, "bundleState" as never).mockImplementation((async () => ({ run, now: late, bundle: { ...input, operationDeadlineAt: DEADLINE } })) as never));
  const dub = new DubbingExecution(ledger("dub_mix").database, { toolchainFingerprint: "c".repeat(64), register: dead } as never);
  spies.push(spyOn(dub as never, "current" as never).mockImplementation((async () => ({ run, now: late, deadlineAt: DEADLINE, dub: input })) as never));
  for (const domain of [bundle, dub]) {
    const expire = spyOn(domain, "expirePreparationDeadline").mockImplementation((async () => ({ kind: "expired" })) as never);
    spies.push(expire);
    expect(await domain.prepareExecution(reference)).toEqual({ kind: "terminal" });
    expect(expire).toHaveBeenCalledTimes(1);
  }
});

test("a bundle's step reads who owns the run only under the locks, so a build that just started is left alone", async () => {
  const order: string[] = [];
  let owner: string | null = null;
  const queued = { ...run, stage: "export_bundle", projectId: "project", project: { workspaceId: "workspace" } };
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes("ExecutionEpoch")) return [{ epoch: 1 }];
      // The build acquires the run while this step waits for the Workspace lock.
      if (sql.includes("pg_advisory")) owner = "live-build";
      order.push(/"(Project|WorkflowRun)"/.exec(sql)?.[1] ?? "advisory");
      return [];
    },
    workflowRun: { findUnique: async () => ({ ...queued, attemptId: owner }), findUniqueOrThrow: async () => ({ attemptId: owner }) },
  };
  spies.push(spyOn(executionDispatch, "readExecutionDispatch").mockImplementation((async () => ({ reference })) as never));
  const asked: unknown[] = [];
  spies.push(spyOn(WorkflowRunLifecycle.prototype, "lockExecution").mockImplementation((async (_tx: unknown, _reference: unknown, token: string) => { asked.push(token); return { kind: "terminal", disposition: { disposition: "completed" } }; }) as never));
  const bundle = new ExportBundleExecution({} as PrismaClient, { toolchainFingerprint: "c".repeat(64) } as never);
  expect(await (bundle as unknown as { bundleState(tx: unknown, reference: unknown): Promise<unknown> }).bundleState(tx, reference)).toBeNull();
  expect(asked).toEqual(["live-build"]);
  expect(order).toEqual(["advisory", "advisory", "Project", "WorkflowRun"]);
});
