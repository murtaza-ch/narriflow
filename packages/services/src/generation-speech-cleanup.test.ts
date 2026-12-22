import { describe, expect, test } from "bun:test";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { TranscriptUtterance } from "@narriflow/validators";
import { ExpectedDomainFailureError } from "./expected-domain-failure";
import { createGenerationSpeechCleanup, GENERATION_CLEANUP_COMMIT_RESERVE_MS, linkGenerationSpeechCleanup, PARENT_COMMAND_MS, reserveGenerationSpeechCleanup, settleGenerationSpeechCleanup,
  type GenerationCleanupOutcome, type GenerationCleanupPorts, type GenerationCleanupSettlement } from "./generation-speech-cleanup";
import { releaseSpeechCleanupHolds, reserveSpeechCleanupAnalysis, speechCleanupSubject } from "./speech-cleanup-analysis";
import type { TaggingRequestResult } from "./transcript-tagging-request";

// Deterministic fakes, no Postgres: an in-memory SpeechCleanupAnalysis table that interprets the `where` shapes the ledger
// uses, a credit budget in place of Processing Usage, and a model whose replies the test scripts. The ledger functions
// (reserve, settle, release) are the real ones.

const WORKSPACE = "10000000-0000-4000-8000-000000000001";
const PROJECT = "10000000-0000-4000-8000-000000000002";
const TRANSCRIPT = { id: "30000000-0000-4000-8000-000000000001", contentHash: "a".repeat(64) };

type Row = { id: string; workspaceId: string; subjectHash: string; state: "reserved" | "settled" | "released"; attemptToken: string; expiresAt: Date; debitSeconds: number;
  resultJson: unknown; reason: string | null; projectId: string | null; clipId: string | null };

function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "OR") return (condition as Record<string, unknown>[]).some((option) => matches(row, option));
    const value = row[key];
    if (condition && typeof condition === "object" && !(condition instanceof Date)) {
      const c = condition as { in?: unknown[]; gt?: Date };
      if (c.in && !c.in.includes(value)) return false;
      if (c.gt && !((value as Date).getTime() > c.gt.getTime())) return false;
      return true;
    }
    return value === condition;
  });
}
const clean = (data: Record<string, unknown>) => Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value === Prisma.DbNull ? null : value]));

function world(options: { credits?: number } = {}) {
  let clock = new Date("2026-12-22T12:00:00.000Z").getTime(), ids = 0, tokens = 0;
  const rows = new Map<string, Row>();
  const events: string[] = [];
  const table = {
    findUnique: async ({ where }: { where: { subjectHash: string } }) => [...rows.values()].find((row) => row.subjectHash === where.subjectHash) ?? null,
    create: async ({ data }: { data: Record<string, unknown> }) => {
      const id = `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`;
      rows.set(id, { id, ...clean(data) } as Row);
      return { id };
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      let count = 0;
      for (const row of rows.values()) if (matches(row, where)) { Object.assign(row, clean(data)); count++; }
      return { count };
    },
    findMany: async ({ where }: { where: Record<string, unknown> }) => [...rows.values()].filter((row) => matches(row, where)),
  };
  const tx = {
    speechCleanupAnalysis: table,
    project: { findUniqueOrThrow: async () => ({ workspaceId: WORKSPACE }) },
    $queryRaw: async (parts: TemplateStringsArray) => {
      const sql = parts.join("?");
      if (sql.includes("ExecutionEpoch")) { events.push("admission"); return [{ epoch: 1, admissionOpen: true }]; }
      if (sql.includes("pg_advisory_xact_lock(")) { events.push("usage lock"); return [{ locked: true }]; }
      if (sql.includes("clock_timestamp")) return [{ now: new Date(clock) }];
      throw new Error(`unexpected query: ${sql}`);
    },
  } as unknown as Prisma.TransactionClient;
  const db = { ...tx, $transaction: async (fn: (client: Prisma.TransactionClient) => Promise<unknown>) => { events.push("begin"); return fn(tx); } } as unknown as PrismaClient;
  // Live holds and settled debits count against the budget, as `periodUsage` sums them.
  const used = () => [...rows.values()].filter((row) => row.state === "settled" || (row.state === "reserved" && row.expiresAt.getTime() > clock))
    .reduce((sum, row) => sum + row.debitSeconds, 0);
  const usage = { admitFeatureDebit: async (_tx: unknown, input: { debitSeconds: number }) => {
    if (input.debitSeconds > (options.credits ?? 60) * 60 - used())
      throw new ExpectedDomainFailureError({ code: "credits_exhausted", kind: "payment_required", message: "No credits" });
    return { periodStart: new Date("2026-12-01T00:00:00.000Z"), remainingSeconds: 0 };
  } };
  return {
    rows, events, tx, db, usage,
    now: () => clock,
    advance: (ms: number) => { clock += ms; },
    newToken: () => `20000000-0000-4000-8000-${String(++tokens).padStart(12, "0")}`,
    charged: () => [...rows.values()].filter((row) => row.state === "settled").reduce((sum, row) => sum + row.debitSeconds, 0) / 60,
    used,
  };
}

