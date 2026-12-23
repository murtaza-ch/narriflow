import { describe, expect, test } from "bun:test";
import { Prisma } from "@prisma/client";
import type { TranscriptUtterance } from "@narriflow/validators";
import { ProcessingUsage, ProcessingUsageError } from "./processing-usage";
import {
  createSpeechCleanupAnalyzer,
  releaseExpiredSpeechCleanupHolds,
  releaseSpeechCleanupAnalysis,
  reserveSpeechCleanupAnalysis,
  settleSpeechCleanupAnalysis,
  SPEECH_CLEANUP_HOLD_MS,
  SpeechCleanupError,
  speechCleanupSubject,
  type SpeechCleanupClip,
} from "./speech-cleanup-analysis";
import type { TaggingRequestResult } from "./transcript-tagging-request";

// Deterministic fakes, no Postgres: an in-memory SpeechCleanupAnalysis table
// that interprets the exact `where` shapes the ledger uses, and the real
// ProcessingUsage over a fake `$queryRaw` whose period sum follows the SQL
// (settled rows, plus reserved rows whose `expiresAt` is after the `now`
// ProcessingUsage passes in).

const WORKSPACE = "10000000-0000-4000-8000-000000000001";
const PROJECT = "10000000-0000-4000-8000-000000000002";
const CLIP = "10000000-0000-4000-8000-000000000003";
const scope = { actorUserId: "10000000-0000-4000-8000-000000000004", workspaceId: WORKSPACE };

type Row = {
  id: string; workspaceId: string; projectId: string | null; clipId: string | null; actorUserId: string | null;
  subjectHash: string; periodStart: Date; debitSeconds: number; state: "reserved" | "settled" | "released";
  attemptToken: string; expiresAt: Date; resultJson: unknown; reason: string | null; modelVersion: string | null;
  contractVersion: number; settledAt: Date | null; releasedAt: Date | null;
};

function matches(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, condition]) => {
    const value = row[key];
    if (condition && typeof condition === "object" && !(condition instanceof Date)) {
      const c = condition as { in?: unknown[]; gt?: Date; lt?: Date; not?: unknown };
      if (c.in && !c.in.includes(value)) return false;
      if (c.gt && !((value as Date).getTime() > c.gt.getTime())) return false;
      if (c.lt && !((value as Date).getTime() < c.lt.getTime())) return false;
      return true;
    }
    return condition instanceof Date ? (value as Date).getTime() === condition.getTime() : value === condition;
  });
}

const clean = (data: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value === Prisma.DbNull ? null : value]));

function world(options: { tier?: string; importSeconds?: number; start?: string } = {}) {
  let clock = new Date(options.start ?? "2026-12-22T12:00:00.000Z").getTime();
  let ids = 0, tokens = 0;
  const rows = new Map<string, Row>();
  const state = { importSeconds: options.importSeconds ?? 0, tier: options.tier ?? "free", locks: 0 };
  const table = {
    findUnique: async ({ where }: { where: { subjectHash: string } }) =>
      [...rows.values()].find((row) => row.subjectHash === where.subjectHash) ?? null,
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
    findMany: async ({ where, take }: { where: Record<string, unknown>; take: number }) =>
      [...rows.values()].filter((row) => matches(row, where)).sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime()).slice(0, take).map((row) => ({ id: row.id })),
  };
  const tx = {
    speechCleanupAnalysis: table,
    workspace: { findUnique: async () => ({ pricingTier: state.tier, status: "active" }) },
    $executeRaw: async () => 0, // the dub sweep finds nothing
    contentCreditDebit: { updateMany: async () => ({ count: 0 }) }, // nor does the Repurpose one
    $queryRaw: async (parts: TemplateStringsArray, ...values: unknown[]) => {
      const sql = parts.join("?");
      if (sql.includes("pg_advisory")) { state.locks++; return [{ locked: true }]; }
      if (sql.includes("ExecutionEpoch")) return [{ epoch: 1, admissionOpen: true }];
      if (sql.includes("SpeechCleanupAnalysis") && sql.includes("ProcessingUsageReservation")) {
        // Values: intake (workspace, period), cleanup (now, workspace, period).
        const [, period, now, workspaceId] = values as [string, Date, Date, string, Date];
        const own = [...rows.values()].filter((row) => row.workspaceId === workspaceId && row.periodStart.getTime() === period.getTime());
        const settled = own.filter((row) => row.state === "settled").reduce((sum, row) => sum + row.debitSeconds, 0);
        const reserved = own.filter((row) => row.state === "reserved" && row.expiresAt.getTime() > now.getTime()).reduce((sum, row) => sum + row.debitSeconds, 0);
        return [{ settled: settled + state.importSeconds, reserved }];
      }
      if (sql.includes("ProcessingUsageReservation")) return []; // the intake sweep finds nothing
      throw new Error(`unexpected query: ${sql}`);
    },
  } as unknown as Prisma.TransactionClient;
  const usage = new ProcessingUsage({ prisma: tx as never, now: () => new Date(clock), log: () => {} });
  return {
    rows, state, tx, usage,
    now: () => clock,
    advance: (ms: number) => { clock += ms; },
    newToken: () => `20000000-0000-4000-8000-${String(++tokens).padStart(12, "0")}`,
    remainingCredits: async () => (await usage.summarize(WORKSPACE)).remainingCredits,
  };
}

