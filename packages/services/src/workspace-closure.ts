import { Prisma, type UploadSession } from "@prisma/client";
import { MAX_UPLOAD_GRANT_TTL_SECONDS } from "@narriflow/validators";
import type { MaintenancePage, MaintenancePhaseHandler, MaintenancePosition } from "./execution-maintenance";
import { lockExecutionRecoveryParents } from "./execution-recovery-locks";
import { lockWorkspaceUsage } from "./processing-usage";
import { beginUserProjectPurge } from "./project-retention-execution";
import { appendProgressRevocation } from "./progress-outbox";
import { queueBillingReconciliation } from "./billing-reconciliation";
import { cancelNativeValidationJobsForClosure } from "./native-validation";
import { expireWorkspaceDeliveriesForClosure } from "./outbound-delivery";
import { deleteClosedWorkspaceSocialAccounts, disconnectSocialAccountsForClosure } from "./social-oauth.service";
import { takeExecutionDispatchIds } from "./execution-dispatch-runtime";
import { appendUploadSessionDispatch, UPLOAD_WORKSPACE_CLOSED_FAILURE_CODE } from "./upload-session-dispatch";
import { zoomService } from "./zoom.service";

type Tx = Prisma.TransactionClient;

/** What a closed Workspace is called. The owner's name for it is personal data. */
export const CLOSED_WORKSPACE_NAME = "Closed workspace";
/** An open upload session of a closing Workspace expires this long after closure: the longest grant a
 * presigned write can still be using, so nothing lands after the reconciler's cleanup. */
export const CLOSURE_UPLOAD_DRAIN_MS = MAX_UPLOAD_GRANT_TTL_SECONDS * 1000;
/** Projects whose purge one maintenance page starts. The page continues until every Project of every closed
 * Workspace has started, so a Workspace of any size finishes in the same sweep, one bounded transaction at a time. */
export const CLOSURE_PROJECTS_PER_PAGE = 50;
/** Workspaces one closure page closes: one, so a page is one transaction holding one Workspace's locks. */
export const CLOSURE_WORKSPACES_PER_PAGE = 1;
/** Zoom connections one erasure page removes. Each pauses its rules and wakes them. */
/** One connection per transaction: `revokeWithin` flushes Workspace events (taking the Workspace counter) after it
 * locks that connection's rules, the same order a person's own revoke uses. A second connection in the same
 * transaction would lock its rules after the counter, which an admin's rule save can deadlock with. */
export const ZOOM_ERASURE_CONNECTIONS_PER_PAGE = 1;
/** The dispatch ids one maintenance page may return; the rest wait for the hourly dispatch recovery. */
const MAX_PAGE_DISPATCH_IDS = 100;

export interface WorkspaceClosureDependencies {
  /** Returns an unsettled intake reservation, as a user's own Project delete does. */
  releaseUsage(tx: Tx, projectId: string, reason: string): Promise<void>;
  /** The Project purge; `beginUserProjectPurge` unless a test supplies another. */
  beginPurge?(tx: Tx, projectId: string, epoch: number): Promise<unknown>;
}

/** The ids a page returns, with the purge dispatches `beginUserProjectPurge` collected for this transaction. A page
 * returns at most `MAX_PAGE_DISPATCH_IDS`; the hourly dispatch recovery registers any committed obligation left over. */
function pageDispatchIds(tx: Tx, ids: readonly string[]): string[] {
  return [...new Set([...ids, ...takeExecutionDispatchIds(tx)])].slice(0, MAX_PAGE_DISPATCH_IDS);
}

function cursor(page: MaintenancePage, clock: Prisma.Sql, id: Prisma.Sql) {
  if (page.after?.tie) throw new Error("maintenance_cursor_invalid");
  return page.after ? Prisma.sql`AND (${clock}, ${id}) > ((${page.after.at}::timestamp), ${page.after.id}::uuid)` : Prisma.empty;
}

/** The one closure trigger: the Workspace's owner User is deleted. Ownership has already moved wherever an
 * admin could take it over, so a deleted owner means nobody is left. A closed Workspace is selected again only
 * while it still has social account rows, which are deleted once its Projects are gone. */
export function ownerlessWorkspaceSelection(page: MaintenancePage) {
  return Prisma.sql`SELECT w.id, w."createdAt" AS at FROM "Workspace" w JOIN "User" u ON u.id = w."ownerUserId"
    WHERE u."deletedAt" IS NOT NULL AND w."createdAt" <= (${page.cutoff}::timestamp)
      AND (w.status <> 'closed' OR EXISTS (SELECT 1 FROM "SocialAccount" s WHERE s."workspaceId" = w.id))
      ${cursor(page, Prisma.sql`w."createdAt"`, Prisma.sql`w.id`)}
    ORDER BY w."createdAt", w.id LIMIT ${CLOSURE_WORKSPACES_PER_PAGE + 1}`;
}

