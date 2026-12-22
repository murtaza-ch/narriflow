import { Prisma, type PrismaClient } from "@prisma/client";
import {
  aiCleanupResponseSchema,
  applyAiGuards,
  buildAiCleanupUserMessage,
  SPEECH_CLEANUP_AI_RESPONSE_JSON_SCHEMA,
  SPEECH_CLEANUP_AI_SYSTEM_PROMPT,
  SPEECH_CLEANUP_CONTRACT_VERSION,
  speechCleanupAnalysisResultSchema,
  speechCleanupDebitSeconds,
  speechCleanupWords,
  type AnalyzeSpeechCleanupRequest,
  type AnalyzeSpeechCleanupResponse,
  type ClipWindow,
  type SpeechCleanupAnalysisResult,
  type SpeechCleanupFallbackReason,
  type TranscriptUtterance,
} from "@narriflow/validators";
import type { ActorScope } from "./actor-scope";
import type { ExecutionAdmission } from "./execution-admission";
import { sha256Hex } from "./execution-hash";
import { ExpectedDomainFailureError, type ExpectedDomainFailureCatalog } from "./expected-domain-failure";
import type { ProcessingUsage } from "./processing-usage";
import type { TaggingRequestResult } from "./transcript-tagging-request";

// Speech Cleanup Analysis (plan C4/C5, `.scratch/cleanup-vs-opus/plan.md`):
// one row is the credit hold, the receipt and the cached result of one AI
// speech cleanup subject. Its debits share the Workspace's monthly credits
// with Processing Usage (`ProcessingUsage.periodUsage`, ADR 0012).
//
// - Subject: the transcript's content inside one clip window under one
//   contract version. Level and bad-take toggles are not part of it: one pass
//   tags every kind and the client filters, free.
// - Admission (exclusive Workspace usage lock): a settled row replays free,
//   even at zero balance; a live hold is "in progress"; anything else
//   reserves a fresh `attemptToken` and `expiresAt`.
// - Settle and release compare state and token; settle also requires the
//   hold to be unexpired, so a late attempt never settles. An expired hold
//   stops counting at once; the hourly sweep marks it released.
// - Provider I/O runs outside transactions. Every completed analysis is
//   charged, whatever settings asked for it and even when it finds nothing to
//   remove; its result is kept for free replay at any settings. A fallback
//   (provider failure, timeout, a reply past its deadline, invalid output,
//   over the removal limit) or a clip changed meanwhile releases: no charge.
//   Inputs the model is never asked about (an empty window, too long) take
//   no hold and cost nothing.

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaClient;

/** How long a hold counts before it expires: the provider budget plus room
 *  for both transactions. */
export const SPEECH_CLEANUP_HOLD_MS = 60_000;
/** One provider call's budget. */
export const SPEECH_CLEANUP_CALL_BUDGET_MS = 20_000;
/** Measured replies use a few hundred tokens with reasoning. */
export const SPEECH_CLEANUP_MAX_OUTPUT_TOKENS = 8_000;
/** A second click while the first is running retries after this long. */
const IN_PROGRESS_RETRY_AFTER_SECONDS = 3;
/** Holds older than this past their expiry are released by the hourly sweep. */
const EXPIRED_HOLD_SWEEP_LIMIT = 500;
const MAX_REASON_LENGTH = 120;
/** The credit refusal names what needs the credits. */
const CREDIT_SUBJECT = "AI cleanup of this clip";

const speechCleanupFailureCatalog = {
  speech_cleanup_in_progress: "conflict",
  speech_cleanup_not_needed: "unprocessable",
  editor_revision_conflict: "conflict",
  clip_not_found: "missing",
  transcript_not_ready: "conflict",
  openai_not_configured: "unavailable",
} as const satisfies ExpectedDomainFailureCatalog<string>;
export type SpeechCleanupFailureCode = keyof typeof speechCleanupFailureCatalog;

const speechCleanupMessages: Record<SpeechCleanupFailureCode, string> = {
  speech_cleanup_in_progress: "This clip is already being analyzed. Try again in a few seconds",
  speech_cleanup_not_needed: "Choose fillers or bad takes to analyze; pauses need no analysis",
  editor_revision_conflict: "The clip changed. Analyze it again",
  clip_not_found: "Clip not found",
  transcript_not_ready: "The transcript is not ready",
  openai_not_configured: "AI cleanup is temporarily unavailable",
};

