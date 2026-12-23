/**
 * Staff retries. Each one calls the service that already retries for the
 * customer, as the Workspace owner, so plan, capacity, credit and state rules
 * stay where they are.
 */
import type { AdminJobAction } from "@narriflow/validators/admin/jobs";
import type { ClipExportService } from "../clip-export.service";
import { ExpectedDomainFailureError, isExpectedDomainFailure } from "../expected-domain-failure";
import type { IngestJobLifecycle } from "../ingest-job-lifecycle";
import type { socialPublicationRecovery } from "../social-publication-recovery";

/** The kinds with a service that retries. Runs and renders are read-only. */
export type RetryableJobKind = "imports" | "exports" | "posts";

export interface JobTarget {
  kind: RetryableJobKind;
  id: string;
  projectId: string;
  workspaceId: string;
  /** The retry runs as this person, who is always a member. */
  ownerUserId: string;
  clipId: string | null;
  dubId: string | null;
}

export interface JobActionDependencies {
  find(kind: RetryableJobKind, id: string): Promise<JobTarget | null>;
  ingest(): Pick<IngestJobLifecycle, "retry">;
  exports: Pick<ClipExportService, "retryFailed" | "retryDubExport">;
  publications: Pick<typeof socialPublicationRecovery, "retryFailed" | "recheck" | "publishAgain">;
}

/**
 * Publication decisions are readable by the customer, so they carry this and
 * never the staff member's own reason, which stays in the audit log.
 */
export const SUPPORT_REASON = "Requested by Narriflow support";

function unsupported() {
  return new ExpectedDomainFailureError({
    code: "job_action_unsupported",
    kind: "conflict",
    message: "This job does not support that action.",
  });
}

export function createAdminJobActions(dependencies: JobActionDependencies) {
  async function run(target: JobTarget, action: AdminJobAction, auditEventId: string) {
    const { id, projectId, workspaceId, ownerUserId: actorUserId } = target;
    if (target.kind === "imports") {
      if (action !== "retry") throw unsupported();
      // The job staff looked at, so a newer attempt is never retried in its place. The new
      // attempt takes the audit event's ID, so a re-run answers with it instead of "superseded".
      const queued = await dependencies
        .ingest()
        .retry({ projectId, workspaceId, actorUserId, expectedJobId: id, attemptId: auditEventId });
      return { queuedJobId: queued.queuedJobId, attemptsUsed: queued.attemptsUsed };
    }
    if (target.kind === "exports") {
      if (action !== "retry" || !target.clipId) throw unsupported();
      const scope = { workspaceId, actorUserId };
      if (target.dubId) await dependencies.exports.retryDubExport(scope, projectId, target.clipId, id);
      else await dependencies.exports.retryFailed(scope, projectId, target.clipId, id);
      return { exportId: id };
    }
    // The receipt is keyed by the audit event, so a re-run cannot post twice.
    const input = {
      workspaceId,
      projectId,
      actorUserId,
      socialPostId: id,
      mutation: { clientIdempotencyKey: `admin:${auditEventId}` },
    };
    const outcome =
      action === "retry"
        ? await dependencies.publications.retryFailed(input)
        : action === "recheck"
          ? await dependencies.publications.recheck({ ...input, reason: SUPPORT_REASON })
          : await dependencies.publications.publishAgain({
              ...input,
              reason: SUPPORT_REASON,
              duplicateRiskAcknowledged: true,
            });
    return { socialPostId: id, status: outcome.status };
  }

  return {
    find: dependencies.find,
    async run(target: JobTarget, action: AdminJobAction, auditEventId: string) {
      try {
        return await run(target, action, auditEventId);
      } catch (error) {
        // The owner's own access was refused; say what that means here.
        if (isExpectedDomainFailure(error) && error.code === "workspace_access_denied") {
          throw new ExpectedDomainFailureError({
            code: "workspace_cannot_run_jobs",
            kind: "conflict",
            message: "This Workspace cannot run work now: it is restricted, suspended or closed, or its owner cannot act.",
          });
        }
        throw error;
      }
    },
  };
}

export type AdminJobActions = ReturnType<typeof createAdminJobActions>;
