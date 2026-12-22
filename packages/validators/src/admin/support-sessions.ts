import { z } from "zod";
import { adminReasonSchema } from "./audit";
import { adminListQuery, adminPage } from "./list";

/**
 * "Log in as a user", view only. The dashboard starts a session and opens the
 * web app with its token; every API request from that tab names it in one
 * header. The API decides what it may read. Client-safe.
 */
export const SUPPORT_SESSION_MINUTES = 30;
export const SUPPORT_SESSION_HEADER = "X-Support-Session";
/** The web page that takes the token from its fragment. */
export const SUPPORT_SESSION_PAGE = "/support";

const TOKEN = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.[A-Za-z0-9_-]{43}$/;

/**
 * The session a token names, or null when it is not shaped like one. The ID is
 * not a secret and says nothing about whether the session is live.
 */
export function supportSessionIdOf(token: string): string | null {
  return TOKEN.exec(token)?.[1] ?? null;
}

export const adminStartSupportSessionCommand = z.strictObject({
  workspaceId: z.uuid(),
  /** A member of the Workspace. Left out: its owner. */
  userId: z.uuid().optional(),
  reason: adminReasonSchema,
});
export type AdminStartSupportSessionCommand = z.infer<typeof adminStartSupportSessionCommand>;

export const adminEndSupportSessionCommand = z.strictObject({ reason: adminReasonSchema });
export type AdminEndSupportSessionCommand = z.infer<typeof adminEndSupportSessionCommand>;

/** Live sessions only: ended and expired ones are read in the audit log. */
export const adminSupportSessionsListQuery = adminListQuery({
  filters: { workspaceId: z.uuid(), userId: z.uuid() },
  sorts: ["createdAt"],
  defaultSort: "createdAt:desc",
});
export type AdminSupportSessionsListQuery = z.output<typeof adminSupportSessionsListQuery>;

export const adminSupportSessionRowSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  workspaceName: z.string(),
  targetUserId: z.string(),
  targetEmail: z.string().nullable(),
  staffUserId: z.string(),
  staffEmail: z.string().nullable(),
  reason: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
});
export type AdminSupportSessionRow = z.infer<typeof adminSupportSessionRowSchema>;
export const adminSupportSessionPageSchema = adminPage(adminSupportSessionRowSchema);

/** The token is answered once. A replay of the same start carries none. */
export const adminStartedSupportSessionSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  targetUserId: z.string(),
  expiresAt: z.string(),
  token: z.string().optional(),
});
export type AdminStartedSupportSession = z.infer<typeof adminStartedSupportSessionSchema>;

export const adminEndedSupportSessionSchema = z.object({ id: z.string(), endedAt: z.string() });
export type AdminEndedSupportSession = z.infer<typeof adminEndedSupportSessionSchema>;
