import { type DraftStorage, removeDraftItem, sessionDraftStorage as sessionStore, writeDraftItem } from "../_shared/session-draft-storage";
import { speechCleanupSettingsSchema } from "@narriflow/validators";
import type { RecipeDraft } from "./recipe-form";

/** An unsaved Recipe draft kept in session storage (`session-draft-storage.ts`). */
export interface StoredDraft {
  draft: RecipeDraft;
  /** The saved Recipe's revision the draft was made on; null for a new Recipe. */
  revision: number | null;
}

/** Which draft: the Workspace, then the Recipe id, or `new` and the starter (`blank` for none). */
export function storedDraftKey(workspaceId: string, target: { recipeId: string } | { starterId: string | null }): string {
  const recipe = "recipeId" in target ? target.recipeId : `new:${target.starterId ?? "blank"}`;
  return `narriflow:recipe-draft:${workspaceId}:${recipe}`;
}

/** Same fields with the same kinds of value as the draft the editor opened, or it is not one we wrote.
 * A nullable value can be null on either side (No brand, the Recipe's own export format):
 * that is an edit, so only a group of fields that turned null fails the check. */
function sameShape(value: unknown, like: unknown): boolean {
  if (like === null) return true;
  if (value === null) return typeof like !== "object" || Array.isArray(like);
  if (Array.isArray(like)) return Array.isArray(value);
  if (typeof like !== "object") return typeof value === typeof like;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const likeKeys = Object.keys(like);
  const valueKeys = Object.keys(value);
  if (likeKeys.length !== valueKeys.length) return false;
  return likeKeys.every((key) => key in value && sameShape((value as Record<string, unknown>)[key], (like as Record<string, unknown>)[key]));
}

/**
 * The stored draft for `key`, when it was made on this `revision` and differs
 * from `opened`. A draft made on an older revision is dropped: restoring it
 * over someone else's newer save would undo their change.
 */
export function readStoredDraft(key: string, revision: number | null, opened: RecipeDraft, storage: DraftStorage | null = sessionStore()): RecipeDraft | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Partial<StoredDraft>;
    // Speech cleanup's fields depend on its mode, so it is checked by its schema, not by shape.
    const { speechCleanup, ...rest } = (stored.draft ?? {}) as Partial<RecipeDraft>;
    const { speechCleanup: _opened, ...openedRest } = opened;
    if (stored.revision !== revision || !sameShape(rest, openedRest) || !speechCleanupSettingsSchema.safeParse(speechCleanup).success || speechCleanup === undefined) {
      storage?.removeItem(key);
      return null;
    }
    const draft = stored.draft as RecipeDraft;
    return JSON.stringify(draft) === JSON.stringify(opened) ? null : draft;
  } catch {
    return null;
  }
}

export function writeStoredDraft(key: string, value: StoredDraft, storage: DraftStorage | null = sessionStore()) {
  writeDraftItem(key, value, storage);
}

export function clearStoredDraft(key: string, storage: DraftStorage | null = sessionStore()) {
  removeDraftItem(key, storage);
}