export class SpeechCleanupError extends ExpectedDomainFailureError<SpeechCleanupFailureCode> {
  constructor(code: SpeechCleanupFailureCode, extra: { details?: Record<string, number>; retryAfterSeconds?: number } = {}) {
    super({ code, kind: speechCleanupFailureCatalog[code], message: speechCleanupMessages[code], ...extra });
    this.name = "SpeechCleanupError";
  }
}

// ---------- subject ----------

export interface SpeechCleanupSubject {
  subjectHash: string;
  startMs: number;
  endMs: number;
  windowMs: number;
  /** Whole started minutes of the window, in seconds. */
  debitSeconds: number;
}

/** The subject of one analysis and its debit. `transcriptContentHash` is the
 *  Transcript's `selectionContentHash`, so a re-transcription or a transcript
 *  correction is a new subject while caption edits and style changes are not. */
export async function speechCleanupSubject(input: {
  workspaceId: string;
  transcriptId: string;
  transcriptContentHash: string;
  window: ClipWindow;
}): Promise<SpeechCleanupSubject> {
  const startMs = Math.round(input.window.startSec * 1000);
  const endMs = Math.round(input.window.endSec * 1000);
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(endMs) || startMs < 0 || endMs <= startMs)
    throw new Error("speech_cleanup_window_invalid");
  const subjectHash = await sha256Hex(JSON.stringify([
    "speech-cleanup-subject-v1", input.workspaceId, input.transcriptId, input.transcriptContentHash, startMs, endMs, SPEECH_CLEANUP_CONTRACT_VERSION,
  ]));
  const windowMs = endMs - startMs;
  return { subjectHash, startMs, endMs, windowMs, debitSeconds: speechCleanupDebitSeconds(windowMs) };
}

// ---------- ledger ----------

/** A live hold an attempt owns. */
export interface SpeechCleanupHold {
  analysisId: string;
  attemptToken: string;
  expiresAt: Date;
  debitSeconds: number;
  periodStart: Date;
}

export type SpeechCleanupAdmission =
  /** Already settled: free, even at zero balance. */
  | { kind: "replay"; analysisId: string; result: SpeechCleanupAnalysisResult; debitSeconds: number }
  /** Another attempt holds this subject until `expiresAt`. */
  | { kind: "in_progress"; analysisId: string; expiresAt: Date }
  /** `takenOver`: the live hold of an earlier attempt of the same owner, moved to this one. */
  | { kind: "reserved"; hold: SpeechCleanupHold; takenOver?: true };

function storedResult(value: unknown): SpeechCleanupAnalysisResult {
  const parsed = speechCleanupAnalysisResultSchema.safeParse(value);
  if (!parsed.success) throw new Error("speech_cleanup_result_corrupt");
  return parsed.data;
}

/**
 * Admits one subject in the caller's transaction. The caller read execution
 * admission and then took the exclusive Workspace usage lock (lock order:
 * execution admission row, usage lock, Project lock, rows). A released or
 * expired row is re-admitted in the current month with a fresh token, so its
 * old attempt can no longer settle or release it.
 *
 * `takeOverGenerationHold`: generation's own live hold on this subject (a
 * hold of the same Project with no clip and no actor) is taken over: a fresh
 * token and expiry, the same debit and month, no second credit check. A
 * retried parent command so resumes at once, and the attempt it replaced can
 * no longer settle (`settleGenerationSpeechCleanup` makes it defer). Any other
 * live hold (the Studio's) is `in_progress`.
 */
