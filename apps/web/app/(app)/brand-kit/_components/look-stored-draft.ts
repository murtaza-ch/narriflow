import type { CreateBrandTemplateInput } from "@narriflow/api-client/brand";
import { brandTemplateCreateSchema, brandTitleSchema, captionPresetSchema, type BrandTemplateSummary } from "@narriflow/validators";
import { isLookDraftDirty, lookInputOf, type LookDraft, type LookInput } from "./look-draft";

/**
 * A create already sent for the draft, kept with it: a retry after a lost
 * response sends this exact body under this key, so the server replays the
 * accepted create instead of making a second look, even after a reload.
 */
export interface PendingLookCreate {
  /** Which draft the create was sent for (its look and contents). */
  fingerprint: string;
  body: CreateBrandTemplateInput;
  key: string;
}

export interface RestoredLook {
  draft: LookDraft;
  pendingCreate: PendingLookCreate | null;
}

/**
 * The studio's unsaved look kept in this tab's session storage, so browser
 * Back, a Workspace switch or a crash doesn't lose it. A per-viewer
 * convenience: storage may be missing or throw, and the studio works the same
 * without it. One draft per brand, as the studio edits one look at a time.
 */
interface StoredLookDraft {
  templateId: string | null;
  /** The saved look's `revision` the draft was made from; null for a new look. */
  savedRevision: number | null;
  input: LookInput;
  pendingCreate?: PendingLookCreate | null;
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function lookDraftKey(workspaceId: string, profileId: string): string {
  return `narriflow:look-draft:${workspaceId}:${profileId}`;
}

function sessionStore(): DraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function isLookInput(value: unknown): value is LookInput {
  if (!value || typeof value !== "object") return false;
  const input = value as Record<string, unknown>;
  return (
    typeof input.name === "string" &&
    typeof input.primaryColor === "string" &&
    typeof input.secondaryColor === "string" &&
    captionPresetSchema.safeParse(input.captionPreset).success &&
    brandTitleSchema.nullable().safeParse(input.title).success
  );
}

function pendingCreateOf(value: unknown): PendingLookCreate | null {
  if (!value || typeof value !== "object") return null;
  const pending = value as Record<string, unknown>;
  return typeof pending.fingerprint === "string" && typeof pending.key === "string" && brandTemplateCreateSchema.safeParse(pending.body).success
    ? { fingerprint: pending.fingerprint, key: pending.key, body: pending.body as CreateBrandTemplateInput }
    : null;
}

/**
 * The stored draft, when it still applies: a new look, or an edit of a look
 * this brand still has, unchanged since the draft was made. A draft of a look
 * saved again since (here or elsewhere) is dropped, so it can't undo that save.
 */
export function readLookDraft(
  key: string,
  looks: readonly BrandTemplateSummary[],
  storage: DraftStorage | null = sessionStore(),
): RestoredLook | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Partial<StoredLookDraft>;
    let draft: LookDraft | null = null;
    if (isLookInput(stored.input)) {
      if (stored.templateId === null) draft = { templateId: null, saved: null, savedRevision: null, input: stored.input };
      else {
        // The look as this tab has it may be a stale cache: saving still names
        // the draft's revision, and the server refuses it if the look moved on.
        const look = looks.find((item) => item.id === stored.templateId);
        if (look && look.revision === stored.savedRevision) draft = { templateId: look.id, saved: lookInputOf(look), savedRevision: look.revision, input: stored.input };
      }
    }
    if (!draft || !isLookDraftDirty(draft)) {
      storage?.removeItem(key);
      return null;
    }
    return { draft, pendingCreate: pendingCreateOf(stored.pendingCreate) };
  } catch {
    return null;
  }
}

/** Stores the draft stamped with the revision it was made from (never a later refetch's), and its sent create. */
export function writeLookDraft(
  key: string,
  draft: LookDraft,
  pendingCreate: PendingLookCreate | null,
  storage: DraftStorage | null = sessionStore(),
) {
  try {
    storage?.setItem(key, JSON.stringify({ templateId: draft.templateId, savedRevision: draft.savedRevision, input: draft.input, pendingCreate } satisfies StoredLookDraft));
  } catch {
    // Full or blocked storage only loses the convenience.
  }
}

export function clearLookDraft(key: string, storage: DraftStorage | null = sessionStore()) {
  try {
    storage?.removeItem(key);
  } catch {
    // Nothing to clear.
  }
}
