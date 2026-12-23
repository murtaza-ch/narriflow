import type { Prisma, PrismaClient } from "@prisma/client";
import { buildAiCleanupUserMessage, speechCleanupWords, type AiCleanupItem, type ClipWindow, type SpeechCleanupAnalysisResult, type TranscriptUtterance } from "@narriflow/validators";
import { databaseNow } from "./execution-clock";
import { readExecutionAdmission } from "./execution-admission";
import { ExpectedDomainFailureError } from "./expected-domain-failure";
import { lockWorkspaceUsage, PROCESSING_USAGE_TRANSACTION, type ProcessingUsage } from "./processing-usage";
import { askSpeechCleanupModel, releaseSpeechCleanupAnalysis, reserveSpeechCleanupAnalysis, settleSpeechCleanupAnalysis, speechCleanupSubject, SPEECH_CLEANUP_CALL_BUDGET_MS,
  type SpeechCleanupAdmission, type SpeechCleanupHold, type SpeechCleanupModelOutcome, type SpeechCleanupModelRequest, type SpeechCleanupSubject } from "./speech-cleanup-analysis";

// AI speech cleanup while clip selection finalizes (plan C5, `.scratch/cleanup-vs-opus/plan.md`).
//
// It runs for the delivered clips only, after the delivered set is fixed and
// the capsule's decode permit is released: spares and a caption-only whole
// source get Rule-based cleanup and never reach the model. Per clip:
//
// 1. Reserve (one transaction: execution admission, then the exclusive
//    Workspace usage lock): a settled subject replays free; missing credits
//    give the clip Rule-based cleanup. A live generation hold on the subject
//    is an earlier parent command's: it is taken over (fresh token, same
//    debit). A live hold the Studio owns defers the whole command until it
//    ends; its result then replays free.
// 2. Ask, with no transaction open: 8 calls at a time, each within 20 s and
//    the batch deadline. A failure or an answer after its deadline releases
//    its hold.
// 3. Settle in the fenced finalization transaction that inserts the clips
//    (`settleGenerationSpeechCleanup`). A hold taken over by a newer command
//    defers this one, which writes nothing: the newer one delivers. A hold
//    that expired gives its clip the Rule-based row and is released: AI cuts
//    are never written unpaid. A result is charged when its clip gets its AI
//    row, whatever the run's settings cut and even with no AI cuts; a clip
//    that falls back to Rule-based cuts (over the limit, late, failed or out
//    of credits) is never charged: any hold it took is released, uncached.
//
// A failed call's hold that this command can no longer release was taken over
// by a newer command, which is still asking: this one defers too, rather than
// finalize Rule-based cuts under it (review R3).
//
// So a retried or duplicate parent command never finalizes Rule-based cuts
// while another attempt's AI cleanup is live, and a settled subject is never
// asked or charged twice.

/** Calls one run has in flight. */
export const GENERATION_CLEANUP_WORKERS = 8;
/** The parent command's step timeout (`WORKFLOW_COMMAND_STEP`). */
export const PARENT_COMMAND_MS = 120_000;
/** What the batch leaves of the command for the finalization transaction, its delivery and the release. */
export const GENERATION_CLEANUP_COMMIT_RESERVE_MS = 30_000;
/** A call needs at least this long before the batch deadline to start. */
const MIN_CALL_MS = 5_000;
/** Holds outlive the command by this much, for commit and clock slack. Then they stop counting. */
const HOLD_MARGIN_MS = 10_000;

/** A result waiting to settle with its clip. */
export interface SpeechCleanupSettlementInput {
  hold: Pick<SpeechCleanupHold, "analysisId" | "attemptToken" | "debitSeconds">;
  result: SpeechCleanupAnalysisResult;
  modelVersion: string;
}
/** What one clip window gets. `settlement` is null for a subject that was already settled (free reuse) or empty.
 *  `defer`: another owner's live hold; the command finalizes nothing before `until`. */
export type GenerationCleanupOutcome =
  | { kind: "ai"; items: AiCleanupItem[]; settlement: SpeechCleanupSettlementInput | null }
  | { kind: "rule"; reason: string }
  | { kind: "defer"; until: Date };

export interface GenerationCleanupReservation { subject: SpeechCleanupSubject; admission: SpeechCleanupAdmission | { kind: "unpaid"; reason: string } }

export interface GenerationCleanupPorts {
  /** Reserves each window in order, in one transaction. */
  reserve(input: { projectId: string; transcript: { id: string; contentHash: string }; windows: ClipWindow[]; holdMs: number }): Promise<GenerationCleanupReservation[]>;
  /** Null when no provider key is configured. */
  requestModel: SpeechCleanupModelRequest | null;
  /** Lock-free; leaves settled rows alone. Returns how many holds it released: fewer than given means another
   *  attempt owns the rest. */
  release(holds: readonly Pick<SpeechCleanupHold, "analysisId" | "attemptToken">[], reason: string): Promise<number>;
  modelVersion: string;
  /** Disposes the invocation's database client before the provider calls. */
  releaseDatabase?(): Promise<void>;
  now(): number;
  log?(record: Record<string, unknown>): void;
}