export async function reserveSpeechCleanupAnalysis(
  tx: Tx,
  deps: { usage: Pick<ProcessingUsage, "admitFeatureDebit">; now: Date; newToken: () => string },
  input: {
    workspaceId: string;
    projectId: string | null;
    clipId: string | null;
    actorUserId: string | null;
    subject: SpeechCleanupSubject;
    admission: ExecutionAdmission;
    holdMs?: number;
    takeOverGenerationHold?: boolean;
  },
): Promise<SpeechCleanupAdmission> {
  const row = await tx.speechCleanupAnalysis.findUnique({ where: { subjectHash: input.subject.subjectHash } });
  if (row && row.workspaceId !== input.workspaceId) throw new Error("speech_cleanup_workspace_mismatch");
  if (row?.state === "settled")
    return { kind: "replay", analysisId: row.id, result: storedResult(row.resultJson), debitSeconds: row.debitSeconds };
  const holdUntil = () => new Date(deps.now.getTime() + (input.holdMs ?? SPEECH_CLEANUP_HOLD_MS));
  if (row?.state === "reserved" && row.expiresAt > deps.now) {
    const ownGeneration = input.takeOverGenerationHold && input.clipId === null && input.actorUserId === null &&
      row.projectId === input.projectId && row.clipId === null && row.actorUserId === null;
    if (!ownGeneration) return { kind: "in_progress", analysisId: row.id, expiresAt: row.expiresAt };
    const attemptToken = deps.newToken(), expiresAt = holdUntil();
    // The usage lock is held, so the token read above is still the row's.
    const moved = await tx.speechCleanupAnalysis.updateMany({ where: { id: row.id, state: "reserved", attemptToken: row.attemptToken }, data: { attemptToken, expiresAt } });
    if (moved.count !== 1) throw new Error("speech_cleanup_takeover_lost");
    return { kind: "reserved", takenOver: true, hold: { analysisId: row.id, attemptToken, expiresAt, debitSeconds: row.debitSeconds, periodStart: row.periodStart } };
  }
  const { periodStart } = await deps.usage.admitFeatureDebit(tx, {
    workspaceId: input.workspaceId,
    debitSeconds: input.subject.debitSeconds,
    subject: CREDIT_SUBJECT,
    admission: input.admission,
  });
  const attemptToken = deps.newToken();
  const expiresAt = holdUntil();
  const data = {
    projectId: input.projectId,
    clipId: input.clipId,
    actorUserId: input.actorUserId,
    periodStart,
    debitSeconds: input.subject.debitSeconds,
    state: "reserved" as const,
    attemptToken,
    expiresAt,
    resultJson: Prisma.DbNull,
    reason: null,
    modelVersion: null,
    contractVersion: SPEECH_CLEANUP_CONTRACT_VERSION,
    settledAt: null,
    releasedAt: null,
  };
  let analysisId: string;
  if (row) {
    // Only this lock holder settles, so the row cannot have settled since it was read.
    const replaced = await tx.speechCleanupAnalysis.updateMany({ where: { id: row.id, state: { in: ["reserved", "released"] } }, data });
    if (replaced.count !== 1) throw new Error("speech_cleanup_readmission_lost");
    analysisId = row.id;
  } else {
    analysisId = (await tx.speechCleanupAnalysis.create({
      data: { ...data, workspaceId: input.workspaceId, subjectHash: input.subject.subjectHash },
      select: { id: true },
    })).id;
  }
  return { kind: "reserved", hold: { analysisId, attemptToken, expiresAt, debitSeconds: input.subject.debitSeconds, periodStart } };
}

/**
 * Settles a still-owned, unexpired hold with its result, in the caller's
 * transaction, which holds the exclusive Workspace usage lock (the Studio
 * takes it; generation settles inside its finalization transaction).
 * Any result keeps its debit, whatever settings asked for it and even with
 * nothing to remove: levels and toggles then replay free.
 * Returns false when the hold expired or was replaced: nothing changed and
 * nothing is charged.
 */
export async function settleSpeechCleanupAnalysis(
  tx: Tx,
  input: { hold: Pick<SpeechCleanupHold, "analysisId" | "attemptToken">; result: SpeechCleanupAnalysisResult; modelVersion: string; now: Date },
): Promise<boolean> {
  const result = speechCleanupAnalysisResultSchema.parse(input.result);
  const settled = await tx.speechCleanupAnalysis.updateMany({
    where: { id: input.hold.analysisId, state: "reserved", attemptToken: input.hold.attemptToken, expiresAt: { gt: input.now } },
    data: {
      state: "settled",
      resultJson: result,
      modelVersion: input.modelVersion,
      settledAt: input.now,
    },
  });
  return settled.count === 1;
}

/** Releases a hold this attempt still owns. Lock-free: release only frees
 *  credits. Idempotent; never touches a settled or replaced row. */
export async function releaseSpeechCleanupAnalysis(
  db: Db,
  input: { hold: Pick<SpeechCleanupHold, "analysisId" | "attemptToken">; reason: string; now: Date },
): Promise<boolean> {
  const released = await db.speechCleanupAnalysis.updateMany({
    where: { id: input.hold.analysisId, state: "reserved", attemptToken: input.hold.attemptToken },
    data: { state: "released", reason: input.reason.trim().slice(0, MAX_REASON_LENGTH) || "unspecified", releasedAt: input.now },
  });
  return released.count === 1;
}