/** One speaker saying `count` words from 10.5 s, 0.3 s each with 0.1 s gaps; word 1 is "um". */
function utterances(count = 40): TranscriptUtterance[] {
  const words = Array.from({ length: count }, (_, i) => ({
    word: i === 1 ? "um" : `word${i}`, startSec: 10.5 + i * 0.4, endSec: 10.8 + i * 0.4, confidence: null,
  }));
  return [{ index: 0, speaker: 0, speakerLabel: "S1", startSec: words[0]!.startSec, endSec: words.at(-1)!.endSec, text: "x", confidence: null, words }];
}

type ModelReply = (input: { deadline: number; signal?: AbortSignal }) => Promise<TaggingRequestResult>;
const removesUm: ModelReply = async () => ({ kind: "ok", report: { removals: [{ kind: "hesitation", from: 1, to: 1, text: "um" }] }, tokens: 10 });

function analyzer(w: ReturnType<typeof world>, options: { clip?: Partial<SpeechCleanupClip>; model?: ModelReply | null; onSettle?: () => void } = {}) {
  const clip: SpeechCleanupClip & { deleted?: boolean } = {
    workspaceId: WORKSPACE, projectId: PROJECT, clipId: CLIP, editorRevision: 7, window: { startSec: 10, endSec: 70 },
    transcript: { id: "30000000-0000-4000-8000-000000000001", status: "completed", contentHash: "a".repeat(64), languageCode: "en", utterances: utterances() },
    ...options.clip,
  };
  const model = options.model === undefined ? removesUm : options.model;
  const calls: number[] = [];
  const service = createSpeechCleanupAnalyzer({
    authorize: async () => {},
    loadClip: async () => clip,
    // The live clip at settlement: a test changes `clip` while the model runs.
    lockClipSubject: async () => { options.onSettle?.(); return clip.deleted ? null : { window: clip.window, transcript: clip.transcript && { id: clip.transcript.id, status: clip.transcript.status, contentHash: clip.transcript.contentHash } }; },
    transaction: (fn) => fn(w.tx),
    db: w.tx,
    readAdmission: async () => ({ epoch: 1, admissionOpen: true }),
    lockUsage: async () => { w.state.locks++; },
    usage: w.usage,
    requestModel: model && (async (input) => { calls.push(w.now()); return model(input); }),
    modelVersion: "gpt-6.1-terra:low",
    now: w.now,
    newToken: w.newToken,
    log: () => {},
  });
  const analyze = (body: { editorRevision?: number; fillers?: "off" | "light" | "balanced"; badTakes?: boolean } = {}) =>
    service.analyze(scope, PROJECT, CLIP, {
      editorRevision: body.editorRevision ?? 7,
      settings: { pauses: "balanced", fillers: body.fillers ?? "balanced", badTakes: body.badTakes ?? true },
    });
  return { analyze, calls, clip };
}