/** Sets `closed` and everything that must change in the same transaction: memberships, API keys, the name,
 * the subscription flag. Returns dispatch ids. The caller holds the Workspace usage lock and the Workspace row. */
async function fence(tx: Tx, workspaceId: string, now: Date): Promise<string[]> {
  const dispatchIds: string[] = [];
  await tx.workspace.update({ where: { id: workspaceId }, data: { status: "closed", closedAt: now, name: CLOSED_WORKSPACE_NAME } });
  await tx.workspaceMember.deleteMany({ where: { workspaceId } });
  await tx.apiKey.updateMany({ where: { workspaceId, revokedAt: null }, data: { revokedAt: now } });
  dispatchIds.push((await appendProgressRevocation(tx, { workspaceId, error: "workspace_restricted" })).reference.dispatchId);
  return dispatchIds;
}

/** Step 7: the subscription does not renew. The Clerk deletion already records the request for a sole owner; this
 * makes the same request for any closed Workspace, so a restore replay and a successor-less closure end the same
 * way. Billing reconciliation sets Stripe's `cancel_at_period_end`, releases a plan schedule first, uses an
 * idempotency key and retries until Stripe shows the flag. Nothing is refunded automatically. */
async function requestSubscriptionCancellation(tx: Tx, workspaceId: string, now: Date): Promise<string[]> {
  const account = await tx.workspaceBillingAccount.findUnique({
    where: { workspaceId },
    select: { providerStatus: true, cancelAtPeriodEnd: true, cancelAtPeriodEndRequestedAt: true },
  });
  if (!account) return [];
  // `past_due` still bills the invoice that is already open. The flag stops the next renewal only.
  if (account.providerStatus === "past_due")
    console.warn(JSON.stringify({ level: "warn", message: "workspace_closure_past_due_subscription", workspaceId }));
  await tx.workspaceBillingAccount.update({
    where: { workspaceId },
    data: {
      ...(account.cancelAtPeriodEndRequestedAt ? {} : { cancelAtPeriodEndRequestedAt: now }),
      // No member is left, and Business seats are the admins and editors.
      desiredAdditionalSeats: 0,
      seatRevision: { increment: 1 },
      nextReconcileAt: now,
    },
  });
  return [(await queueBillingReconciliation(tx, workspaceId)).dispatchId];
}

/** Every open upload session is sent to the reconciler's compensation path: `compensating` with failure code
 * `workspace_closed`, the same end the hand-off refusal uses. The reconciler then deletes the object or aborts the
 * multipart upload and settles the session (returning its reservation). `reconcileAt` holds that cleanup back for
 * the drain, so a presigned write still in flight lands before the delete. No field of the execution input hash
 * (`uploadSessionExecutionInputHash`: id, fingerprint, storage key, `hardExpiresAt`, epoch) changes, so the
 * generation-1 dispatch identity is unchanged and the append below only adds a wake: closure never fails on upload
 * state. A reconciliation claim on a session it moves is cleared (attempt id and lease) in the same statement: every
 * claim-holder write (renew, release, defer, begin-compensation, settle) is fenced on the attempt id, so the old
 * holder's next write is refused with a lost claim and cannot clear `reconcileAt`, which keeps the drain. The session
 * is claimed again once the drain passes. Sessions in `finalizing` or `reconciling` reach the hand-off check instead. */
export async function expireOpenUploads(
  tx: Tx,
  workspaceId: string,
  now: Date,
  append: (tx: Tx, row: UploadSession) => Promise<string[]> = appendUploadSessionDispatch,
): Promise<string[]> {
  const cleanupAt = new Date(now.getTime() + CLOSURE_UPLOAD_DRAIN_MS);
  const moved = await tx.$queryRaw<Array<{ id: string }>>`UPDATE "UploadSession" SET status = 'compensating', "failureCode" = ${UPLOAD_WORKSPACE_CLOSED_FAILURE_CODE}, "reconcileAt" = (${cleanupAt}::timestamp),
      "reconciliationAttemptId" = NULL, "reconciliationLeaseExpiresAt" = NULL, "updatedAt" = (${now}::timestamp)
    WHERE "workspaceId" = ${workspaceId}::uuid AND status IN ('initiating', 'uploading') RETURNING id::text AS id`;
  const dispatchIds: string[] = [];
  for (const { id } of moved) dispatchIds.push(...(await append(tx, await tx.uploadSession.findUniqueOrThrow({ where: { id } }))));
  return dispatchIds;
}

