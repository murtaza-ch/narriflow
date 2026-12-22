import type { AdminActionStatus, AdminTargetType } from "@narriflow/validators/admin/audit";
import type { StaffRole } from "@narriflow/validators/admin/permissions";
import { API_PLATFORM_ERROR_CODES } from "@narriflow/validators/api/errors";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureKind,
  isExpectedDomainFailure,
} from "../expected-domain-failure";
import { operationFingerprint } from "../operation-receipt";

/** A `started` row older than this was abandoned by its request and may be run again. */
export const ADMIN_ACTION_ABANDONED_AFTER_MS = 60_000;

export interface AdminActionRequest {
  staff: { userId: string; email: string; role: StaffRole };
  /** Stable audit name, for example `workspace.suspend`. */
  action: string;
  /** For a creation, `id` names what is known before it exists (`new`, or the parent). */
  target: { type: AdminTargetType; id: string; workspaceId?: string | null };
  /** The validated input. It is hashed, never stored. */
  input: unknown;
  reason?: string | null;
  idempotencyKey: string;
  requestId: string;
  /** Told which audit row answers this call; `replayed` when it was already finished. */
  onRecorded?(recorded: { auditEventId: string; replayed: boolean }): void;
}

export interface AdminActionOutcome<Result extends object, Once extends object = Record<never, never>> {
  /**
   * Stored on the audit row and answered again to a replay, so it must be JSON
   * and hold no secret, token or customer content.
   */
  result: Result;
  /** Before and after values worth reading in the audit log. Same rules as `result`. */
  changes?: Record<string, unknown>;
  /** The ID of what a creation made; replaces `target.id` on the row. */
  targetId?: string;
  /** Added to this call's answer only and never stored. */
  once?: Once;
}

export interface AdminAuditRecord {
  id: string;
  inputHash: string;
  status: AdminActionStatus;
  startedAt: Date;
  result: unknown;
  errorCode: string | null;
}

export interface NewAdminAuditRow {
  staffUserId: string;
  staffEmail: string;
  staffRole: StaffRole;
  action: string;
  targetType: AdminTargetType;
  targetId: string;
  workspaceId: string | null;
  reason: string | null;
  idempotencyKey: string;
  inputHash: string;
  requestId: string;
  startedAt: Date;
}

export interface AdminAuditFinish {
  status: Exclude<AdminActionStatus, "started">;
  finishedAt: Date;
  result?: object;
  changes?: Record<string, unknown>;
  targetId?: string;
  errorCode?: string;
}

export interface AdminActionStore<Tx> {
  /** Commits a `started` row, or returns the row that already holds this staff member's key. */
  start(row: NewAdminAuditRow): Promise<{ created: boolean; record: AdminAuditRecord }>;
  /**
   * Takes over an abandoned or `failed` row and marks it `started` since `next`:
   * true for one caller only, while the row is unfinished or failed since `previous`.
   */
  claim(id: string, previous: Date, next: Date): Promise<boolean>;
  /** Finishes a row still `started` since `claimedAt`; false when another request took it over. */
  finish(id: string, claimedAt: Date, finish: AdminAuditFinish, tx?: Tx): Promise<boolean>;
  transaction<T>(run: (tx: Tx) => Promise<T>): Promise<T>;
}

interface StoredRefusal {
  kind: ExpectedDomainFailureKind;
  message: string;
  details?: Record<string, never>;
}

type Opened<Answer> =
  | { replayed: true; answer: Answer }
  | { replayed: false; id: string; claimedAt: Date };

class ClaimLost extends Error {}

function refusal(code: string, message: string) {
  return new ExpectedDomainFailureError({ code, kind: "conflict", message });
}

const inProgress = () =>
  refusal(API_PLATFORM_ERROR_CODES.actionInProgress, "This action is still running. Try again in a minute.");

/**
 * Every staff mutation runs through here. A `started` audit row is committed
 * before anything happens, so an action that dies halfway is visible, and the
 * staff member's Idempotency-Key answers a retry with the first outcome.
 */
