import type { RecipeDraft } from "./recipe-form";

/**
 * An unsaved Recipe draft kept in this tab's session storage, so browser Back,
 * a Workspace switch or a crash doesn't lose it. A per-viewer convenience:
 * storage may be missing or throw, and the editor works the same without it.
 */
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

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function sessionStore(): DraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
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
    if (stored.revision !== revision || !sameShape(stored.draft, opened)) {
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
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Full or blocked storage only loses the convenience.
  }
}

export function clearStoredDraft(key: string, storage: DraftStorage | null = sessionStore()) {
  try {
    storage?.removeItem(key);
  } catch {
    // Nothing to clear.
  }
}