export interface ClosureOutcome {
  /** False when the owner turned out not to be deleted under the lock. */
  closed: boolean;
  newlyClosed: boolean;
  dispatchIds: string[];
}

/** Takes the Workspace usage lock, then the Workspace row `FOR UPDATE`, as two statements in that order. Returns the
 * Workspace's status, its owner's `deletedAt` and the database clock, read under the row lock. */
export async function lockWorkspaceForClosure(tx: Tx, workspaceId: string) {
  await lockWorkspaceUsage(tx, workspaceId);
  const [row] = await tx.$queryRaw<Array<{ status: string; deletedAt: Date | null; now: Date }>>`SELECT w.status::text AS status, u."deletedAt", clock_timestamp() AT TIME ZONE 'UTC' AS now
    FROM "Workspace" w JOIN "User" u ON u.id = w."ownerUserId" WHERE w.id = ${workspaceId}::uuid FOR UPDATE OF w`;
  return row;
}

/** One Workspace, in the order the spec fixes: fence, then everything admitted earlier. All of it is one
 * transaction under the Workspace usage lock that billing, credit reservation and the upload hand-off share, so
 * each of them either commits first (and is swept) or sees `closed`. The Projects' purges start in the next phase,
 * `closed_workspace_purges`, which pages over Projects so a Workspace of any size is not held to one page.
 *
 * Lock model: closure sets `closed` while holding the usage lock and the Workspace row `FOR UPDATE`. Every writer that
 * must not land in a closed Workspace checks `status` under one of those two, in its writing transaction. There is no
 * global lock order: a deadlock that includes the closure transaction is accepted, and closure rolls back whole and
 * retries on the next page. */
export async function closeWorkspace(tx: Tx, workspaceId: string): Promise<ClosureOutcome> {
  const row = await lockWorkspaceForClosure(tx, workspaceId);
  // A restored or concurrently changed owner is not deleted: this page never closes a Workspace any other way.
  if (!row || !row.deletedAt) return { closed: false, newlyClosed: false, dispatchIds: [] };
  const dispatchIds: string[] = [];
  const newlyClosed = row.status !== "closed";
  if (newlyClosed) {
    dispatchIds.push(...(await fence(tx, workspaceId, row.now)));
    dispatchIds.push(...(await requestSubscriptionCancellation(tx, workspaceId, row.now)));
    dispatchIds.push(...(await expireOpenUploads(tx, workspaceId, row.now)));
    await cancelNativeValidationJobsForClosure(tx, workspaceId, row.now);
    dispatchIds.push(...(await expireWorkspaceDeliveriesForClosure(tx, workspaceId, row.now)));
    console.warn(JSON.stringify({ level: "info", message: "workspace_closed", workspaceId }));
  }
  await disconnectSocialAccountsForClosure(tx, workspaceId);
  await deleteClosedWorkspaceSocialAccounts(tx, workspaceId);
  return { closed: true, newlyClosed, dispatchIds };
}

/** Daily: closes the Workspaces whose owner User is deleted, one per page, so each closure is its own transaction and
 * a deadlock with a writer rolls back one Workspace. The maintenance chain continues from `next` until none is left. */
export const closeOwnerlessWorkspacesPage: MaintenancePhaseHandler = async (tx, page) => {
  const rows = await tx.$queryRaw<Array<MaintenancePosition>>(ownerlessWorkspaceSelection(page));
  const selected = rows.slice(0, CLOSURE_WORKSPACES_PER_PAGE);
  const dispatchIds: string[] = [];
  for (const row of selected) dispatchIds.push(...(await closeWorkspace(tx, row.id)).dispatchIds);
  return { processed: selected.length, next: rows.length > CLOSURE_WORKSPACES_PER_PAGE ? selected.at(-1)! : null, dispatchIds: pageDispatchIds(tx, dispatchIds) };
};

/** The Projects whose purge has not started, in a closed Workspace. Closure leaves them to this phase. */
export function closedWorkspaceProjectSelection(page: MaintenancePage, size: number) {
  return Prisma.sql`SELECT p.id, p."createdAt" AS at, p."workspaceId" FROM "Project" p JOIN "Workspace" w ON w.id = p."workspaceId"
    WHERE w.status = 'closed' AND p."purgeStartedAt" IS NULL AND p."createdAt" <= (${page.cutoff}::timestamp)
      ${cursor(page, Prisma.sql`p."createdAt"`, Prisma.sql`p.id`)}
    ORDER BY p."createdAt", p.id LIMIT ${size + 1}`;
}