export function createAdminActions<Tx>(store: AdminActionStore<Tx>, now: () => Date = () => new Date()) {
  async function open<Answer>(request: AdminActionRequest): Promise<Opened<Answer>> {
    const { staff, target } = request;
    const inputHash = operationFingerprint({
      action: request.action,
      targetType: target.type,
      targetId: target.id,
      workspaceId: target.workspaceId ?? null,
      reason: request.reason ?? null,
      input: request.input,
    });
    const claimedAt = now();
    const { created, record } = await store.start({
      staffUserId: staff.userId,
      staffEmail: staff.email,
      staffRole: staff.role,
      action: request.action,
      targetType: target.type,
      targetId: target.id,
      workspaceId: target.workspaceId ?? null,
      reason: request.reason ?? null,
      idempotencyKey: request.idempotencyKey,
      inputHash,
      requestId: request.requestId,
      startedAt: claimedAt,
    });
    if (created) return { replayed: false, id: record.id, claimedAt };
    if (record.inputHash !== inputHash) {
      throw refusal(
        API_PLATFORM_ERROR_CODES.idempotencyKeyReused,
        "This Idempotency-Key was already used for a different request.",
      );
    }
    // A failed run runs again under the same ID, so a provider change whose answer
    // was lost is found instead of made twice. A failed database run rolled back.
    if (record.status === "started" || record.status === "failed") {
      const running =
        record.status === "started" &&
        claimedAt.getTime() - record.startedAt.getTime() < ADMIN_ACTION_ABANDONED_AFTER_MS;
      if (running || !(await store.claim(record.id, record.startedAt, claimedAt))) throw inProgress();
      return { replayed: false, id: record.id, claimedAt };
    }
    request.onRecorded?.({ auditEventId: record.id, replayed: true });
    if (record.status === "refused") {
      const stored = record.result as StoredRefusal;
      throw new ExpectedDomainFailureError({ ...stored, code: record.errorCode ?? "request_failed" });
    }
    return { replayed: true, answer: record.result as Answer };
  }

  /** What is stored and what is answered are the same JSON, first time and on replay. */
  function succeeded<Result extends object, Once extends object>(outcome: AdminActionOutcome<Result, Once>) {
    const result = JSON.parse(JSON.stringify(outcome.result)) as Result;
    return {
      answer: { ...result, ...outcome.once } as Result & Partial<Once>,
      finish: {
        status: "succeeded",
        finishedAt: now(),
        result,
        ...(outcome.changes ? { changes: outcome.changes } : {}),
        ...(outcome.targetId ? { targetId: outcome.targetId } : {}),
      } satisfies AdminAuditFinish,
    };
  }

  async function fail(claim: { id: string; claimedAt: Date }, error: unknown): Promise<never> {
    if (error instanceof ClaimLost) throw inProgress();
    // A refusal is replayed forever. What never started is stored as failed, so it runs again.
    const finish: AdminAuditFinish =
      isExpectedDomainFailure(error) && !error.rerunnable
        ? {
            status: "refused",
            finishedAt: now(),
            errorCode: error.code,
            result: { kind: error.kind, message: error.message, ...(error.details ? { details: error.details } : {}) },
          }
        : {
            status: "failed",
            finishedAt: now(),
            errorCode: isExpectedDomainFailure(error) ? error.code : "internal_error",
          };
    try {
      await store.finish(claim.id, claim.claimedAt, finish);
    } catch {
      // The row stays `started`; the original failure is what the caller needs.
      console.warn(JSON.stringify({ level: "error", message: "admin_action_finish_failed", auditEventId: claim.id }));
    }
    throw error;
  }

  return {
    /**
     * For changes inside PostgreSQL: the handler's rows, the finished audit row
     * and the stored result commit together or not at all.
     */
    async database<Result extends object, Once extends object = Record<never, never>>(
      request: AdminActionRequest,
      run: (tx: Tx, auditEventId: string) => Promise<AdminActionOutcome<Result, Once>>,
    ): Promise<Result & Partial<Once>> {
      const opened = await open<Result & Partial<Once>>(request);
      if (opened.replayed) return opened.answer;
      let answer: Result & Partial<Once>;
      try {
        answer = await store.transaction(async (tx) => {
          const done = succeeded(await run(tx, opened.id));
          if (!(await store.finish(opened.id, opened.claimedAt, done.finish, tx))) throw new ClaimLost();
          return done.answer;
        });
      } catch (error) {
        return fail(opened, error);
      }
      request.onRecorded?.({ auditEventId: opened.id, replayed: false });
      return answer;
    },

    /**
     * For changes at a provider (Stripe, Clerk): the call runs outside any
     * transaction and must derive its provider keys from `auditEventId`, because
     * an abandoned or failed action is run again under the same ID.
     */
    async provider<Result extends object, Once extends object = Record<never, never>>(
      request: AdminActionRequest,
      run: (auditEventId: string) => Promise<AdminActionOutcome<Result, Once>>,
    ): Promise<Result & Partial<Once>> {
      const opened = await open<Result & Partial<Once>>(request);
      if (opened.replayed) return opened.answer;
      let done: ReturnType<typeof succeeded<Result, Once>>;
      try {
        done = succeeded(await run(opened.id));
      } catch (error) {
        return fail(opened, error);
      }
      // A finish that throws leaves the row `started`, so the retry runs again.
      if (!(await store.finish(opened.id, opened.claimedAt, done.finish))) throw inProgress();
      request.onRecorded?.({ auditEventId: opened.id, replayed: false });
      return done.answer;
    },
  };
}
