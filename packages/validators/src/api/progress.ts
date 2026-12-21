import { z } from "zod";
import { workflowStageUpdatedEventSchema } from "../workflow";

export { boundedProgressChanges, type ProgressChange, type WorkflowStageUpdatedEvent, PROGRESS_CHANGES_MAX, progressChangeSchema, progressChangesSchema, workflowStageUpdatedEventSchema } from "../workflow";

/**
 * The control event sent at most once, immediately before the server closes a
 * stream whose access ended (session expiry, removed membership, restriction,
 * Project gone). `error` is the stable failure code; nothing else is exposed.
 */
export const progressRevokedControlSchema = z.object({
  error: z.string().min(1).max(120),
  requestId: z.string().min(1).max(120).optional(),
});
export type ProgressRevokedControl = z.infer<typeof progressRevokedControlSchema>;

/** A workflow sequence is a non-negative safe integer; anything else is not a cursor. */
export function normalizeWorkflowSeq(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** `?sinceSeq=`: a malformed, negative or unsafe value replays from the start rather than failing the stream. */
export function parseSinceSeq(value: string | null | undefined): number {
  if (value === null || value === undefined || value === "") return 0;
  return normalizeWorkflowSeq(Number(value)) ?? 0;
}

export const PROGRESS_CONNECT_TICKET_MS = 30_000;
export const PROGRESS_SUBSCRIPTION_MAX_MS = 60_000;
export const PROGRESS_REPLAY_LIMIT = 500;
export const PROGRESS_FRAME_MAX_BYTES = 64 * 1024;

export const progressTicketPayloadSchema = z.strictObject({
  version: z.literal(1),
  actorUserId: z.string().min(1).max(120),
  workspaceId: z.string().min(1).max(120),
  /** The Project scope, or null for the Workspace scope. */
  projectId: z.string().uuid().nullable(),
  origin: z.string().url().max(300),
  audience: z.string().url().max(300),
  nonce: z.string().regex(/^[a-f0-9]{32}$/),
  authorizedAt: z.number().int().safe().nonnegative(),
  ticketExpiresAt: z.number().int().safe().nonnegative(),
  subscriptionExpiresAt: z.number().int().safe().nonnegative(),
}).refine((value) => value.ticketExpiresAt > value.authorizedAt && value.ticketExpiresAt <= value.authorizedAt + PROGRESS_CONNECT_TICKET_MS &&
  value.subscriptionExpiresAt >= value.ticketExpiresAt && value.subscriptionExpiresAt <= value.authorizedAt + PROGRESS_SUBSCRIPTION_MAX_MS);
export type ProgressTicketPayload = z.infer<typeof progressTicketPayloadSchema>;

/** A progress channel: one Project, or (`projectId: null`) the Workspace's Project cards. */
export interface ProgressScope { projectId: string | null; workspaceId: string }
/** The channel's Durable Object name: the Project ID, or `workspace:<id>`. */
export function progressChannelName(scope: ProgressScope): string {
  return scope.projectId ?? `workspace:${scope.workspaceId}`;
}
/** The socket path of a channel; the Workspace's takes its Workspace from the ticket. */
export function progressSocketPath(projectId: string | null): string {
  return projectId === null ? "/api/progress/workspace" : `/api/progress/${projectId}`;
}
export const progressTicketResponseSchema = z.strictObject({
  ticket: z.string().min(1).max(4_096),
  ticketExpiresAt: z.number().int().safe(),
  subscriptionExpiresAt: z.number().int().safe(),
});
export type ProgressTicketResponse = z.infer<typeof progressTicketResponseSchema>;

/**
 * What a Workspace notice names. Each kind is a job whose state lives outside
 * the Project event log; the browser re-reads that job's reads, never more.
 * `project`: a Project moved or was deleted (its id). `publishing`: a Social
 * Post was proposed or settled (its Project). `finishing`: a finishing run
 * ended (its Project). `generated_media`: a generated image job moved (its
 * Project). `clip`: a clip's editor document was saved or a campaign
 * operation changed clips (its Project). A notice never names a delivery,
 * post or other row only its creator may read: every member hears it.
 * `publishing` may name the Workspace instead (a proposal route), which
 * re-reads only the Workspace-wide reads.
 */
export const WORKSPACE_NOTICE_KINDS = ["project", "publishing", "finishing", "generated_media", "clip"] as const;
export const workspaceNoticeSchema = z.strictObject({ kind: z.enum(WORKSPACE_NOTICE_KINDS), id: z.string().uuid() });
export type WorkspaceNotice = z.infer<typeof workspaceNoticeSchema>;

export const progressSocketFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("connected"), projectId: z.string().uuid(), cursor: z.number().int().nonnegative().safe() }),
  z.strictObject({ type: z.literal("event"), event: workflowStageUpdatedEventSchema }),
  z.strictObject({ type: z.literal("revoked"), control: progressRevokedControlSchema }),
  z.strictObject({ type: z.literal("reset"), cursor: z.number().int().nonnegative().safe() }),
  z.strictObject({ type: z.literal("resync") }),
  /** The authorization is older than its 60-second bound and an event is held: send a fresh ticket. */
  z.strictObject({ type: z.literal("renew") }),
  /** Workspace scope: the socket is live. Read a fresh snapshot of the lists now; patches apply on top of it. */
  z.strictObject({ type: z.literal("snapshot") }),
  /** Workspace scope: the latest state of one Project, keyed by its `seq`. No log: a missed patch closes the socket. */
  z.strictObject({ type: z.literal("patch"), event: workflowStageUpdatedEventSchema }),
  /** Workspace scope: a job outside the Project log changed. A hint only: PostgreSQL stays the authority, and a missed notice is caught by the next snapshot. */
  z.strictObject({ type: z.literal("notice"), ...workspaceNoticeSchema.shape }),
]);
export type ProgressSocketFrame = z.infer<typeof progressSocketFrameSchema>;

/** The one message a browser sends over an open progress socket, answering `renew`. */
export const progressSocketRenewalSchema = z.strictObject({ type: z.literal("ticket"), ticket: z.string().min(1).max(4_096) });
export type ProgressSocketRenewal = z.infer<typeof progressSocketRenewalSchema>;