/** Releases every hold of `holds` this attempt still owns, in one statement. Lock-free and idempotent like
 *  `releaseSpeechCleanupAnalysis`: a settled or replaced row is left alone. */
export async function releaseSpeechCleanupHolds(
  db: Db,
  input: { holds: readonly Pick<SpeechCleanupHold, "analysisId" | "attemptToken">[]; reason: string; now: Date },
): Promise<number> {
  if (input.holds.length === 0) return 0;
  const released = await db.speechCleanupAnalysis.updateMany({
    where: { state: "reserved", OR: input.holds.map((hold) => ({ id: hold.analysisId, attemptToken: hold.attemptToken })) },
    data: { state: "released", reason: input.reason.trim().slice(0, MAX_REASON_LENGTH) || "unspecified", releasedAt: input.now },
  });
  return released.count;
}

/** Marks holds that expired before `before` released (they already stopped
 *  counting at expiry). Bounded; a re-admitted row has a later expiry, so the
 *  predicate fences it. */
export async function releaseExpiredSpeechCleanupHolds(tx: Tx, input: { before: Date; now: Date; limit?: number }): Promise<number> {
  const expired = await tx.speechCleanupAnalysis.findMany({
    where: { state: "reserved", expiresAt: { lt: input.before } },
    select: { id: true },
    orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
    take: input.limit ?? EXPIRED_HOLD_SWEEP_LIMIT,
  });
  if (expired.length === 0) return 0;
  const released = await tx.speechCleanupAnalysis.updateMany({
    where: { id: { in: expired.map((row) => row.id) }, state: "reserved", expiresAt: { lt: input.before } },
    data: { state: "released", reason: "expired", releasedAt: input.now },
  });
  return released.count;
}

// ---------- the model call ----------

/** One model request, as `requestTaggingReport` makes it. */
export type SpeechCleanupModelRequest = (input: { system: string; user: string; schema: Record<string, unknown>; deadline: number; signal?: AbortSignal }) => Promise<TaggingRequestResult>;

export type SpeechCleanupModelOutcome =
  | { kind: "result"; result: SpeechCleanupAnalysisResult; tokens: number }
  | { kind: "fallback"; reason: SpeechCleanupFallbackReason; detail?: string; tokens: number };

/** Asks the model about one clip window and guards its answer. Never throws on a provider failure: a failure, a
 *  timeout, a reply that arrives after `deadline`, an invalid answer or one over the removal limit is a fallback.
 *  `deadline` is on `now`'s clock. */
export async function askSpeechCleanupModel(
  requestModel: SpeechCleanupModelRequest,
  input: { window: ClipWindow; words: ReturnType<typeof speechCleanupWords>; message: string; deadline: number; now: () => number; signal?: AbortSignal },
): Promise<SpeechCleanupModelOutcome> {
  const reply = await requestModel({
    system: SPEECH_CLEANUP_AI_SYSTEM_PROMPT,
    user: input.message,
    schema: SPEECH_CLEANUP_AI_RESPONSE_JSON_SCHEMA as unknown as Record<string, unknown>,
    deadline: input.deadline,
    signal: input.signal,
  });
  if (reply.kind === "failed") {
    if (input.signal?.aborted) return { kind: "fallback", reason: "provider_failed", detail: "aborted", tokens: reply.tokens };
    return { kind: "fallback", reason: input.now() >= input.deadline - 1_000 ? "timeout" : "provider_failed", tokens: reply.tokens };
  }
  // A delayed timer or a buffered body can hand over an answer after the budget: it is a timeout, never a charge.
  if (input.now() > input.deadline) return { kind: "fallback", reason: "timeout", tokens: reply.tokens };
  const parsed = aiCleanupResponseSchema.safeParse(reply.report);
  if (!parsed.success) return { kind: "fallback", reason: "invalid_response", tokens: reply.tokens };
  const guarded = applyAiGuards(input.window, input.words, parsed.data.removals);
  if (guarded.rejectedAll) return { kind: "fallback", reason: "over_limit", tokens: reply.tokens };
  return { kind: "result", result: { status: guarded.accepted.length > 0 ? "ok" : "nothing", items: guarded.accepted }, tokens: reply.tokens };
}

// ---------- Studio analyze ----------

