import { createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { executionDispatchReferenceSchema, type ExecutionDispatchReference } from "@narriflow/validators/execution";
import { appendExecutionDispatch, readExecutionDispatch } from "./execution-dispatch";
import { readExecutionAdmission } from "./execution-admission";
import { executeExecutionPage, readExecutionPageReceipt } from "./execution-page-receipt";
import { takeExecutionDispatchIds } from "./execution-dispatch-runtime";
import { databaseNow } from "./execution-clock";
import type { MaintenancePage, MaintenancePhaseHandler, MaintenancePosition } from "./execution-maintenance";
import { admitMediaCleanupObligations, wakeParkedMediaCleanup } from "./media-cleanup-admission";
import { queueMediaCleanupBatchWithinTransaction } from "./media-cleanup-control";
import type { MediaCleanupClass } from "./media-cleanup-contract";
import { brandOwnerForWorkspace, brandOwnerRowsWhere, PENDING_UPLOADS_PREFIX } from "./brand-ownership";
import { uploadThumbnailKey } from "./upload-thumbnail";
import { lockWorkspaceForClosure } from "./workspace-closure";

type Tx = Prisma.TransactionClient;
type Position = { at: Date; id: string };

/** Storage work on a closed Workspace starts this long after `closedAt`. A presigned upload URL and an upload grant
 * live at most one hour, so by then nothing granted before the fence can still write under the owner's prefixes. */
export const CLOSURE_STORAGE_DELAY_MS = 2 * 60 * 60 * 1000;
/** Rows one inventory page reads, in one transaction under the Workspace usage lock and row lock. */
export const CLOSURE_INVENTORY_ROWS_PER_PAGE = 16;
/** Keys one listing page returns (the ListObjectsV2 maximum). One maintenance step lists one page. */
export const CLOSURE_LISTING_PAGE_KEYS = 1000;
/** A page returns at most this many dispatch ids; the hourly dispatch recovery registers any committed one left over. */
const MAX_PAGE_DISPATCH_IDS = 100;
const TERMINAL_UPLOADS = ["queued_for_ingest", "aborted", "expired", "failed"] as const;
const TERMINAL_JOBS = ["completed", "failed", "cancelled"];

// ---------------------------------------------------------------------------------------------------------------
// The key helper

/** What the closure inventory knows about one key. "open": an obligation for it is still open (it is woken, nothing
 * is admitted, so a key never gets a second identity). "complete": an obligation completed and none is open, so
 * storage confirmed the delete. "none": no obligation names it yet (one is admitted). */
export type ClosureKeyOutcome = "open" | "complete" | "none";

export function closureKeyOutcome(obligations: ReadonlyArray<{ completedAt: Date | null }>): ClosureKeyOutcome {
  if (obligations.some((row) => !row.completedAt)) return "open";
  return obligations.length ? "complete" : "none";
}

export interface ClosureKey {
  objectKey: string;
  /** The class an admitted obligation gets; an existing obligation keeps its own. */
  cleanupClass: MediaCleanupClass;
  /** A write drain: the evaluator still applies it, and an admission or wake is never due before it. */
  notBefore?: Date;
}

export interface ClosureKeyHelperPorts {
  wake: typeof wakeParkedMediaCleanup;
  queue: typeof queueMediaCleanupBatchWithinTransaction;
  admit: typeof admitMediaCleanupObligations;
}
const defaultPorts: ClosureKeyHelperPorts = { wake: wakeParkedMediaCleanup, queue: queueMediaCleanupBatchWithinTransaction, admit: admitMediaCleanupObligations };

/**
 * The key helper, in bulk statements for a bounded page of keys. For each key: an open obligation, whichever producer
 * admitted it, is woken by exact key (W3: an unclaimed row parked as `object_retained` is due now, or at its drain) and
 * nothing is admitted; a key whose obligations all completed is confirmed; a key with none gets one exact-key
 * obligation from the `workspace_closure` origin. Returns each key's outcome as found, before this call admitted.
 */
export async function ensureClosureKeys(tx: Tx, keys: readonly ClosureKey[], ports: ClosureKeyHelperPorts = defaultPorts): Promise<Map<string, ClosureKeyOutcome>> {
  const byKey = new Map<string, ClosureKey>();
  for (const key of keys) if (!byKey.has(key.objectKey)) byKey.set(key.objectKey, key);
  const outcomes = new Map<string, ClosureKeyOutcome>();
  if (!byKey.size) return outcomes;
  const rows = await tx.$queryRaw<Array<{ id: string; objectKey: string; completedAt: Date | null }>>`SELECT id::text AS id, "objectKey", "completedAt"
    FROM "MediaCleanupObligation" WHERE "objectKey" = ANY(${[...byKey.keys()]}::text[])`;
  const found = new Map<string, Array<{ id: string; completedAt: Date | null }>>();
  for (const row of rows) found.set(row.objectKey, [...(found.get(row.objectKey) ?? []), row]);
  for (const objectKey of byKey.keys()) outcomes.set(objectKey, closureKeyOutcome(found.get(objectKey) ?? []));
  const open = rows.filter((row) => !row.completedAt);
  const woken = await ports.wake(tx, open.map((row) => ({ id: row.id, notBefore: byKey.get(row.objectKey)!.notBefore ?? null })));
  for (let start = 0; start < woken.length; start += 100) await ports.queue(tx, woken.slice(start, start + 100));
  const missing = [...byKey.values()].filter((key) => outcomes.get(key.objectKey) === "none");
  await ports.admit(tx, missing.map((key) => ({ origin: "workspace_closure" as const, cleanupClass: key.cleanupClass, objectKey: key.objectKey, ...(key.notBefore ? { notBefore: key.notBefore } : {}) })));
  return outcomes;
}

/** The rows a page may delete: those whose every key is confirmed. A row that names no key at all is confirmed. */
export function rowsWithEveryKeyConfirmed<T extends { keys: readonly ClosureKey[] }>(rows: readonly T[], outcomes: ReadonlyMap<string, ClosureKeyOutcome>): T[] {
  return rows.filter((row) => row.keys.every((key) => outcomes.get(key.objectKey) === "complete"));
}

// ---------------------------------------------------------------------------------------------------------------
// Owners, prefixes and the listing port

export interface ClosedWorkspace {
  id: string;
  personalOwnerUserId: string | null;
  avatarStorageKey: string | null;
  closedAt: Date;
}

/** Custom templates of the closed Workspace. Never by `userId`: create and duplicate write the owner at that moment
 * into `userId` in a team Workspace too, and an ownership transfer does not rewrite it, so a `userId` selection for a
 * deleted person would also match the templates of a team that now belongs to someone else. */
export function closureTemplateWhere(workspaceId: string) {
  return { workspaceId, isBuiltIn: false } as const;
}

/** Fonts, visual assets and Brand Profiles of the closed Workspace's brand owner, soft-deleted rows included. */
export function closureBrandRowsWhere(workspace: Pick<ClosedWorkspace, "id" | "personalOwnerUserId">) {
  return brandOwnerRowsWhere(brandOwnerForWorkspace(workspace));
}

/** The owner prefixes a closure lists. Each contains its owner's ID and ends in `/` after it. `workspaces/<id>/` holds
 * the avatar, uploaded audio, upload sources and a team's library; `notifications/<id>/` every delivery body. A personal
 * Workspace adds its owner's user-owned library prefixes. The pending-logo prefix is the owner's. */
export function closureOwnerPrefixes(workspace: Pick<ClosedWorkspace, "id" | "personalOwnerUserId">): string[] {
  const owner = brandOwnerForWorkspace(workspace);
  return [
    `workspaces/${workspace.id}/`,
    `notifications/${workspace.id}/`,
    `${PENDING_UPLOADS_PREFIX}brand-logos/${owner.workspaceId ? `workspaces/${owner.workspaceId}` : `users/${owner.userId}`}/`,
    ...(owner.userId ? [`visual-assets/${owner.userId}/`, `brand-fonts/${owner.userId}/`, `brand-logos/${owner.userId}/`] : []),
  ];
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const CLOSURE_PREFIX = new RegExp(`^(?:(?:workspaces|notifications|visual-assets|brand-fonts|brand-logos)/${UUID}/|pending-uploads/brand-logos/(?:workspaces|users)/${UUID}/)$`);
/** The listing port accepts only the owner prefix shapes above, each ending in `/` after a full ID. */
export function isClosureListingPrefix(prefix: string): boolean {
  return CLOSURE_PREFIX.test(prefix);
}

/** One page of one owner prefix, from a continuation token. Throws on any failure, timeout or unconfirmed response. */
export interface ClosureListingStorage {
  listPage(prefix: string, options: { continuationToken?: string | null; limit: number }): Promise<{ keys: string[]; next: string | null }>;
}

export type ClosureListingResult = { ok: true; keys: readonly string[]; next: string | null } | { ok: false };

/** Only a successful response with zero keys and no further page is empty. An error, a timeout or a key is not. */
export function closureListingEmpty(result: ClosureListingResult): boolean {
  return result.ok && result.keys.length === 0 && result.next === null;
}

/** Where a run's listing stands, durable between steps (`WorkspaceClosureListing`). */
export interface ClosureListingProgress {
  /** False while walking the prefixes; true during the separate empty check of each prefix that follows the walk. */
  checking: boolean;
  prefixIndex: number;
  continuationToken: string | null;
  /** False once the walk listed a key whose delete was already confirmed. */
  clean: boolean;
}

export const CLOSURE_LISTING_START: ClosureListingProgress = { checking: false, prefixIndex: 0, continuationToken: null, clean: true };

export type ClosureListingAdvance =
  | { kind: "next"; progress: ClosureListingProgress }
  | { kind: "checked" }
  | { kind: "stop"; reason: "listing_failed" | "listed_key_already_deleted" | "prefix_not_empty" };

/**
 * What follows one listed page. The walk pages through every prefix from its first page; then each prefix gets a
 * separate fresh listing, and only a successful response with zero keys and no further page counts as empty. A failed
 * listing stops the run and never reads as empty; the next daily run starts from the first page again. A walk that
 * listed a key whose delete was already confirmed stops before the check, so the Workspace cannot finish in that run.
 * "checked" means every prefix listed empty in this run.
 */
export function advanceClosureListing(progress: ClosureListingProgress, listed: ClosureListingResult, prefixCount: number, alreadyDeleted = false): ClosureListingAdvance {
  if (!listed.ok) return { kind: "stop", reason: "listing_failed" };
  const last = progress.prefixIndex + 1 >= prefixCount;
  if (progress.checking) {
    if (!closureListingEmpty(listed)) return { kind: "stop", reason: "prefix_not_empty" };
    return last ? { kind: "checked" } : { kind: "next", progress: { ...progress, prefixIndex: progress.prefixIndex + 1, continuationToken: null } };
  }
  const clean = progress.clean && !alreadyDeleted;
  if (listed.next) return { kind: "next", progress: { ...progress, continuationToken: listed.next, clean } };
  if (!last) return { kind: "next", progress: { checking: false, prefixIndex: progress.prefixIndex + 1, continuationToken: null, clean } };
  return clean ? { kind: "next", progress: { checking: true, prefixIndex: 0, continuationToken: null, clean } } : { kind: "stop", reason: "listed_key_already_deleted" };
}

async function listOnce(listing: ClosureListingStorage, prefix: string, continuationToken: string | null, limit: number): Promise<ClosureListingResult> {
  try {
    return { ok: true, ...(await listing.listPage(prefix, { continuationToken, limit })) };
  } catch (error) {
    console.warn(JSON.stringify({ level: "warn", message: "workspace_closure_listing_failed", prefix, errorCode: error instanceof Error ? error.message : "unknown" }));
    return { ok: false };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Completion

/** The subscription condition: the billing account shows `cancelAtPeriodEnd`, or has no subscription in `active`,
 * `trialing` or `past_due`. A Workspace with no billing account has none. */
export function subscriptionWillNotRenew(account: { cancelAtPeriodEnd: boolean; providerStatus: string | null } | null): boolean {
  return !account || account.cancelAtPeriodEnd || !["active", "trialing", "past_due"].includes(account.providerStatus ?? "");
}

export interface ClosureCompletionState {
  /** Inventory kinds that still have rows. */
  remaining: readonly string[];
  avatarStorageKey: string | null;
  /** Every owner prefix listed empty in a separate call, after a walk that found no key already deleted. */
  prefixesEmpty: boolean;
  subscription: { cancelAtPeriodEnd: boolean; providerStatus: string | null } | null;
}

/** Every "Done when" holds in the same run. A row leaves only once every key it names is confirmed, so no rows left
 * means every row-named key was confirmed; the listing covers the keys no row names. */
export function closureInventoryComplete(state: ClosureCompletionState): boolean {
  return state.remaining.length === 0 && state.avatarStorageKey === null && state.prefixesEmpty && subscriptionWillNotRenew(state.subscription);
}

/** A closed Workspace's storage work is due once `closedAt` is at least two hours before the sweep's cutoff. */
export function closureStorageWorkDue(closedAt: Date | null, cutoff: Date): boolean {
  return !!closedAt && closedAt.getTime() + CLOSURE_STORAGE_DELAY_MS <= cutoff.getTime();
}

// ---------------------------------------------------------------------------------------------------------------
// The inventory pages

/** Rows of the closed Workspace with no key of their own, deleted in order (Autopilot rules before Recipes, Brand
 * Profiles before the fonts, assets and audio their links restrict). Each is one bulk statement. Kept: the Workspace
 * row, billing, Processing and generated-media usage, content-generation counts and the event counter. An Asset
 * Upload names a key, but under an owner prefix the listing walks and with its own cleanup obligation, so it is
 * deleted here too. Exported for tests. */
export async function deletePlainRows(tx: Tx, workspace: ClosedWorkspace) {
  const workspaceId = workspace.id;
  await tx.autopilotRule.deleteMany({ where: { workspaceId } });
  await tx.standingGrant.deleteMany({ where: { workspaceId } });
  await tx.recipe.deleteMany({ where: { workspaceId } });
  await tx.brandProfile.deleteMany({ where: closureBrandRowsWhere(workspace) });
  await tx.brandTemplate.deleteMany({ where: closureTemplateWhere(workspaceId) });
  await tx.webhookSubscription.deleteMany({ where: { workspaceId } });
  await tx.completionCallback.deleteMany({ where: { workspaceId } });
  await tx.callbackSigningSecret.deleteMany({ where: { workspaceId } });
  await tx.workspaceInvite.deleteMany({ where: { workspaceId } });
  await tx.apiKey.deleteMany({ where: { workspaceId } });
  await tx.workspaceFolder.deleteMany({ where: { workspaceId } });
  await tx.workspaceEventKey.deleteMany({ where: { workspaceId } });
  await tx.workspaceEvent.deleteMany({ where: { workspaceId } });
  await tx.operationReceipt.deleteMany({ where: { workspaceId } });
  await tx.mcpTask.deleteMany({ where: { workspaceId } });
  await tx.trackedVideo.deleteMany({ where: { workspaceId } });
  await tx.performanceGuidance.deleteMany({ where: { workspaceId } });
  await tx.reviewerOptOut.deleteMany({ where: { workspaceId } });
  await tx.audioAssetFavorite.deleteMany({ where: { workspaceId } });
  await tx.assetUpload.deleteMany({ where: { workspaceId } });
  await tx.publicationManualDecision.deleteMany({ where: { workspaceId } });
  await tx.retentionNoticeLedger.deleteMany({ where: { workspaceId } });
  await tx.grantPauseNotificationLedger.deleteMany({ where: { workspaceId } });
  await tx.webhookDisabledNotificationLedger.deleteMany({ where: { workspaceId } });
}

/** Every inventory kind that still has a row, one bounded count each. */
async function remainingInventory(tx: Tx, workspace: ClosedWorkspace): Promise<string[]> {
  const workspaceId = workspace.id, brand = closureBrandRowsWhere(workspace);
  const counts: Array<[string, () => Promise<number>]> = [
    ["projects", () => tx.project.count({ where: { workspaceId } })],
    ["upload_sessions", () => tx.uploadSession.count({ where: { workspaceId } })],
    ["brand_fonts", () => tx.brandFont.count({ where: brand })],
    ["visual_assets", () => tx.visualAsset.count({ where: brand })],
    ["audio_assets", () => tx.audioAsset.count({ where: { workspaceId } })],
    ["asset_uploads", () => tx.assetUpload.count({ where: { workspaceId } })],
    ["validation_jobs", () => tx.nativeValidationJob.count({ where: { workspaceId } })],
    ["outbound_probes", () => tx.outboundProbe.count({ where: { workspaceId } })],
    ["outbound_deliveries", () => tx.outboundDelivery.count({ where: { workspaceId } })],
    ["social_accounts", () => tx.socialAccount.count({ where: { workspaceId } })],
    ["zoom_connections", () => tx.zoomConnection.count({ where: { workspaceId } })],
    ["zoom_oauth_states", () => tx.zoomOAuthState.count({ where: { workspaceId } })],
    ["social_oauth_states", () => tx.socialOAuthState.count({ where: { workspaceId } })],
    ["program_analytics", () => tx.programAnalyticsEvent.count({ where: { workspaceId } })],
    ["autopilot_rules", () => tx.autopilotRule.count({ where: { workspaceId } })],
    ["standing_grants", () => tx.standingGrant.count({ where: { workspaceId } })],
    ["recipes", () => tx.recipe.count({ where: { workspaceId } })],
    ["brand_profiles", () => tx.brandProfile.count({ where: brand })],
    ["brand_templates", () => tx.brandTemplate.count({ where: closureTemplateWhere(workspaceId) })],
    ["webhook_subscriptions", () => tx.webhookSubscription.count({ where: { workspaceId } })],
    ["completion_callbacks", () => tx.completionCallback.count({ where: { workspaceId } })],
    ["callback_signing_secrets", () => tx.callbackSigningSecret.count({ where: { workspaceId } })],
    ["invites", () => tx.workspaceInvite.count({ where: { workspaceId } })],
    ["api_keys", () => tx.apiKey.count({ where: { workspaceId } })],
    ["folders", () => tx.workspaceFolder.count({ where: { workspaceId } })],
    ["workspace_events", () => tx.workspaceEvent.count({ where: { workspaceId } })],
    ["operation_receipts", () => tx.operationReceipt.count({ where: { workspaceId } })],
    ["mcp_tasks", () => tx.mcpTask.count({ where: { workspaceId } })],
    ["reviewer_opt_outs", () => tx.reviewerOptOut.count({ where: { workspaceId } })],
  ];
  const remaining: string[] = [];
  for (const [name, count] of counts) if ((await count()) > 0) remaining.push(name);
  return remaining;
}

type KeyedRow = { id: string; at: Date; keys: ClosureKey[] };
const key = (objectKey: string, cleanupClass: MediaCleanupClass, notBefore?: Date): ClosureKey => (notBefore ? { objectKey, cleanupClass, notBefore } : { objectKey, cleanupClass });
function afterWhere(after: Position | null) {
  return after ? { OR: [{ createdAt: { gt: after.at } }, { createdAt: after.at, id: { gt: after.id } }] } : {};
}
const order = [{ createdAt: "asc" as const }, { id: "asc" as const }];
const drain = (grantExpiresAt: Date, operationDeadlineAt: Date) => new Date(Math.max(grantExpiresAt.getTime(), operationDeadlineAt.getTime()) + 120_000);

/** Every artifact of every attempt of these jobs, committed or not, found through the dispatch subject exactly as the
 * 30-day pages find them, with the artifact write drain. */
async function attemptArtifacts(tx: Tx, subjectKind: "native_validation" | "outbound_probe" | "outbound_delivery", ids: readonly string[]) {
  if (!ids.length) return new Map<string, ClosureKey[]>();
  const artifacts = await tx.executionArtifact.findMany({
    where: { attempt: { dispatch: { subjectKind, subjectId: { in: [...ids] } } } },
    select: { storageKey: true, grantExpiresAt: true, attempt: { select: { operationDeadlineAt: true, dispatch: { select: { subjectId: true } } } } },
  });
  const byJob = new Map<string, ClosureKey[]>();
  for (const row of artifacts) {
    const id = row.attempt.dispatch.subjectId;
    byJob.set(id, [...(byJob.get(id) ?? []), key(row.storageKey, "assigned_artifact", drain(row.grantExpiresAt, row.attempt.operationDeadlineAt))]);
  }
  return byJob;
}

interface KeyedStep {
  select(tx: Tx, workspace: ClosedWorkspace, after: Position | null, take: number): Promise<KeyedRow[]>;
  remove(tx: Tx, ids: string[]): Promise<unknown>;
}

/** Exported for tests. */
export const keyedSteps = {
  /** Every terminal session names its source and its thumbnail key, which follows from the session ID even when the
   * column is empty. Sessions still compensating or reconciling wait for the reconciler. */
  uploads: {
    async select(tx, workspace, after, take) {
      const rows = await tx.uploadSession.findMany({ where: { workspaceId: workspace.id, status: { in: [...TERMINAL_UPLOADS] }, ...afterWhere(after) }, orderBy: order, take, select: { id: true, createdAt: true, storageKey: true } });
      return rows.map((row) => ({ id: row.id, at: row.createdAt, keys: [key(row.storageKey, "upload_source"), key(uploadThumbnailKey(row.id), "thumbnail_asset")] }));
    },
    remove: (tx, ids) => tx.uploadSession.deleteMany({ where: { id: { in: ids } } }),
  },
  fonts: {
    async select(tx, workspace, after, take) {
      const rows = await tx.brandFont.findMany({ where: { ...closureBrandRowsWhere(workspace), ...afterWhere(after) }, orderBy: order, take, select: { id: true, createdAt: true, storageKey: true } });
      return rows.map((row) => ({ id: row.id, at: row.createdAt, keys: [key(row.storageKey, "owner_object")] }));
    },
    remove: (tx, ids) => tx.brandFont.deleteMany({ where: { id: { in: ids } } }),
  },
  /** A visual names its file and, once validated, its thumbnail. */
  assets: {
    async select(tx, workspace, after, take) {
      const rows = await tx.visualAsset.findMany({ where: { ...closureBrandRowsWhere(workspace), ...afterWhere(after) }, orderBy: order, take, select: { id: true, createdAt: true, storageKey: true, thumbnailStorageKey: true } });
      return rows.map((row) => ({ id: row.id, at: row.createdAt, keys: [key(row.storageKey, "owner_object"), ...(row.thumbnailStorageKey ? [key(row.thumbnailStorageKey, "owner_object")] : [])] }));
    },
    remove: (tx, ids) => tx.visualAsset.deleteMany({ where: { id: { in: ids } } }),
  },
  /** Uploaded audio always carries `workspaceId`; curated audio has no owner and can never match. */
  audio: {
    async select(tx, workspace, after, take) {
      const rows = await tx.audioAsset.findMany({ where: { workspaceId: workspace.id, ...afterWhere(after) }, orderBy: order, take, select: { id: true, createdAt: true, storageKey: true } });
      return rows.map((row) => ({ id: row.id, at: row.createdAt, keys: [key(row.storageKey, "owner_object")] }));
    },
    remove: (tx, ids) => tx.audioAsset.deleteMany({ where: { id: { in: ids } } }),
  },
  /** The input key with the operation drain, and every artifact of the job's attempts. The job row stays until all are
   * confirmed; its hold is released because the Workspace is closed. */
  validation: {
    async select(tx, workspace, after, take) {
      const rows = await tx.nativeValidationJob.findMany({ where: { workspaceId: workspace.id, status: { in: TERMINAL_JOBS }, ...afterWhere(after) }, orderBy: order, take, select: { id: true, createdAt: true, inputStorageKey: true, operationDeadlineAt: true } });
      const artifacts = await attemptArtifacts(tx, "native_validation", rows.map((row) => row.id));
      return rows.map((row) => ({ id: row.id, at: row.createdAt, keys: [key(row.inputStorageKey, "upload_source", new Date(row.operationDeadlineAt.getTime() + 120_000)), ...(artifacts.get(row.id) ?? [])] }));
    },
    remove: (tx, ids) => tx.nativeValidationJob.deleteMany({ where: { id: { in: ids } } }),
  },
  probes: {
    async select(tx, workspace, after, take) {
      const rows = await tx.outboundProbe.findMany({ where: { workspaceId: workspace.id, status: { in: TERMINAL_JOBS }, ...afterWhere(after) }, orderBy: order, take, select: { id: true, createdAt: true, resultStorageKey: true } });
      const artifacts = await attemptArtifacts(tx, "outbound_probe", rows.map((row) => row.id));
      // The result is normally one of the attempt's artifacts, which come first and so keep their class and drain.
      return rows.map((row) => ({ id: row.id, at: row.createdAt, keys: [...(artifacts.get(row.id) ?? []), ...(row.resultStorageKey ? [key(row.resultStorageKey, "owner_object")] : [])] }));
    },
    remove: (tx, ids) => tx.outboundProbe.deleteMany({ where: { id: { in: ids } } }),
  },
  /** A delivery names its body and its receipt artifacts. The row stays until all are confirmed. */
  deliveries: {
    async select(tx, workspace, after, take) {
      const rows = await tx.outboundDelivery.findMany({ where: { workspaceId: workspace.id, status: { in: TERMINAL_JOBS }, ...afterWhere(after) }, orderBy: order, take, select: { id: true, createdAt: true, bodyStorageKey: true } });
      const artifacts = await attemptArtifacts(tx, "outbound_delivery", rows.map((row) => row.id));
      return rows.map((row) => ({ id: row.id, at: row.createdAt, keys: [key(row.bodyStorageKey, "notification_body"), ...(artifacts.get(row.id) ?? [])] }));
    },
    remove: (tx, ids) => tx.outboundDelivery.deleteMany({ where: { id: { in: ids } } }),
  },
} satisfies Record<string, KeyedStep>;

const PHASES = ["rows", "uploads", "fonts", "assets", "audio", "validation", "probes", "deliveries", "avatar", "listing"] as const;
type Phase = (typeof PHASES)[number];
type StepResult = { processed: number; next: Position | null; dispatchIds: string[] };

/** One keyed page: run the helper on every key the rows name, and delete only the rows whose every key is confirmed. */
export async function runKeyedClosurePage(tx: Tx, step: KeyedStep, workspace: ClosedWorkspace, after: Position | null, ports: ClosureKeyHelperPorts = defaultPorts): Promise<StepResult & { removed: string[] }> {
  const rows = await step.select(tx, workspace, after, CLOSURE_INVENTORY_ROWS_PER_PAGE + 1);
  const selected = rows.slice(0, CLOSURE_INVENTORY_ROWS_PER_PAGE);
  const outcomes = await ensureClosureKeys(tx, selected.flatMap((row) => row.keys), ports);
  const removed = rowsWithEveryKeyConfirmed(selected, outcomes).map((row) => row.id);
  if (removed.length) await step.remove(tx, removed);
  const last = selected.at(-1);
  return { processed: Math.max(1, selected.length), next: rows.length > CLOSURE_INVENTORY_ROWS_PER_PAGE && last ? { at: last.at, id: last.id } : null, dispatchIds: [], removed };
}

async function runStep(tx: Tx, phase: Exclude<Phase, "listing">, workspace: ClosedWorkspace, after: Position | null): Promise<StepResult> {
  if (phase === "rows") {
    await deletePlainRows(tx, workspace);
    return { processed: 1, next: null, dispatchIds: [] };
  }
  if (phase === "avatar") {
    if (!workspace.avatarStorageKey) return { processed: 1, next: null, dispatchIds: [] };
    const outcome = (await ensureClosureKeys(tx, [key(workspace.avatarStorageKey, "owner_object")])).get(workspace.avatarStorageKey);
    // The column is cleared only after storage confirmed the delete, so it stays the link to the key until then.
    if (outcome === "complete") await tx.workspace.update({ where: { id: workspace.id }, data: { avatarStorageKey: null } });
    return { processed: 1, next: null, dispatchIds: [] };
  }
  return runKeyedClosurePage(tx, keyedSteps[phase], workspace, after);
}

// ---------------------------------------------------------------------------------------------------------------
// Durable driver: `wc1.<workspaceId>.<cutoff>.<phase>[.<at>.<id>]`, one per closed Workspace per daily sweep. The
// listing phase is `wc1.<workspaceId>.<cutoff>.listing.<step>`: one listing page per step, its progress in
// `WorkspaceClosureListing`.

/** A row cursor for the row phases, a step number for the listing phase. */
type Slot = Position | number | null;
const hash = (epoch: number, id: string) => createHash("sha256").update(JSON.stringify(["workspace-closure-inventory-v1", epoch, id])).digest("hex");
function identity(workspaceId: string, cutoff: Date, phase: Phase, slot: Slot) {
  const suffix = typeof slot === "number" ? `.${slot}` : slot ? `.${slot.at.getTime()}.${slot.id.replaceAll("-", "")}` : "";
  return `wc1.${workspaceId}.${cutoff.getTime()}.${phase}${suffix}`;
}
function parse(id: string) {
  const m = /^wc1\.([a-f0-9-]{36})\.(0|[1-9][0-9]{0,12})\.([a-z]+)(?:\.(0|[1-9][0-9]{0,12})(?:\.([a-f0-9]{32}))?)?$/.exec(id);
  if (!m || !(PHASES as readonly string[]).includes(m[3]!)) throw Error("workspace_closure_reference_invalid");
  const phase = m[3] as Phase, hex = m[5];
  const after = hex ? { at: new Date(Number(m[4])), id: `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` } : null;
  const step = phase === "listing" && m[4] && !hex ? Number(m[4]) : null;
  const page = { workspaceId: m[1]!, cutoff: new Date(Number(m[2])), phase, after, step };
  // The exact round trip rejects a listing subject without a step and a row subject with one.
  if (identity(page.workspaceId, page.cutoff, page.phase, phase === "listing" ? (step ?? -1) : after) !== id) throw Error("workspace_closure_reference_invalid");
  return page;
}
async function append(tx: Tx, epoch: number, workspaceId: string, cutoff: Date, phase: Phase, slot: Slot) {
  const id = identity(workspaceId, cutoff, phase, slot);
  return (await appendExecutionDispatch(tx, { kind: "maintenance", subject: { kind: "maintenance", id }, generation: 1, deploymentEpoch: epoch, inputHash: hash(epoch, id), dueAt: cutoff })).reference;
}

/**
 * Takes the Workspace usage lock and the Workspace row `FOR UPDATE`, as the closure does, and returns the Workspace
 * when its inventory may run: still `closed` with a deleted owner, not yet completed, `closedAt` at least two hours
 * before the sweep, and no Project left (nothing references what is left once the Projects are gone).
 */
async function lockClosedWorkspace(tx: Tx, workspaceId: string, cutoff: Date): Promise<ClosedWorkspace | null> {
  const row = await lockWorkspaceForClosure(tx, workspaceId);
  if (!row || row.status !== "closed" || !row.deletedAt) return null;
  const workspace = await tx.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { id: true, personalOwnerUserId: true, avatarStorageKey: true, closedAt: true, closureCompletedAt: true } });
  if (workspace.closureCompletedAt || !closureStorageWorkDue(workspace.closedAt, cutoff)) return null;
  if (await tx.project.findFirst({ where: { workspaceId }, select: { id: true } })) return null;
  return { id: workspace.id, personalOwnerUserId: workspace.personalOwnerUserId, avatarStorageKey: workspace.avatarStorageKey, closedAt: workspace.closedAt! };
}

function cursor(page: MaintenancePage) {
  if (page.after?.tie) throw new Error("maintenance_cursor_invalid");
  return page.after ? Prisma.sql`AND (w."createdAt", w.id) > ((${page.after.at}::timestamp), ${page.after.id}::uuid)` : Prisma.empty;
}

/** Closed Workspaces whose inventory is due: not completed, closed at least two hours before the sweep, no Project. */
export function closureInventorySelection(page: MaintenancePage) {
  return Prisma.sql`SELECT w.id, w."createdAt" AS at FROM "Workspace" w
    WHERE w.status = 'closed' AND w."closureCompletedAt" IS NULL AND w."closedAt" <= (${new Date(page.cutoff.getTime() - CLOSURE_STORAGE_DELAY_MS)}::timestamp)
      AND w."createdAt" <= (${page.cutoff}::timestamp) AND NOT EXISTS (SELECT 1 FROM "Project" p WHERE p."workspaceId" = w.id)
      ${cursor(page)}
    ORDER BY w."createdAt", w.id LIMIT ${page.limit + 1}`;
}

/** Daily: starts one inventory run per due closed Workspace. Each run re-reads the inventory from the database and
 * storage; it never works from a snapshot, so a key that appeared since the last run is found. */
export const planClosureInventoryPage: MaintenancePhaseHandler = async (tx, page) => {
  const rows = await tx.$queryRaw<MaintenancePosition[]>(closureInventorySelection(page));
  const selected = rows.slice(0, page.limit);
  const dispatchIds: string[] = [];
  for (const row of selected) dispatchIds.push((await append(tx, page.deploymentEpoch, row.id, page.cutoff, "rows", null)).dispatchId);
  return { processed: selected.length, next: rows.length > page.limit ? selected.at(-1)! : null, dispatchIds };
};

export interface WorkspaceClosureInventoryDependencies {
  database: PrismaClient;
  register(ids: readonly string[]): Promise<void>;
  listing: ClosureListingStorage;
}

export function createWorkspaceClosureInventory(options: WorkspaceClosureInventoryDependencies) {
  async function state(tx: Tx, ref: ExecutionDispatchReference) {
    const current = await readExecutionAdmission(tx), ledger = await readExecutionDispatch(tx, ref.dispatchId);
    if (!ledger || JSON.stringify(ledger.reference) !== JSON.stringify(ref) || ref.kind !== "maintenance" || ref.subject.kind !== "maintenance" ||
      ref.generation !== 1 || hash(ref.deploymentEpoch, ref.subject.id) !== ref.inputHash) throw Error("workspace_closure_reference_invalid");
    const page = parse(ref.subject.id);
    return current.epoch === ref.deploymentEpoch ? page : null;
  }

  /** The run's listing progress, or null when this step is not the one the progress names (another run reset it, or
   * the step already moved it forward). */
  async function currentProgress(tx: Tx, workspaceId: string, page: ReturnType<typeof parse>): Promise<ClosureListingProgress | null> {
    const row = await tx.workspaceClosureListing.findUnique({ where: { workspaceId } });
    if (!row || row.runCutoff.getTime() !== page.cutoff.getTime() || row.step !== page.step) return null;
    return { checking: row.checking, prefixIndex: row.prefixIndex, continuationToken: row.continuationToken, clean: row.clean };
  }

  /** Every prefix listed empty in this run. Completion re-reads every other "Done when" in the same transaction. */
  async function finish(tx: Tx, workspace: ClosedWorkspace) {
    const remaining = [...(await remainingInventory(tx, workspace))];
    // An empty listing is not a confirmed delete: a key whose delete is still retrying (any producer, for example a
    // replaced avatar in storage backoff) has an open obligation and may still exist. Every one under the owner's
    // prefixes must be complete. Open rows are few, and the `completedAt` index finds them.
    const [open] = await tx.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM "MediaCleanupObligation" m
      WHERE m."completedAt" IS NULL AND EXISTS (SELECT 1 FROM unnest(${closureOwnerPrefixes(workspace)}::text[]) AS p(prefix) WHERE starts_with(m."objectKey", p.prefix))`;
    if (open?.n) remaining.push("open_cleanup_obligations");
    const subscription = await tx.workspaceBillingAccount.findUnique({ where: { workspaceId: workspace.id }, select: { cancelAtPeriodEnd: true, providerStatus: true } });
    if (closureInventoryComplete({ remaining, avatarStorageKey: workspace.avatarStorageKey, prefixesEmpty: true, subscription })) {
      await tx.workspace.update({ where: { id: workspace.id }, data: { closureCompletedAt: await databaseNow(tx) } });
      await tx.workspaceClosureListing.deleteMany({ where: { workspaceId: workspace.id } });
      console.warn(JSON.stringify({ level: "info", message: "workspace_closure_completed", workspaceId: workspace.id }));
    } else {
      console.warn(JSON.stringify({ level: "info", message: "workspace_closure_waiting", workspaceId: workspace.id, remaining, prefixesEmpty: true, subscriptionWillNotRenew: subscriptionWillNotRenew(subscription) }));
    }
  }

  /**
   * One listing step: one page of one owner prefix, listed outside any transaction from the durable progress, then
   * one short transaction under the Workspace locks that passes the page's keys to the helper, moves the progress
   * forward and appends the next step. A failed listing ends the run without moving the progress, so it never reads
   * as empty; the next daily run starts from the first page again.
   */
  async function listingStep(ref: ExecutionDispatchReference, page: ReturnType<typeof parse>): Promise<{ kind: "complete" }> {
    const step = page.step;
    if (step === null) throw Error("workspace_closure_reference_invalid");
    const start = await options.database.$transaction(async (tx) => {
      if (!(await state(tx, ref))) return null;
      const workspace = await lockClosedWorkspace(tx, page.workspaceId, page.cutoff);
      const progress = workspace && (await currentProgress(tx, workspace.id, page));
      return workspace && progress ? { workspace, progress } : null;
    });
    if (!start) return { kind: "complete" };
    const prefixes = closureOwnerPrefixes(start.workspace), prefix = prefixes[start.progress.prefixIndex];
    if (!prefix) throw Error("workspace_closure_listing_progress_invalid");
    // Completion never trusts the walk: the check is a separate call per prefix from its first key.
    const listed = start.progress.checking
      ? await listOnce(options.listing, prefix, null, 1)
      : await listOnce(options.listing, prefix, start.progress.continuationToken, CLOSURE_LISTING_PAGE_KEYS);
    if (!listed.ok) {
      console.warn(JSON.stringify({ level: "info", message: "workspace_closure_waiting", workspaceId: page.workspaceId, reason: "listing_failed", prefix }));
      return { kind: "complete" };
    }
    const outcome = await options.database.$transaction(async (tx) => {
      if (!(await state(tx, ref))) return { dispatchIds: [] };
      return executeExecutionPage(tx, ref, "maintenance-page", async () => {
        const locked = await lockClosedWorkspace(tx, page.workspaceId, page.cutoff);
        const progress = locked && (await currentProgress(tx, locked.id, page));
        if (!locked || !progress) return { kind: "complete", processed: 1, dispatchIds: [] };
        let alreadyDeleted = false;
        if (!progress.checking && listed.keys.length) {
          const outcomes = await ensureClosureKeys(tx, listed.keys.map((objectKey) => ({ objectKey, cleanupClass: "owner_object" as const })));
          // A completed obligation is never reopened, so an object listed after its delete was confirmed stays until
          // an operator deletes it by hand. The Workspace does not finish while it is there.
          const reappeared = listed.keys.filter((objectKey) => outcomes.get(objectKey) === "complete");
          if (reappeared.length) {
            alreadyDeleted = true;
            console.warn(JSON.stringify({ level: "warn", message: "workspace_closure_listed_key_already_deleted", workspaceId: locked.id, prefix, count: reappeared.length, objectKeys: reappeared.slice(0, 10) }));
          }
        }
        const advance = advanceClosureListing(progress, listed, prefixes.length, alreadyDeleted);
        if (advance.kind === "checked") await finish(tx, locked);
        if (advance.kind === "stop") console.warn(JSON.stringify({ level: "info", message: "workspace_closure_waiting", workspaceId: locked.id, reason: advance.reason, prefix }));
        let continuation: string | null = null;
        if (advance.kind === "next") {
          await tx.workspaceClosureListing.update({ where: { workspaceId: locked.id }, data: { ...advance.progress, step: step + 1 } });
          continuation = (await append(tx, ref.deploymentEpoch, locked.id, page.cutoff, "listing", step + 1)).dispatchId;
        }
        // A page can wake or admit up to a page of obligations; the hourly dispatch recovery registers the rest.
        const wakes = [...new Set(takeExecutionDispatchIds(tx))].filter((id) => id !== continuation);
        return { kind: continuation ? "continue" : "complete", processed: 1, dispatchIds: (continuation ? [continuation, ...wakes] : wakes).slice(0, MAX_PAGE_DISPATCH_IDS) };
      });
    });
    await options.register(outcome.dispatchIds);
    return { kind: "complete" };
  }

  return {
    async run(value: ExecutionDispatchReference): Promise<{ kind: "complete" }> {
      const ref = executionDispatchReferenceSchema.parse(value);
      const initial = await options.database.$transaction(async (tx) => {
        const page = await state(tx, ref);
        return page ? { page, receipt: await readExecutionPageReceipt(tx, ref, "maintenance-page") } : null;
      });
      if (!initial) return { kind: "complete" };
      if (initial.receipt) {
        await options.register(initial.receipt.dispatchIds);
        return { kind: "complete" };
      }
      if (initial.page.phase === "listing") return listingStep(ref, initial.page);
      const result = await options.database.$transaction(async (tx) => {
        const page = await state(tx, ref);
        if (!page || page.phase === "listing") return { dispatchIds: [] };
        const phase = page.phase;
        return executeExecutionPage(tx, ref, "maintenance-page", async () => {
          const workspace = await lockClosedWorkspace(tx, page.workspaceId, page.cutoff);
          if (!workspace) return { kind: "complete", processed: 1, dispatchIds: [] };
          const work = await runStep(tx, phase, workspace, page.after);
          const next = work.next ? phase : PHASES[PHASES.indexOf(phase) + 1]!;
          // The listing starts from the first page of the first prefix on every run.
          if (next === "listing") {
            const progress = { runCutoff: page.cutoff, step: 0, ...CLOSURE_LISTING_START };
            await tx.workspaceClosureListing.upsert({ where: { workspaceId: workspace.id }, create: { workspaceId: workspace.id, ...progress }, update: progress });
          }
          const continuation = await append(tx, ref.deploymentEpoch, workspace.id, page.cutoff, next, next === "listing" ? 0 : work.next);
          const wakes = [...new Set([...work.dispatchIds, ...takeExecutionDispatchIds(tx)])].filter((id) => id !== continuation.dispatchId);
          return { kind: "continue", processed: work.processed, dispatchIds: [continuation.dispatchId, ...wakes].slice(0, MAX_PAGE_DISPATCH_IDS) };
        });
      });
      await options.register(result.dispatchIds);
      return { kind: "complete" };
    },
  };
}
