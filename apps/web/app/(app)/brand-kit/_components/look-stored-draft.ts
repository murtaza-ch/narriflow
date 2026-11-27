import { brandTitleSchema, captionPresetSchema, type BrandTemplateSummary } from "@narriflow/validators";
import { type DraftStorage, removeDraftItem, sessionDraftStorage as sessionStore, writeDraftItem } from "../../_shared/session-draft-storage";
import { isLookDraftDirty, lookInputOf, type LookDraft, type LookInput } from "./look-draft";

/**
 * The studio's unsaved look kept in session storage (`session-draft-storage.ts`).
 * One draft per brand, as the studio edits one look at a time.
 */
interface StoredLookDraft {
  templateId: string | null;
  /** The saved look's `updatedAt` the draft was made on; null for a new look. */
  savedAt: string | null;
  input: LookInput;
}

export function lookDraftKey(workspaceId: string, profileId: string): string {
  return `narriflow:look-draft:${workspaceId}:${profileId}`;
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

/**
 * The stored draft, when it still applies: a new look, or an edit of a look
 * this brand still has, unchanged since the draft was made. A draft of a look
 * saved again since (here or elsewhere) is dropped, so it can't undo that save.
 */
export function readLookDraft(
  key: string,
  looks: readonly BrandTemplateSummary[],
  storage: DraftStorage | null = sessionStore(),
): LookDraft | null {
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Partial<StoredLookDraft>;
    let draft: LookDraft | null = null;
    if (isLookInput(stored.input)) {
      if (stored.templateId === null) draft = { templateId: null, saved: null, input: stored.input };
      else {
        const look = looks.find((item) => item.id === stored.templateId);
        if (look && look.updatedAt === stored.savedAt) draft = { templateId: look.id, saved: lookInputOf(look), input: stored.input };
      }
    }
    if (!draft || !isLookDraftDirty(draft)) {
      storage?.removeItem(key);
      return null;
    }
    return draft;
  } catch {
    return null;
  }
}

export function writeLookDraft(
  key: string,
  draft: LookDraft,
  looks: readonly BrandTemplateSummary[],
  storage: DraftStorage | null = sessionStore(),
) {
  const savedAt = draft.templateId ? (looks.find((look) => look.id === draft.templateId)?.updatedAt ?? null) : null;
  writeDraftItem(key, { templateId: draft.templateId, savedAt, input: draft.input } satisfies StoredLookDraft, storage);
}

export function clearLookDraft(key: string, storage: DraftStorage | null = sessionStore()) {
  removeDraftItem(key, storage);
}