/** One speaker from 0 s: "So um we go" every 70 s, so each 60 s window holds one sentence and its "um". */
const utterances: TranscriptUtterance[] = Array.from({ length: 10 }, (_, i) => {
  const at = i * 70, word = (text: string, start: number, end: number) => ({ word: text, startSec: at + start, endSec: at + end, confidence: null });
  return { index: i, speaker: 0, speakerLabel: "S1", startSec: at, endSec: at + 3, text: "So um we go", confidence: null,
    words: [word("So", 0, 0.4), word("um", 0.6, 0.9), word("we", 1.1, 1.4), word("go", 1.5, 3)] };
});
const windowAt = (i: number) => ({ startSec: i * 70, endSec: i * 70 + 60 });
const clips = (count: number) => Array.from({ length: count }, (_, index) => ({ index, window: windowAt(index) }));
const removesUm = async (): Promise<TaggingRequestResult> => ({ kind: "ok", report: { removals: [{ kind: "hesitation", from: 1, to: 1, text: "um" }] }, tokens: 10 });

function cleanupPorts(w: ReturnType<typeof world>, model: ((input: { deadline: number }) => Promise<TaggingRequestResult>) | null = removesUm) {
  const calls: number[] = [], logs: Record<string, unknown>[] = [];
  const ports: GenerationCleanupPorts = {
    reserve: (input) => reserveGenerationSpeechCleanup(w.db, { usage: w.usage, newToken: w.newToken }, input),
    requestModel: model && (async (input) => { calls.push(w.now()); return model(input); }),
    release: (holds, reason) => releaseSpeechCleanupHolds(w.db, { holds, reason, now: new Date(w.now()) }),
    modelVersion: "gpt-6.1-terra:low",
    releaseDatabase: async () => { w.events.push("release database"); },
    now: w.now,
    log: (record) => logs.push(record),
  };
  const command = () => createGenerationSpeechCleanup(ports, { endsAt: w.now() + PARENT_COMMAND_MS });
  const analyze = (run: ReturnType<typeof command>, count: number) =>
    run.analyze({ workflowRunId: "r", projectId: PROJECT, transcript: TRANSCRIPT, languageCode: "en", utterances, clips: clips(count) });
  return { ports, calls, logs, command, analyze };
}

/** Settles the staged results as finalization does, over rows named after their clip. */
async function finalize(w: ReturnType<typeof world>, outcomes: Map<number, GenerationCleanupOutcome>) {
  const settlements: GenerationCleanupSettlement<string>[] = [...outcomes].flatMap(([clipIndex, outcome]) =>
    outcome.kind === "ai" && outcome.settlement ? [{ clipIndex, ...outcome.settlement, ruleClip: `rule-${clipIndex}` }] : []);
  return settleGenerationSpeechCleanup(w.tx, settlements, [...outcomes.keys()].map((index) => `ai-${index}`), new Date(w.now()));
}

