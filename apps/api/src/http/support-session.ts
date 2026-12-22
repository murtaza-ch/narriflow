import {
  resolveStaffActor,
  type StaffAllowlist,
  type StaffDirectory,
  type SupportSessionDirectory,
  type SupportSessionRecord,
  type VerifiedClerkIdentity,
} from "@narriflow/auth";
import { hashSupportToken } from "@narriflow/services/admin/support-sessions";
import { presignDownloadUrl } from "@narriflow/services/r2-storage";
import { staffCan } from "@narriflow/validators/admin/permissions";
import { supportSessionIdOf } from "@narriflow/validators/admin/support-sessions";
import { API_PLATFORM_ERROR_CODES } from "@narriflow/validators/api/errors";
import { AuthenticatedRequestFailure, type SupportSessionScope } from "./request-policy";

/** Everything a support session may not do answers this. */
export function supportSessionViewOnly(method: string): AuthenticatedRequestFailure {
  return new AuthenticatedRequestFailure({
    code: API_PLATFORM_ERROR_CODES.supportSessionViewOnly,
    category: "authorization",
    status: 403,
    message:
      method === "GET" || method === "HEAD"
        ? "Not available in a support session."
        : "This support session can only view. Changes are turned off.",
  });
}

/** One answer for every reason a session does not open, so it says nothing about which. */
export function supportSessionEnded(): AuthenticatedRequestFailure {
  return new AuthenticatedRequestFailure({
    code: API_PLATFORM_ERROR_CODES.supportSessionEnded,
    category: "authorization",
    status: 403,
    message: "This support session has ended. Start a new one from the dashboard.",
  });
}

/**
 * Whom a support token lets this caller view right now, or null. Every
 * fact is read for this request: the caller is the staff member who started the
 * session and still holds the permission, the session is live, and the person
 * viewed is still an active member of a Workspace that is open. They are read
 * as a viewer, whatever their own role is.
 */
export async function resolveSupportActor(input: {
  token: string;
  identity: VerifiedClerkIdentity;
  allowlist: StaffAllowlist;
  staffDirectory: StaffDirectory;
  sessions: SupportSessionDirectory;
  now: Date;
}): Promise<(NonNullable<SupportSessionRecord["member"]> & { supportSession: SupportSessionScope }) | null> {
  if (!supportSessionIdOf(input.token)) return null;
  const staff = await resolveStaffActor(input.identity, {
    allowlist: input.allowlist,
    directory: input.staffDirectory,
    // Whoever started a session already has an account; this path creates none.
    provision: async () => undefined,
  });
  if (!staff || !staffCan(staff.role, "support_session.start")) return null;
  const session = await input.sessions.read(hashSupportToken(input.token));
  if (!session || session.staffUserId !== staff.userId) return null;
  if (session.endedAt || session.expiresAt <= input.now) return null;
  if (session.workspaceStatus === "closed" || session.workspaceStatus === "suspended") return null;
  const member = session.member;
  if (!member || member.user.deletedAt || member.user.suspendedAt) return null;
  return {
    ...member,
    context: { ...member.context, role: "viewer" },
    supportSession: {
      id: session.id,
      staff: { userId: staff.userId, email: staff.email, role: staff.role },
      expiresAt: session.expiresAt,
    },
  };
}

/** Finished files a customer downloads. A support session gets no link to one. */
const DOWNLOAD_ONLY_KEY = /^projects\/[^/]+\/(exports|export-bundles)\//;
/** Uploaded library files. A support session sees their thumbnails and details, never the file itself. */
const LIBRARY_ORIGINAL_KEY =
  /^(workspaces\/[^/]+\/(visual-assets|audio-assets|brand-fonts)|(visual-assets|brand-fonts)\/[^/]+)\/[^/]+$/;
const R2_HOST = ".r2.cloudflarestorage.com";

/** The key a signed R2 URL reads, or null when it is not one. */
function signedObjectKey(url: URL): string | null {
  if (!url.hostname.endsWith(R2_HOST)) return null;
  const parts = url.pathname.slice(1).split("/");
  // `account.r2…/bucket/key` names the bucket in the path, `bucket.account.r2…/key` in the host.
  if (url.hostname.slice(0, -R2_HOST.length).split(".").length === 1) parts.shift();
  return decodeURIComponent(parts.join("/")) || null;
}

/** The same object, inline, gone by the time the session ends. Null: no link at all. */
async function shortened(value: string, endsAt: Date | undefined): Promise<string | null> {
  try {
    const url = new URL(value);
    const key = signedObjectKey(url);
    const granted = Number(url.searchParams.get("X-Amz-Expires"));
    if (!endsAt || !key || DOWNLOAD_ONLY_KEY.test(key) || LIBRARY_ORIGINAL_KEY.test(key) || !(granted >= 1)) return null;
    const cacheControl = url.searchParams.get("response-cache-control");
    return await presignDownloadUrl({ key, expiresIn: granted, notAfter: endsAt, ...(cacheControl ? { cacheControl } : {}) });
  } catch {
    return null;
  }
}

/**
 * One rule for every field of every answer, so a route added later is covered
 * too. Fields keep their type, so the web app reads them as usual.
 */
async function withheld(value: unknown, field: string, endsAt: Date | undefined): Promise<unknown> {
  if (typeof value === "string") {
    // The source a customer pasted may be a private link.
    if (field === "sourceMediaUrl" || field === "sourceUrl") return "";
    if (field === "sourceInput") return null;
    // Still truthy: pages ask only whether a file exists.
    if (/storageKeys?$/i.test(field)) return value && "hidden";
    if (value.startsWith("r2://")) return "";
    return value.includes("X-Amz-Signature") ? shortened(value, endsAt) : value;
  }
  if (Array.isArray(value)) {
    // What this member may do with a post. A viewer may do nothing, and some services still read the member's own role.
    if (field === "allowedActions") return [];
    return Promise.all(value.map((item) => withheld(item, field, endsAt)));
  }
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    await Promise.all(
      Object.entries(value).map(async ([name, item]) => [name, await withheld(item, name, endsAt)]),
    ),
  );
}

/**
 * What a support session may read of an answer: no source address, no storage
 * key, no download, and no signed link that outlives the session. Null: a
 * successful answer that is not JSON cannot be checked, so it must be refused.
 */
export async function supportSessionResponse(
  response: Response,
  endsAt: Date | undefined,
): Promise<Response | null> {
  if (response.status === 204) return response;
  if (!response.headers.get("content-type")?.includes("application/json")) {
    return response.status >= 400 ? response : null;
  }
  const body = await withheld(await response.json(), "", endsAt);
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return new Response(JSON.stringify(body), { status: response.status, headers });
}
