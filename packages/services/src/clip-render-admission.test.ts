import { expect, test } from "bun:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import { bindServiceTestEnvironment } from "./runtime-test-support";
import { WorkflowRunLifecycle } from "./workflow-run-lifecycle";

const PROJECT = "00000000-0000-4000-8000-000000000001";
const CLIP = "00000000-0000-4000-8000-000000000003";
const RUN = "00000000-0000-4000-8000-0000000000a1";
const variants = [{ clipId: CLIP, aspectRatio: "ratio_9_16" as const, resolution: "1080p" as const }];

/** A transaction that records its raw SQL. The render key's run already exists and has finished,
 * so admission replays it without registering anything. */
function recordingTransaction(existing: { id: string } | null = { id: RUN }) {
  const sql: string[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      sql.push(strings.join("?").replace(/\s+/g, " ").trim());
      return [{ epoch: 1, admissionOpen: true, locked: false }];
    },
    workflowRun: { findUnique: async () => existing, count: async () => 0 },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, sql };
}

const admissionStatements = (sql: string[]) => sql.filter((statement) => statement.includes("\"ExecutionEpoch\"") || statement.includes("pg_advisory_xact_lock"));

test("render admission inside the caller's locked transaction reads neither the admission nor the Project lock again", bindServiceTestEnvironment(async () => {
  const { tx, sql } = recordingTransaction();
  const lifecycle = new WorkflowRunLifecycle({ prisma: {} as PrismaClient });
  const admitted = await lifecycle.admitClipRendering({ projectId: PROJECT, idempotencyKey: "render:1", variants }, { tx, admission: { epoch: 1, admissionOpen: true } });
  expect(admitted).toEqual({ id: RUN, created: false });
  expect(admissionStatements(sql)).toEqual([]);
}));

test("standalone render admission still takes the admission and Project locks itself", bindServiceTestEnvironment(async () => {
  const { tx, sql } = recordingTransaction();
  const prisma = { $transaction: async (operation: (tx: Prisma.TransactionClient) => Promise<unknown>) => operation(tx) } as unknown as PrismaClient;
  expect(await new WorkflowRunLifecycle({ prisma }).admitClipRendering({ projectId: PROJECT, idempotencyKey: "render:1", variants })).toEqual({ id: RUN, created: false });
  expect(admissionStatements(sql)).toHaveLength(2);
}));

test("new render work is refused by the admission the caller read, without another read", bindServiceTestEnvironment(async () => {
  const { tx, sql } = recordingTransaction(null);
  const lifecycle = new WorkflowRunLifecycle({ prisma: {} as PrismaClient });
  await expect(lifecycle.admitClipRendering({ projectId: PROJECT, idempotencyKey: "render:2", variants }, { tx, admission: { epoch: 1, admissionOpen: false } }))
    .rejects.toMatchObject({ code: "execution_admission_closed" });
  expect(admissionStatements(sql)).toEqual([]);
}));

test("a clip that is not the Project's refuses the whole admission before any write", bindServiceTestEnvironment(async () => {
  const { tx } = recordingTransaction(null);
  // No other model exists here: a write would throw a different error.
  Object.assign(tx, { clip: { findMany: async () => [{ renders: [] }] } });
  const other = { ...variants[0]!, clipId: "00000000-0000-4000-8000-000000000004" };
  await expect(new WorkflowRunLifecycle({ prisma: {} as PrismaClient }).admitClipRendering({ projectId: PROJECT, idempotencyKey: "render:3", variants: [...variants, other] },
    { tx, admission: { epoch: 1, admissionOpen: true } })).rejects.toThrow("clip_render_admission_invalid");
}));