/** The saved clip and its project's transcript, as the analysis reads them. */
export interface SpeechCleanupClip {
  workspaceId: string;
  projectId: string;
  clipId: string;
  editorRevision: number;
  window: ClipWindow;
  transcript: {
    id: string;
    status: string;
    contentHash: string;
    languageCode: string | null;
    utterances: readonly TranscriptUtterance[];
  } | null;
}

/** What settlement re-reads of the clip, under the usage lock: enough to recompute its subject. */
export interface SpeechCleanupClipSubject {
  window: ClipWindow;
  transcript: { id: string; status: string; contentHash: string } | null;
}

export interface SpeechCleanupAnalyzerDependencies {
  authorize(scope: ActorScope): Promise<void>;
  loadClip(scope: ActorScope, projectId: string, clipId: string): Promise<SpeechCleanupClip | null>;
  /** The clip as it is now, read in the settlement transaction after the usage lock, its row locked against a
   *  concurrent trim until commit. Null when it no longer exists. */
  lockClipSubject(tx: Tx, clip: Pick<SpeechCleanupClip, "workspaceId" | "projectId" | "clipId">): Promise<SpeechCleanupClipSubject | null>;
  /** Runs one short interactive transaction. */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Where lock-free releases run. */
  db: Db;
  readAdmission(tx: Tx): Promise<ExecutionAdmission>;
  lockUsage(tx: Tx, workspaceId: string): Promise<void>;
  usage: Pick<ProcessingUsage, "admitFeatureDebit">;
  /** The model request, or null when no provider key is configured. */
  requestModel: SpeechCleanupModelRequest | null;
  modelVersion: string;
  now(): number;
  newToken(): string;
  log?(record: Record<string, unknown>): void;
}