async function refusal(promise: Promise<unknown>) {
  try { await promise; } catch (error) { return error as Error & { code: string; kind: string; details?: Record<string, unknown>; retryAfterSeconds?: number }; }
  throw new Error("expected a refusal");
}

describe("debit", () => {
  test("a window is charged whole started minutes from integer milliseconds", async () => {
    const base = { workspaceId: WORKSPACE, transcriptId: "t", transcriptContentHash: "h" };
    const debit = async (endSec: number) => (await speechCleanupSubject({ ...base, window: { startSec: 10, endSec } })).debitSeconds;
    expect([await debit(69.999), await debit(70), await debit(70.001)]).toEqual([60, 60, 120]);
  });

  test("59.999 s, 60.000 s and 60.001 s windows cost 1, 1 and 2 credits", async () => {
    for (const [endSec, credits] of [[69.999, 1], [70, 1], [70.001, 2]] as const) {
      const w = world();
      const response = await analyzer(w, { clip: { window: { startSec: 10, endSec } } }).analyze();
      expect([response.status, response.charge]).toEqual(["ok", { credits, cached: false }]);
      expect(await w.remainingCredits()).toBe(60 - credits);
    }
  });

  test("the subject ignores levels and toggles but follows the transcript content and the window", async () => {
    const base = { workspaceId: WORKSPACE, transcriptId: "t", transcriptContentHash: "h", window: { startSec: 10, endSec: 70 } };
    const hash = async (patch: Partial<typeof base>) => (await speechCleanupSubject({ ...base, ...patch })).subjectHash;
    const first = await hash({});
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await hash({})).toBe(first);
    expect(new Set([first, await hash({ transcriptContentHash: "h2" }), await hash({ window: { startSec: 10, endSec: 70.5 } }), await hash({ workspaceId: "w2" })]).size).toBe(4);
  });
});