const windowKey = (window: ClipWindow) => `${Math.round(window.startSec * 1000)}:${Math.round(window.endSec * 1000)}`;
const p95 = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]! : null;

/**
 * One parent command's AI cleanup. Outcomes are staged by clip window, so a later pass of the same command (the selection
 * phase moved on) reuses them without reserving or asking again. `releaseStaged` runs when the command ends: it frees
 * every hold that did not settle with its clips.
 */
export function createGenerationSpeechCleanup(ports: GenerationCleanupPorts, command: { endsAt: number }) {
  const staged = new Map<string, GenerationCleanupOutcome>();
  const log = ports.log ?? ((record: Record<string, unknown>) => console.warn(JSON.stringify(record)));

  async function analyze(input: { workflowRunId: string; projectId: string; transcript: { id: string; contentHash: string }; languageCode: string | null;
    /** Every source utterance near the clips (`utterancesNear`). */
    utterances: readonly TranscriptUtterance[];
    /** The delivered clips, by their place in the delivered list. */
    clips: ReadonlyArray<{ index: number; window: ClipWindow }> }): Promise<Map<number, GenerationCleanupOutcome>> {
    const startedAt = ports.now(), deadline = command.endsAt - GENERATION_CLEANUP_COMMIT_RESERVE_MS;
    const counts: Record<string, number> = {};
    const count = (key: string) => { counts[key] = (counts[key] ?? 0) + 1; };
    const stage = (key: string, outcome: GenerationCleanupOutcome) => { staged.set(key, outcome); count(outcome.kind === "rule" ? `rule_${outcome.reason}` : "ai"); };
    const pending = new Map<string, { window: ClipWindow; words: ReturnType<typeof speechCleanupWords>; message: string }>();
    let reused = 0;
    for (const { window } of input.clips) {
      const key = windowKey(window);
      if (staged.has(key)) { reused++; continue; }
      if (pending.has(key)) continue;
      const words = speechCleanupWords(input.utterances, window);
      // No words is a known answer: nothing to remove, free.
      if (words.length === 0) { stage(key, { kind: "ai", items: [], settlement: null }); continue; }
      const message = buildAiCleanupUserMessage(input.languageCode, words);
      if (!message.ok) stage(key, { kind: "rule", reason: message.reason });
      else if (!ports.requestModel) stage(key, { kind: "rule", reason: "openai_not_configured" });
      else if (deadline - ports.now() < MIN_CALL_MS) stage(key, { kind: "rule", reason: "no_time" });
      else pending.set(key, { window, words, message: message.message });
    }

    const asks: Array<{ key: string; hold: SpeechCleanupHold; job: NonNullable<ReturnType<typeof pending.get>> }> = [];
    const deferred = new Map<string, GenerationCleanupOutcome>();
    let reserved: GenerationCleanupReservation[] = [];
    if (pending.size) {
      try {
        reserved = await ports.reserve({ projectId: input.projectId, transcript: input.transcript, windows: [...pending.values()].map(job => job.window),
          holdMs: command.endsAt + HOLD_MARGIN_MS - ports.now() });
      } catch (error) {
        log({ level: "warn", message: "generation_speech_cleanup_reserve_failed", workflowRunId: input.workflowRunId, error: error instanceof Error ? error.message : String(error) });
      }
      const keys = [...pending.keys()];
      const busy = reserved.flatMap(({ admission }) => admission.kind === "in_progress" ? [admission.expiresAt.getTime()] : []);
      if (busy.length) {
        // Another owner is analyzing one of these windows. Finalizing now would deliver Rule-based cuts where AI
        // was chosen, so nothing is asked: the fresh holds go back and the command waits for that hold to end.
        const until = new Date(Math.max(...busy));
        const fresh = reserved.flatMap(({ admission }) => admission.kind === "reserved" ? [admission.hold] : []);
        if (fresh.length) await ports.release(fresh, "deferred").catch(error =>
          log({ level: "warn", message: "generation_speech_cleanup_release_failed", workflowRunId: input.workflowRunId, holds: fresh.length, error: error instanceof Error ? error.message : String(error) }));
        for (const key of keys) deferred.set(key, { kind: "defer", until });
        count("deferred");
      } else for (const [index, key] of keys.entries()) {
        const admission = reserved[index]?.admission;
        if (!admission) stage(key, { kind: "rule", reason: "reserve_failed" });
        else if (admission.kind === "replay") stage(key, { kind: "ai", items: admission.result.items, settlement: null });
        else if (admission.kind === "unpaid") stage(key, { kind: "rule", reason: admission.reason });
        else if (admission.kind === "reserved") {
          if (admission.takenOver) count("taken_over");
          asks.push({ key, hold: admission.hold, job: pending.get(key)! });
        }
      }
    }

    const durations: number[] = [], failed: SpeechCleanupHold[] = [];
    let tokens = 0, creditsPending = 0;
    if (asks.length) {
      await ports.releaseDatabase?.();
      let next = 0;
      const worker = async () => {
        for (let item = asks[next++]; item; item = asks[next++]) {
          let outcome: SpeechCleanupModelOutcome;
          const callStartedAt = ports.now();
          if (deadline - callStartedAt < MIN_CALL_MS) outcome = { kind: "fallback", reason: "timeout", detail: "deadline", tokens: 0 };
          else {
            try {
              outcome = await askSpeechCleanupModel(ports.requestModel!, { window: item.job.window, words: item.job.words, message: item.job.message,
                deadline: Math.min(callStartedAt + SPEECH_CLEANUP_CALL_BUDGET_MS, deadline), now: ports.now });
            } catch { outcome = { kind: "fallback", reason: "provider_failed", detail: "error", tokens: 0 }; }
            durations.push(ports.now() - callStartedAt);
          }
          tokens += outcome.tokens;
          if (outcome.kind === "fallback") { failed.push(item.hold); stage(item.key, { kind: "rule", reason: outcome.detail === "deadline" ? "no_time" : outcome.reason }); continue; }
          creditsPending += item.hold.debitSeconds / 60;
          stage(item.key, { kind: "ai", items: outcome.result.items, settlement: { hold: item.hold, result: outcome.result, modelVersion: ports.modelVersion } });
        }
      };
      await Promise.all(Array.from({ length: Math.min(GENERATION_CLEANUP_WORKERS, asks.length) }, worker));
      const released = failed.length ? await ports.release(failed, "fallback").catch(error => {
        log({ level: "warn", message: "generation_speech_cleanup_release_failed", workflowRunId: input.workflowRunId, holds: failed.length, error: error instanceof Error ? error.message : String(error) });
        return failed.length;
      }) : 0;
      if (released < failed.length) {
        // A newer command took over a failed call's hold and is asking: finalizing now would deliver Rule-based cuts
        // under it. Its holds end by its own timeout plus the margin, so this command waits that long and then finds
        // them settled (free replay), released or expired.
        const until = new Date(ports.now() + PARENT_COMMAND_MS + HOLD_MARGIN_MS);
        for (const key of pending.keys()) deferred.set(key, { kind: "defer", until });
        count("taken_over_failed");
      }
    }

    log({ level: "info", message: "generation_speech_cleanup", workflowRunId: input.workflowRunId, clips: input.clips.length, reused, subjects: pending.size, asked: asks.length,
      ...counts, creditsPending, tokens, p95Ms: p95(durations), elapsedMs: ports.now() - startedAt, budgetMs: Math.max(0, deadline - startedAt) });
    const out = new Map<number, GenerationCleanupOutcome>();
    for (const clip of input.clips) out.set(clip.index, deferred.get(windowKey(clip.window)) ?? staged.get(windowKey(clip.window))!);
    return out;
  }

  /** Releases every staged hold. A hold that settled with its clips is left alone, so this is safe after any outcome. */
  async function releaseStaged(reason: string) {
    const holds = [...staged.values()].flatMap(outcome => outcome.kind === "ai" && outcome.settlement ? [outcome.settlement.hold] : []);
    if (holds.length) await ports.release(holds, reason);
  }

  /** Releases holds whose result the clips will not use (lock-free, idempotent). A failure only logs: the hold stops counting at expiry. */
  async function release(holds: readonly Pick<SpeechCleanupHold, "analysisId" | "attemptToken">[], reason: string) {
    if (holds.length) await ports.release(holds, reason).catch(error =>
      log({ level: "warn", message: "generation_speech_cleanup_release_failed", holds: holds.length, reason, error: error instanceof Error ? error.message : String(error) }));
  }

  return { analyze, release, releaseStaged };
}