describe("AI speech cleanup at generation", () => {
  test("delivered clips are reserved under the usage lock, asked outside any transaction, and charged only when they settle", async () => {
    const w = world(), c = cleanupPorts(w);
    const outcomes = await c.analyze(c.command(), 2);
    expect(w.events).toEqual(["begin", "admission", "usage lock", "release database"]);
    expect(c.calls).toHaveLength(2);
    expect([...outcomes.values()].map((outcome) => outcome.kind === "ai" && outcome.items.map((item) => item.text))).toEqual([["um"], ["um"]]);
    expect([...w.rows.values()].map((row) => row.state)).toEqual(["reserved", "reserved"]);
    expect(w.charged()).toBe(0);
    const settled = await finalize(w, outcomes);
    expect(settled).toMatchObject({ kind: "settled", rows: ["ai-0", "ai-1"], settled: 2, late: 0, credits: 2 });
    expect(w.charged()).toBe(2);
    expect(c.logs.at(-1)).toMatchObject({ message: "generation_speech_cleanup", clips: 2, subjects: 2, asked: 2, ai: 2, creditsPending: 2, tokens: 20 });
  });

  test("a clip the Workspace cannot pay for gets Rule-based cleanup, and generation goes on", async () => {
    const w = world({ credits: 1 }), c = cleanupPorts(w);
    const outcomes = await c.analyze(c.command(), 2);
    expect(outcomes.get(0)!.kind).toBe("ai");
    expect(outcomes.get(1)).toEqual({ kind: "rule", reason: "credits_exhausted" });
    expect(c.calls).toHaveLength(1);
    expect((await finalize(w, outcomes)).credits).toBe(1);
  });

  test("a failed or timed-out call releases its hold and charges nothing", async () => {
    const w = world();
    let call = 0;
    const c = cleanupPorts(w, async ({ deadline }) => {
      if (call++ === 0) return { kind: "failed", tokens: 0 };
      await Bun.sleep(0);
      w.advance(deadline - w.now());
      return { kind: "failed", tokens: 0 };
    });
    const outcomes = await c.analyze(c.command(), 2);
    expect([...outcomes.values()]).toEqual([{ kind: "rule", reason: "provider_failed" }, { kind: "rule", reason: "timeout" }]);
    expect([...w.rows.values()].map((row) => [row.state, row.reason])).toEqual([["released", "fallback"], ["released", "fallback"]]);
    expect((await finalize(w, outcomes)).settled).toBe(0);
    expect(w.charged()).toBe(0);
  });

  test("review R3: a command whose calls all failed after a newer command took over its holds defers, never finalizing Rule-based clips", async () => {
    const w = world();
    let newer: Awaited<ReturnType<typeof reserveGenerationSpeechCleanup>> | null = null;
    const c = cleanupPorts(w, async () => {
      // A duplicate parent command takes over both holds while this command's calls are out, then both calls fail.
      newer ??= await reserveGenerationSpeechCleanup(w.db, { usage: w.usage, newToken: w.newToken },
        { projectId: PROJECT, transcript: TRANSCRIPT, windows: [windowAt(0), windowAt(1)], holdMs: PARENT_COMMAND_MS + 10_000 });
      return { kind: "failed", tokens: 0 };
    });
    const outcomes = await c.analyze(c.command(), 2);
    const expiries = newer!.map(({ admission }) => admission.kind === "reserved" ? admission.hold.expiresAt.getTime() : 0);
    for (const outcome of outcomes.values()) {
      if (outcome.kind !== "defer") throw new Error(`expected defer, got ${outcome.kind}`);
      // It waits at least until the newer command's holds end, so it ends: by then they settled, were released or expired.
      expect(outcome.until.getTime()).toBeGreaterThanOrEqual(Math.max(...expiries));
    }
    // The newer command's holds are untouched.
    expect([...w.rows.values()].map((row) => row.state)).toEqual(["reserved", "reserved"]);
    expect(w.charged()).toBe(0);
  });

  test("each call ends by the batch deadline, and a clip left with no time is never asked", async () => {
    const w = world(), deadlines: number[] = [];
    // Each reply arrives right at its own deadline, still in time.
    const c = cleanupPorts(w, async ({ deadline }) => { deadlines.push(deadline); await Bun.sleep(0); w.advance(Math.max(0, deadline - w.now())); return removesUm(); });
    // 18 s left for the batch, less than one call's 20 s budget.
    const batchDeadline = w.now() + 18_000;
    const run = createGenerationSpeechCleanup(c.ports, { endsAt: batchDeadline + GENERATION_CLEANUP_COMMIT_RESERVE_MS });
    const outcomes = await c.analyze(run, 9);
    // Eight workers start at once, each cut to the batch deadline; the ninth clip finds no time left.
    expect(deadlines).toEqual(Array.from({ length: 8 }, () => batchDeadline));
    expect([...outcomes.values()].slice(0, 8).every((outcome) => outcome.kind === "ai")).toBe(true);
    expect(c.calls).toHaveLength(8);
    expect(outcomes.get(8)).toEqual({ kind: "rule", reason: "no_time" });
    expect(w.rows.size).toBe(9);
    expect([...w.rows.values()].filter((row) => row.state === "released")).toHaveLength(1);
    // A command with too little left reserves nothing.
    const late = cleanupPorts(world());
    const lateRun = createGenerationSpeechCleanup(late.ports, { endsAt: Date.parse("2026-12-22T12:00:00.000Z") + GENERATION_CLEANUP_COMMIT_RESERVE_MS + 1_000 });
    expect([...(await late.analyze(lateRun, 1)).values()]).toEqual([{ kind: "rule", reason: "no_time" }]);
    expect(late.calls).toHaveLength(0);
  });

  test("a live hold the Studio owns defers the clips until it ends, without asking or holding anything", async () => {
    const w = world(), c = cleanupPorts(w);
    const studio = await reserveSpeechCleanupAnalysis(w.tx, { usage: w.usage, now: new Date(w.now()), newToken: w.newToken }, {
      workspaceId: WORKSPACE, projectId: PROJECT, clipId: "40000000-0000-4000-8000-000000000009", actorUserId: "50000000-0000-4000-8000-000000000001",
      subject: await speechCleanupSubject({ workspaceId: WORKSPACE, transcriptId: TRANSCRIPT.id, transcriptContentHash: TRANSCRIPT.contentHash, window: windowAt(1) }),
      admission: { epoch: 1, admissionOpen: true } });
    if (studio.kind !== "reserved") throw new Error("expected a Studio hold");
    const outcomes = await c.analyze(c.command(), 2);
    expect([...outcomes.values()]).toEqual([{ kind: "defer", until: studio.hold.expiresAt }, { kind: "defer", until: studio.hold.expiresAt }]);
    expect(c.calls).toHaveLength(0);
    // The other clip's fresh hold is freed at once; the Studio's is untouched.
    expect([...w.rows.values()].map((row) => [row.state, row.attemptToken === studio.hold.attemptToken])).toEqual([["reserved", true], ["released", false]]);
  });

  test("a retry of the run takes over its own live holds at once, and the earlier attempt can no longer settle them", async () => {
    const w = world(), c = cleanupPorts(w);
    // The first command asked, then died before finalization (a deploy at 10 s); its holds still count.
    const crashed = await c.analyze(c.command(), 2);
    w.advance(16_000);
    const retried = await c.analyze(c.command(), 2);
    expect(c.calls).toHaveLength(4);
    expect([...retried.values()].map((outcome) => outcome.kind)).toEqual(["ai", "ai"]);
    expect(w.rows.size).toBe(2);
    // A takeover moves the hold, so the credits count once.
    expect(w.used()).toBe(120);
    // The earlier attempt, had it lived, finds its holds taken and defers to the newer one: it writes nothing.
    const earlier = await finalize(w, crashed);
    expect(earlier.kind).toBe("taken_over");
    expect([...w.rows.values()].map((row) => row.state)).toEqual(["reserved", "reserved"]);
    expect(await finalize(w, retried)).toMatchObject({ kind: "settled", settled: 2, late: 0, credits: 2 });
    expect(w.charged()).toBe(2);
  });

  test("a successful reply after the call deadline is a timeout: released, the clip gets Rule-based cleanup", async () => {
    const w = world();
    const c = cleanupPorts(w, async ({ deadline }) => { await Bun.sleep(0); w.advance(deadline - w.now() + 1); return removesUm(); });
    expect([...(await c.analyze(c.command(), 1)).values()]).toEqual([{ kind: "rule", reason: "timeout" }]);
    expect([...w.rows.values()].map((row) => [row.state, row.reason])).toEqual([["released", "fallback"]]);
    expect(w.charged()).toBe(0);
  });

  test("a result with nothing to remove is charged when its clip gets its AI row, and kept for free replay", async () => {
    const w = world(), c = cleanupPorts(w, async () => ({ kind: "ok", report: { removals: [] }, tokens: 10 }));
    const outcomes = await c.analyze(c.command(), 1);
    expect(c.logs.at(-1)).toMatchObject({ message: "generation_speech_cleanup", creditsPending: 1 });
    expect(await finalize(w, outcomes)).toMatchObject({ kind: "settled", rows: ["ai-0"], settled: 1, credits: 1 });
    expect([...w.rows.values()].map((row) => [row.state, row.debitSeconds])).toEqual([["settled", 60]]);
    expect(w.charged()).toBe(1);
    const replayed = await c.analyze(c.command(), 1);
    expect([...replayed.values()]).toEqual([{ kind: "ai", items: [], settlement: null }]);
    expect(c.calls).toHaveLength(1);
  });

  test("a later pass of the same command reuses its staged results without reserving or asking again", async () => {
    const w = world(), c = cleanupPorts(w), run = c.command();
    const first = await c.analyze(run, 2);
    const begins = w.events.filter((event) => event === "begin").length;
    const second = await c.analyze(run, 2);
    expect(second).toEqual(first);
    expect(w.events.filter((event) => event === "begin").length).toBe(begins);
    expect(c.calls).toHaveLength(2);
  });

  test("a retry after the clips settled replays the analysis free: no model call, no second charge", async () => {
    const w = world(), c = cleanupPorts(w);
    await finalize(w, await c.analyze(c.command(), 2));
    expect(w.charged()).toBe(2);
    const retried = await c.analyze(c.command(), 2);
    expect(c.calls).toHaveLength(2);
    expect([...retried.values()].map((outcome) => outcome.kind === "ai" && outcome.settlement)).toEqual([null, null]);
    expect((await finalize(w, retried)).settled).toBe(0);
    expect(w.charged()).toBe(2);
  });

  test("a retry after a crash asks again once the old holds expired, and charges once", async () => {
    const w = world(), c = cleanupPorts(w);
    await c.analyze(c.command(), 1);
    // The command died before finalization; its hold outlives the command by a margin, then stops counting.
    w.advance(PARENT_COMMAND_MS + 15_000);
    const retried = await c.analyze(c.command(), 1);
    expect(c.calls).toHaveLength(2);
    expect(w.rows.size).toBe(1);
    expect(await finalize(w, retried)).toMatchObject({ settled: 1, credits: 1 });
    expect(w.charged()).toBe(1);
  });

  test("a hold that can no longer settle gives its clip the Rule-based row and is released", async () => {
    const w = world(), c = cleanupPorts(w);
    const outcomes = await c.analyze(c.command(), 2);
    w.advance(PARENT_COMMAND_MS + 15_000);
    expect(await finalize(w, outcomes)).toEqual({ kind: "settled", rows: ["rule-0", "rule-1"], settled: 0, late: 2, credits: 0, linked: [] });
    expect([...w.rows.values()].map((row) => [row.state, row.reason])).toEqual([["released", "late"], ["released", "late"]]);
    expect(w.charged()).toBe(0);
  });

  test("each settled analysis points to the clip it settled with once the clips are inserted", async () => {
    const w = world(), c = cleanupPorts(w);
    const outcomes = await c.analyze(c.command(), 2);
    expect([...w.rows.values()].map((row) => [row.projectId, row.clipId])).toEqual([[PROJECT, null], [PROJECT, null]]);
    const settled = await finalize(w, outcomes);
    if (settled.kind !== "settled") throw new Error("expected a settlement");
    expect(settled.linked.map((link) => link.clipIndex)).toEqual([0, 1]);
    const clipIds = ["40000000-0000-4000-8000-000000000001", "40000000-0000-4000-8000-000000000002"];
    await linkGenerationSpeechCleanup(w.tx, { projectId: PROJECT, linked: settled.linked, clipIds });
    expect([...w.rows.values()].map((row) => [row.state, row.projectId, row.clipId])).toEqual([["settled", PROJECT, clipIds[0]], ["settled", PROJECT, clipIds[1]]]);
    // A clip missing from the inserted rows fails the transaction rather than leave an analysis unlinked.
    await expect(linkGenerationSpeechCleanup(w.tx, { projectId: PROJECT, linked: settled.linked, clipIds: clipIds.slice(0, 1) })).rejects.toThrow("speech_cleanup_clip_missing");
  });

  test("the command's end frees every hold that did not settle and leaves settled ones alone", async () => {
    const w = world(), c = cleanupPorts(w), run = c.command();
    const outcomes = await c.analyze(run, 2);
    const [first] = [...outcomes].filter(([index]) => index === 0).map(([, outcome]) => outcome);
    if (first?.kind !== "ai" || !first.settlement) throw new Error("expected a staged result");
    await settleGenerationSpeechCleanup(w.tx, [{ clipIndex: 0, ...first.settlement, ruleClip: "rule-0" }], ["ai-0"], new Date(w.now()));
    await run.releaseStaged("command_ended");
    expect([...w.rows.values()].map((row) => row.state)).toEqual(["settled", "released"]);
    expect(w.charged()).toBe(1);
  });

  test("without a provider key, or past the input cap, a clip gets Rule-based cleanup and holds nothing", async () => {
    const w = world(), c = cleanupPorts(w, null);
    expect([...(await c.analyze(c.command(), 1)).values()]).toEqual([{ kind: "rule", reason: "openai_not_configured" }]);
    const long: TranscriptUtterance[] = [{ index: 0, speaker: 0, speakerLabel: "S1", startSec: 0, endSec: 60, text: "x", confidence: null,
      words: Array.from({ length: 6_000 }, (_, i) => ({ word: `word${i}`, startSec: i * 0.01, endSec: i * 0.01 + 0.005, confidence: null })) }];
    const d = cleanupPorts(w);
    const outcomes = await d.command().analyze({ workflowRunId: "r", projectId: PROJECT, transcript: TRANSCRIPT, languageCode: "en", utterances: long, clips: clips(1) });
    expect([...outcomes.values()]).toEqual([{ kind: "rule", reason: "too_long" }]);
    expect(w.rows.size).toBe(0);
  });
});