describe("Studio analyze", () => {
  test("a settled analysis charges once, then replays free; switching level is the same subject", async () => {
    const w = world();
    const { analyze, calls } = analyzer(w);
    const first = await analyze();
    expect(first).toMatchObject({ status: "ok", charge: { credits: 1, cached: false }, items: [{ kind: "hesitation", fromWordId: 1, toWordId: 1, text: "um" }] });
    const again = await analyze({ fillers: "light", badTakes: false });
    expect(again).toEqual({ ...first, charge: { credits: 0, cached: true } });
    expect(calls).toHaveLength(1);
    expect(await w.remainingCredits()).toBe(59);
    expect([...w.rows.values()].map((row) => [row.state, row.debitSeconds, row.modelVersion])).toEqual([["settled", 60, "gpt-6.1-terra:low"]]);
  });

  test("duplicate requests coalesce: a second click while the first runs is in progress, then replays", async () => {
    const w = world();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const { analyze, calls } = analyzer(w, { model: async (input) => { await gate; return removesUm(input); } });
    const first = analyze();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = await refusal(analyze());
    expect(second).toBeInstanceOf(SpeechCleanupError);
    expect([second.code, second.kind, second.retryAfterSeconds]).toEqual(["speech_cleanup_in_progress", "conflict", 3]);
    finish();
    expect((await first).charge).toEqual({ credits: 1, cached: false });
    expect((await analyze()).charge).toEqual({ credits: 0, cached: true });
    expect(calls).toHaveLength(1);
    expect(w.rows.size).toBe(1);
  });

  test("a settled result replays free at zero balance", async () => {
    const w = world();
    const { analyze } = analyzer(w);
    await analyze();
    w.state.importSeconds = 59 * 60; // every credit is now spent
    expect(await w.remainingCredits()).toBe(0);
    expect((await analyze()).charge).toEqual({ credits: 0, cached: true });
  });

  test("a stale editor revision is a typed conflict and touches no credits", async () => {
    const w = world();
    const { analyze, calls } = analyzer(w);
    const error = await refusal(analyze({ editorRevision: 6 }));
    expect([error.code, error.kind, error.details]).toEqual(["editor_revision_conflict", "conflict", { currentRevision: 7 }]);
    expect([calls.length, w.rows.size, w.state.locks]).toEqual([0, 0, 0]);
  });

  test("pauses alone need no analysis and are refused before any credit check", async () => {
    const w = world();
    const error = await refusal(analyzer(w).analyze({ fillers: "off", badTakes: false }));
    expect([error.code, error.kind]).toEqual(["speech_cleanup_not_needed", "unprocessable"]);
    expect(w.rows.size).toBe(0);
  });

  test("not enough credits is the credits_exhausted payment refusal, with no hold", async () => {
    const w = world({ importSeconds: 59 * 60 });
    const { analyze, calls } = analyzer(w, { clip: { window: { startSec: 10, endSec: 71 } } });
    const error = await refusal(analyze());
    expect(error).toBeInstanceOf(ProcessingUsageError);
    expect([error.code, error.kind]).toEqual(["credits_exhausted", "payment_required"]);
    expect(error.message).toStartWith("AI cleanup of this clip needs 2 credits, but the workspace has 1 of 60 Free credits left this month.");
    expect(error.details).toMatchObject({ tier: "free", limitCredits: 60, remainingCredits: 1, spentCredits: 59, requestedCredits: 2 });
    expect([calls.length, w.rows.size]).toEqual([0, 0]);
  });

  test("a valid answer with nothing to remove is charged like any analysis and replays free as nothing", async () => {
    const w = world();
    const { analyze, calls } = analyzer(w, { model: async () => ({ kind: "ok", report: { removals: [] }, tokens: 5 }) });
    expect(await analyze()).toMatchObject({ status: "nothing", charge: { credits: 1, cached: false }, items: [] });
    expect(await analyze({ fillers: "light", badTakes: false })).toMatchObject({ status: "nothing", charge: { credits: 0, cached: true } });
    expect([...w.rows.values()].map((row) => [row.state, row.debitSeconds])).toEqual([["settled", 60]]);
    expect(calls).toHaveLength(1);
    expect(await w.remainingCredits()).toBe(59);
  });

  test("every fallback releases its hold, charges nothing, and a retry re-admits the same row", async () => {
    const cases: [string, (w: ReturnType<typeof world>) => ModelReply][] = [
      ["provider_failed", () => async () => ({ kind: "failed", tokens: 0 })],
      ["timeout", (w) => async (input) => { w.advance(input.deadline - w.now()); return { kind: "failed", tokens: 0 }; }],
      ["invalid_response", () => async () => ({ kind: "ok", report: { nope: true }, tokens: 1 })],
      ["over_limit", () => async () => ({ kind: "ok", report: { removals: [{ kind: "discourse_filler", from: 2, to: 30, text: Array.from({ length: 29 }, (_, i) => `word${i + 2}`).join(" ") }] }, tokens: 1 })],
    ];
    for (const [reason, model] of cases) {
      const w = world();
      const { analyze } = analyzer(w, { model: model(w) });
      expect(await analyze()).toMatchObject({ status: "fallback", fallbackReason: reason, charge: { credits: 0, cached: false }, items: [] });
      expect([...w.rows.values()].map((row) => [row.state, row.reason])).toEqual([["released", reason]]);
      expect(await w.remainingCredits()).toBe(60);
    }
    // A released subject is admitted again with a fresh token, in the same row.
    const retry = world();
    let fail = true;
    const { analyze } = analyzer(retry, { model: async (input) => fail ? { kind: "failed", tokens: 0 } : removesUm(input) });
    await analyze();
    const token = [...retry.rows.values()][0]!.attemptToken;
    fail = false;
    expect((await analyze()).charge).toEqual({ credits: 1, cached: false });
    expect(retry.rows.size).toBe(1);
    expect([...retry.rows.values()][0]!.attemptToken).not.toBe(token);
  });

  test("input past the byte cap falls back as too long without calling the model", async () => {
    const w = world();
    const long = utterances(40);
    long[0]!.words = long[0]!.words.map((word, i) => ({ ...word, word: i === 1 ? "um" : "x".repeat(2_000) }));
    const { analyze, calls } = analyzer(w, { clip: { transcript: { id: "t", status: "completed", contentHash: "b".repeat(64), languageCode: "en", utterances: long } } });
    expect(await analyze()).toMatchObject({ status: "fallback", fallbackReason: "too_long", charge: { credits: 0 } });
    expect([calls.length, w.rows.size]).toEqual([0, 0]);
    // No hold is needed, so it is answered even with every credit spent.
    w.state.importSeconds = 60 * 60;
    expect(await analyze()).toMatchObject({ status: "fallback", fallbackReason: "too_long" });
  });

  test("a window with no words is nothing to remove, with no hold even at zero balance", async () => {
    const w = world({ importSeconds: 60 * 60 });
    const { analyze, calls } = analyzer(w, { clip: { window: { startSec: 5_000, endSec: 5_060 } } });
    expect(await analyze()).toMatchObject({ status: "nothing", charge: { credits: 0, cached: false }, items: [] });
    expect([calls.length, w.rows.size]).toEqual([0, 0]);
  });

  test("a late answer after the hold expired cannot settle, and is not charged", async () => {
    const w = world();
    // The reply is in time; the settlement transaction then waits past the hold (a long usage lock queue).
    const { analyze } = analyzer(w, { onSettle: () => w.advance(SPEECH_CLEANUP_HOLD_MS + 1) });
    expect(await analyze()).toMatchObject({ status: "fallback", fallbackReason: "timeout", charge: { credits: 0 } });
    expect([...w.rows.values()].map((row) => [row.state, row.reason])).toEqual([["released", "late"]]);
    expect(await w.remainingCredits()).toBe(60);
  });

  test("a successful reply after the call deadline is a timeout: released, not charged", async () => {
    const w = world();
    // The hold is still live: only the call budget passed.
    const { analyze } = analyzer(w, { model: async (input) => { w.advance(input.deadline - w.now() + 1); return removesUm(input); } });
    expect(await analyze()).toMatchObject({ status: "fallback", fallbackReason: "timeout", charge: { credits: 0, cached: false }, items: [] });
    expect([...w.rows.values()].map((row) => [row.state, row.reason])).toEqual([["released", "timeout"]]);
    expect(await w.remainingCredits()).toBe(60);
  });

  test("a clip trimmed, re-transcribed or deleted while the model ran is not charged for the old window", async () => {
    const changes: Array<[string, (clip: ReturnType<typeof analyzer>["clip"]) => void]> = [
      ["trimmed", (clip) => { clip.window = { startSec: 10, endSec: 50 }; }],
      ["re-transcribed", (clip) => { clip.transcript = { ...clip.transcript!, contentHash: "c".repeat(64) }; }],
      ["deleted", (clip) => { clip.deleted = true; }],
    ];
    for (const [, change] of changes) {
      const w = world();
      let live!: ReturnType<typeof analyzer>["clip"];
      const a = analyzer(w, { model: async (input) => { change(live); return removesUm(input); } });
      live = a.clip;
      const error = await refusal(a.analyze());
      expect([error.code, error.kind]).toEqual(["editor_revision_conflict", "conflict"]);
      expect([...w.rows.values()].map((row) => [row.state, row.reason])).toEqual([["released", "clip_changed"]]);
      expect(await w.remainingCredits()).toBe(60);
    }
  });

  test("a result with any item is charged whatever the requested settings; other levels then replay free", async () => {
    const w = world();
    const { analyze, calls } = analyzer(w);
    // Only a hesitation comes back; fillers off with bad takes on applies none of it, and it is still charged (review R2):
    // otherwise narrow settings would analyze free and wider ones replay free.
    const first = await analyze({ fillers: "off", badTakes: true });
    expect(first).toMatchObject({ status: "ok", charge: { credits: 1, cached: false }, items: [{ kind: "hesitation", text: "um" }] });
    expect(await w.remainingCredits()).toBe(59);
    expect(await analyze({ fillers: "light", badTakes: false })).toMatchObject({ status: "ok", charge: { credits: 0, cached: true }, items: [{ kind: "hesitation" }] });
    expect(calls).toHaveLength(1);
    expect(await w.remainingCredits()).toBe(59);
  });

  test("a missing transcript or a closed workspace answer is refused before any hold", async () => {
    const w = world();
    const notReady = await refusal(analyzer(w, { clip: { transcript: null } }).analyze());
    expect(notReady.code).toBe("transcript_not_ready");
    const unconfigured = await refusal(analyzer(w, { model: null }).analyze());
    expect(unconfigured.code).toBe("openai_not_configured");
    expect(w.rows.size).toBe(0);
  });
});