/** Starts the existing Project purge on every Project of a closed Workspace, expired ones included: the page
 * pages over Projects (a bounded number per transaction) so a Workspace with hundreds of them starts all of its
 * purges in this sweep, not one page a day. No Project is skipped: the user-delete guards exist so a person is not
 * told "deleted" when the purge would stall, and the purge cancels queued and running work itself and waits only on
 * provider outcomes, which T6 bounds. A Project that started meanwhile, or whose Workspace is no longer closed under
 * the usage lock, is skipped. Each purge's reservation is returned first, as a user's own Project delete does. */
export function createClosedWorkspacePurgePage(deps: WorkspaceClosureDependencies): MaintenancePhaseHandler {
  return async (tx, page) => {
    const size = Math.min(page.limit, CLOSURE_PROJECTS_PER_PAGE);
    const rows = await tx.$queryRaw<Array<MaintenancePosition & { workspaceId: string }>>(closedWorkspaceProjectSelection(page, size));
    const selected = rows.slice(0, size);
    // Usage lock per Workspace, then each Project, in the order the user-delete and recovery paths use.
    await lockExecutionRecoveryParents(tx, selected.map((row) => ({ workspaceId: row.workspaceId, projectId: row.id })));
    const closed = new Set(
      selected.length
        ? (await tx.$queryRaw<Array<{ id: string }>>`SELECT id::text AS id FROM "Workspace" WHERE status = 'closed' AND id IN (${Prisma.join([...new Set(selected.map((row) => row.workspaceId))].map((id) => Prisma.sql`${id}::uuid`))})`).map((row) => row.id)
        : [],
    );
    for (const { id, workspaceId } of selected) {
      if (!closed.has(workspaceId)) continue;
      const project = await tx.project.findUnique({ where: { id }, select: { purgeStartedAt: true } });
      if (!project || project.purgeStartedAt) continue;
      await deps.releaseUsage(tx, id, "workspace_closed");
      await (deps.beginPurge ?? beginUserProjectPurge)(tx, id, page.deploymentEpoch);
    }
    return { processed: selected.length, next: rows.length > size ? selected.at(-1)! : null, dispatchIds: pageDispatchIds(tx, []) };
  };
}

/** The Zoom connections a daily page erases: the connection's User is deleted, in any Workspace, or its Workspace is closed. */
export function zoomErasureSelection(page: MaintenancePage) {
  return Prisma.sql`SELECT z.id, z."createdAt" AS at, z."workspaceId" FROM "ZoomConnection" z
    WHERE z."createdAt" <= (${page.cutoff}::timestamp)
      AND (EXISTS (SELECT 1 FROM "User" u WHERE u.id = z."userId" AND u."deletedAt" IS NOT NULL)
        OR EXISTS (SELECT 1 FROM "Workspace" w WHERE w.id = z."workspaceId" AND w.status = 'closed'))
      ${cursor(page, Prisma.sql`z."createdAt"`, Prisma.sql`z.id`)}
    ORDER BY z."createdAt", z.id LIMIT ${Math.min(page.limit, ZOOM_ERASURE_CONNECTIONS_PER_PAGE) + 1}`;
}

/** Daily: revokes and deletes the Zoom connections of a deleted person (in a Workspace that lives on too) and of a
 * closed Workspace. The existing revoke destroys both tokens and pauses the rules that used the connection, each
 * with its reason. Both selections are "User is deleted" or "Workspace is closed", so a restore replays them. */
export const eraseDeletedPersonZoomPage: MaintenancePhaseHandler = async (tx, page) => {
  const size = Math.min(page.limit, ZOOM_ERASURE_CONNECTIONS_PER_PAGE);
  const rows = await tx.$queryRaw<Array<MaintenancePosition & { workspaceId: string }>>(zoomErasureSelection(page));
  const selected = rows.slice(0, size);
  await lockExecutionRecoveryParents(tx, selected);
  const dispatchIds: string[] = [];
  for (const row of selected) dispatchIds.push(...(await zoomService.eraseWithin(tx, row.id)));
  return { processed: selected.length, next: rows.length > size ? selected.at(-1)! : null, dispatchIds: pageDispatchIds(tx, dispatchIds) };
};