export function createSpeechCleanupAnalyzer(deps: SpeechCleanupAnalyzerDependencies) {
  const log = deps.log ?? ((record) => console.warn(JSON.stringify(record)));

  function ask(clip: SpeechCleanupClip, words: ReturnType<typeof speechCleanupWords>, message: { message: string }, signal?: AbortSignal): Promise<SpeechCleanupModelOutcome> {
    return askSpeechCleanupModel(deps.requestModel!, { window: clip.window, words, message: message.message, deadline: deps.now() + SPEECH_CLEANUP_CALL_BUDGET_MS, now: deps.now, signal });
  }

  /**
   * Analyzes the saved clip's window. Refuses a stale `editorRevision` with
   * `editor_revision_conflict`, a second request while one runs with
   * `speech_cleanup_in_progress`, and missing credits with
   * `credits_exhausted`. A settled subject replays free. The result and its
   * debit commit together before this returns, and only while the clip's
   * window and transcript are still the subject's: a clip trimmed,
   * re-transcribed or deleted meanwhile releases the hold and is refused with
   * `editor_revision_conflict`. A settled result is charged, whatever
   * `request.settings` apply and even when it finds nothing to remove.
   */
  async function analyze(
    scope: ActorScope,
    projectId: string,
    clipId: string,
    request: AnalyzeSpeechCleanupRequest,
    options: { signal?: AbortSignal } = {},
  ): Promise<AnalyzeSpeechCleanupResponse> {
    await deps.authorize(scope);
    if (request.settings.fillers === "off" && !request.settings.badTakes) throw new SpeechCleanupError("speech_cleanup_not_needed");
    const clip = await deps.loadClip(scope, projectId, clipId);
    if (!clip) throw new SpeechCleanupError("clip_not_found");
    if (!clip.transcript || clip.transcript.status !== "completed") throw new SpeechCleanupError("transcript_not_ready");
    if (clip.editorRevision !== request.editorRevision)
      throw new SpeechCleanupError("editor_revision_conflict", { details: { currentRevision: clip.editorRevision } });
    if (!deps.requestModel) throw new SpeechCleanupError("openai_not_configured");
    const transcript = clip.transcript;
    const subject = await speechCleanupSubject({ workspaceId: clip.workspaceId, transcriptId: transcript.id, transcriptContentHash: transcript.contentHash, window: clip.window });
    const words = speechCleanupWords(transcript.utterances, clip.window);
    const startedAt = deps.now();
    // Answers known without the model need no hold, so a workspace with no
    // credits left still gets them (and Rule-based, for a fallback).
    const message = words.length > 0 ? buildAiCleanupUserMessage(transcript.languageCode ?? null, words) : null;
    if (!message?.ok) {
      const charge = { credits: 0, cached: false };
      const response: AnalyzeSpeechCleanupResponse = message
        ? { analysisId: subject.subjectHash, status: "fallback", fallbackReason: "too_long", charge, items: [] }
        : { analysisId: subject.subjectHash, status: "nothing", charge, items: [] };
      log({ level: "info", message: "speech_cleanup_analysis", workspaceId: clip.workspaceId, projectId, clipId,
        windowMs: subject.windowMs, wordCount: words.length, outcome: "unadmitted", status: response.status });
      return response;
    }

    const admission = await deps.transaction(async (tx) => {
      const state = await deps.readAdmission(tx);
      await deps.lockUsage(tx, clip.workspaceId);
      return reserveSpeechCleanupAnalysis(tx, { usage: deps.usage, now: new Date(deps.now()), newToken: deps.newToken }, {
        workspaceId: clip.workspaceId, projectId: clip.projectId, clipId: clip.clipId, actorUserId: scope.actorUserId, subject, admission: state,
      });
    });
    const record = (fields: Record<string, unknown>) => log({
      level: "info", message: "speech_cleanup_analysis", workspaceId: clip.workspaceId, projectId, clipId,
      windowMs: subject.windowMs, wordCount: words.length, elapsedMs: deps.now() - startedAt, ...fields,
    });
    if (admission.kind === "replay") {
      record({ outcome: "replayed", analysisId: admission.analysisId, status: admission.result.status });
      return { analysisId: admission.analysisId, status: admission.result.status, charge: { credits: 0, cached: true }, items: admission.result.items };
    }
    if (admission.kind === "in_progress") {
      record({ outcome: "in_progress", analysisId: admission.analysisId });
      throw new SpeechCleanupError("speech_cleanup_in_progress", { retryAfterSeconds: IN_PROGRESS_RETRY_AFTER_SECONDS });
    }

    const { hold } = admission;
    const release = (reason: string) => releaseSpeechCleanupAnalysis(deps.db, { hold, reason, now: new Date(deps.now()) });
    let outcome: SpeechCleanupModelOutcome;
    try {
      outcome = await ask(clip, words, message, options.signal);
    } catch (error) {
      await release("error").catch(() => false);
      throw error;
    }
    const fallback = (reason: SpeechCleanupFallbackReason): AnalyzeSpeechCleanupResponse =>
      ({ analysisId: hold.analysisId, status: "fallback", fallbackReason: reason, charge: { credits: 0, cached: false }, items: [] });
    if (outcome.kind === "fallback") {
      await release(outcome.detail ?? outcome.reason);
      record({ outcome: "fallback", analysisId: hold.analysisId, reason: outcome.reason, detail: outcome.detail, tokens: outcome.tokens });
      return fallback(outcome.reason);
    }
    const { result } = outcome;
    let settled: boolean | "clip_changed";
    try {
      settled = await deps.transaction(async (tx) => {
        await deps.lockUsage(tx, clip.workspaceId);
        const now = await deps.lockClipSubject(tx, clip);
        const current = now?.transcript?.status === "completed"
          ? await speechCleanupSubject({ workspaceId: clip.workspaceId, transcriptId: now.transcript.id, transcriptContentHash: now.transcript.contentHash, window: now.window })
          : null;
        if (current?.subjectHash !== subject.subjectHash) return "clip_changed";
        return settleSpeechCleanupAnalysis(tx, { hold, result, modelVersion: deps.modelVersion, now: new Date(deps.now()) });
      });
    } catch (error) {
      await release("error").catch(() => false);
      throw error;
    }
    if (settled === "clip_changed") {
      // The answer is for a window the clip no longer has: never charged, and the Studio asks again.
      await release("clip_changed");
      record({ outcome: "clip_changed", analysisId: hold.analysisId, tokens: outcome.tokens });
      throw new SpeechCleanupError("editor_revision_conflict");
    }
    if (!settled) {
      // The hold expired (or was replaced) first: the late answer is dropped, unpaid.
      await release("late");
      record({ outcome: "late", analysisId: hold.analysisId, tokens: outcome.tokens });
      return fallback("timeout");
    }
    const credits = hold.debitSeconds / 60;
    record({ outcome: "settled", analysisId: hold.analysisId, status: result.status, itemCount: result.items.length, credits, tokens: outcome.tokens });
    return { analysisId: hold.analysisId, status: result.status, charge: { credits, cached: false }, items: result.items };
  }

  return { analyze };
}