/** One delivered clip's settlement, with the Rule-based row it falls back to. */
export interface GenerationCleanupSettlement<Row> extends SpeechCleanupSettlementInput {
  /** The clip's place in the delivered rows. */
  clipIndex: number;
  ruleClip: Row;
}

/** A settled analysis and the place of its clip in the delivered rows. */
export interface SettledGenerationCleanup {
  clipIndex: number;
  hold: Pick<SpeechCleanupHold, "analysisId" | "attemptToken">;
}

/**
 * Settles each staged result inside the finalization transaction that inserts the clips, which already holds the
 * exclusive Workspace usage lock (`lockClipSelectionParent`). First, before any write: a hold a newer parent command took
 * over (still reserved and live, with another token) returns `taken_over`, and the caller writes nothing and waits until
 * that hold ends; the newer command delivers. Otherwise a hold that expired or was released settles nothing: its clip
 * takes its Rule-based row and the hold is released. Returns the rows to insert, and the settled analyses for
 * `linkGenerationSpeechCleanup` once the clips exist.
 */
export async function settleGenerationSpeechCleanup<Row>(tx: Prisma.TransactionClient, settlements: readonly GenerationCleanupSettlement<Row>[], clips: readonly Row[], now: Date) {
  const current = settlements.length ? await tx.speechCleanupAnalysis.findMany({
    where: { id: { in: settlements.map(settlement => settlement.hold.analysisId) } },
    select: { id: true, state: true, attemptToken: true, expiresAt: true },
  }) : [];
  const ours = new Map(settlements.map(settlement => [settlement.hold.analysisId, settlement.hold.attemptToken]));
  const taken = current.filter(row => row.state === "reserved" && row.expiresAt > now && row.attemptToken !== ours.get(row.id));
  if (taken.length) return { kind: "taken_over" as const, until: new Date(Math.max(...taken.map(row => row.expiresAt.getTime()))) };
  const rows = [...clips];
  const linked: SettledGenerationCleanup[] = [];
  let late = 0, credits = 0;
  for (const settlement of settlements) {
    if (await settleSpeechCleanupAnalysis(tx, { hold: settlement.hold, result: settlement.result, modelVersion: settlement.modelVersion, now })) {
      linked.push({ clipIndex: settlement.clipIndex, hold: settlement.hold });
      credits += settlement.hold.debitSeconds / 60;
      continue;
    }
    late++;
    rows[settlement.clipIndex] = settlement.ruleClip;
    await releaseSpeechCleanupAnalysis(tx, { hold: settlement.hold, reason: "late", now });
  }
  return { kind: "settled" as const, rows, settled: linked.length, late, credits, linked };
}