describe("ledger", () => {
  const subject = () => speechCleanupSubject({ workspaceId: WORKSPACE, transcriptId: "t", transcriptContentHash: "h", window: { startSec: 0, endSec: 90 } });
  const reserve = async (w: ReturnType<typeof world>) => reserveSpeechCleanupAnalysis(w.tx, { usage: w.usage, now: new Date(w.now()), newToken: w.newToken }, {
    workspaceId: WORKSPACE, projectId: PROJECT, clipId: CLIP, actorUserId: null, subject: await subject(), admission: { epoch: 1, admissionOpen: true },
  });
  const result = { status: "ok" as const, items: [{ id: "ai:1-1", kind: "hesitation" as const, fromWordId: 1, toWordId: 1, startSec: 1, endSec: 1.2, text: "um" }] };

  test("a crash after reserve holds credits only until expiry, and the hourly sweep releases it", async () => {
    const w = world();
    const crashed = await reserve(w);
    expect(crashed.kind).toBe("reserved");
    expect(await w.remainingCredits()).toBe(58);
    w.advance(SPEECH_CLEANUP_HOLD_MS);
    // Expired: no longer counted, though still `reserved` until the sweep.
    expect(await w.remainingCredits()).toBe(60);
    const page = await w.usage.reconcileStranded(w.tx, { cutoff: new Date(w.now() + 1), after: null, limit: 32 });
    expect(page.processed).toBe(0);
    expect([...w.rows.values()].map((row) => [row.state, row.reason])).toEqual([["released", "expired"]]);
    // The sweep only runs on a phase's first page, and never touches a live hold.
    const live = await reserve(w);
    expect(live.kind).toBe("reserved");
    expect(await releaseExpiredSpeechCleanupHolds(w.tx, { before: new Date(w.now()), now: new Date(w.now()) })).toBe(0);
  });

  test("a live hold coalesces; an expired one is re-admitted and its old attempt can neither settle nor release", async () => {
    const w = world();
    const first = await reserve(w);
    if (first.kind !== "reserved") throw new Error("expected a hold");
    expect((await reserve(w)).kind).toBe("in_progress");
    w.advance(SPEECH_CLEANUP_HOLD_MS + 1);
    const second = await reserve(w);
    if (second.kind !== "reserved") throw new Error("expected a fresh hold");
    expect(second.hold.analysisId).toBe(first.hold.analysisId);
    const now = new Date(w.now());
    expect(await settleSpeechCleanupAnalysis(w.tx, { hold: first.hold, result, modelVersion: "m", now })).toBe(false);
    expect(await releaseSpeechCleanupAnalysis(w.tx, { hold: first.hold, reason: "late", now })).toBe(false);
    expect(await settleSpeechCleanupAnalysis(w.tx, { hold: second.hold, result, modelVersion: "m", now })).toBe(true);
    expect(await releaseSpeechCleanupAnalysis(w.tx, { hold: second.hold, reason: "late", now })).toBe(false);
    expect([...w.rows.values()].map((row) => [row.state, row.debitSeconds])).toEqual([["settled", 120]]);
    expect((await reserve(w)).kind).toBe("replay");
  });

  test("a hold keeps its admission month when it settles after midnight on the first", async () => {
    const w = world({ start: "2026-12-31T23:59:30.000Z", importSeconds: 0 });
    const held = await reserve(w);
    if (held.kind !== "reserved") throw new Error("expected a hold");
    w.advance(40_000); // 2027-01-01T00:00:10Z
    expect(await settleSpeechCleanupAnalysis(w.tx, { hold: held.hold, result, modelVersion: "m", now: new Date(w.now()) })).toBe(true);
    const row = [...w.rows.values()][0]!;
    expect(row.periodStart.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    // January starts with every credit; the replay is free there too.
    expect(await w.remainingCredits()).toBe(60);
    expect((await reserve(w)).kind).toBe("replay");
  });
});