/** Points each analysis settled at generation to the clip it was settled with, in the same transaction, after the clips
 *  are inserted. `clipIds` holds the inserted clips' ids by their place in the delivered rows. */
export async function linkGenerationSpeechCleanup(tx: Prisma.TransactionClient, input: { projectId: string; linked: readonly SettledGenerationCleanup[]; clipIds: readonly string[] }) {
  for (const { clipIndex, hold } of input.linked) {
    const clipId = input.clipIds[clipIndex];
    if (!clipId) throw new Error("speech_cleanup_clip_missing");
    const updated = await tx.speechCleanupAnalysis.updateMany({
      where: { id: hold.analysisId, attemptToken: hold.attemptToken, state: "settled" },
      data: { projectId: input.projectId, clipId },
    });
    if (updated.count !== 1) throw new Error("speech_cleanup_link_lost");
  }
}

/**
 * The reserve port over the database: one short transaction that reads execution admission, then takes the exclusive
 * Workspace usage lock (the order `lockClipSelectionParent` uses), then reserves each window in order, taking over the
 * Project's own live generation holds. Missing credits, an inactive Workspace or closed admission leave that window
 * unpaid, never fail the run.
 */
export async function reserveGenerationSpeechCleanup(db: PrismaClient, deps: { usage: Pick<ProcessingUsage, "admitFeatureDebit">; newToken(): string },
  input: Parameters<GenerationCleanupPorts["reserve"]>[0]): Promise<GenerationCleanupReservation[]> {
  return db.$transaction(async tx => {
    const admission = await readExecutionAdmission(tx);
    const { workspaceId } = await tx.project.findUniqueOrThrow({ where: { id: input.projectId }, select: { workspaceId: true } });
    await lockWorkspaceUsage(tx, workspaceId, "exclusive");
    const now = await databaseNow(tx);
    const reservations: GenerationCleanupReservation[] = [];
    for (const window of input.windows) {
      const subject = await speechCleanupSubject({ workspaceId, transcriptId: input.transcript.id, transcriptContentHash: input.transcript.contentHash, window });
      try {
        reservations.push({ subject, admission: await reserveSpeechCleanupAnalysis(tx, { usage: deps.usage, now, newToken: deps.newToken },
          { workspaceId, projectId: input.projectId, clipId: null, actorUserId: null, subject, admission, holdMs: input.holdMs, takeOverGenerationHold: true }) });
      } catch (error) {
        // These refusals are checks, not failed statements, so the transaction goes on.
        if (!(error instanceof ExpectedDomainFailureError)) throw error;
        reservations.push({ subject, admission: { kind: "unpaid", reason: error.code } });
      }
    }
    return reservations;
  }, PROCESSING_USAGE_TRANSACTION);
}
