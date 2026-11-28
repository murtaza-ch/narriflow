import type { DraftFinishing } from "@narriflow/validators";
import type { FinalizeSetupResult, LinkResumeData } from "@narriflow/validators/api/ingest";
import { type AppliedRecipe, resumedRecipeForm, type UploadRecipeFormState } from "./upload-recipe-form";

type ServerDraft = Pick<LinkResumeData, "contentPack" | "languageCode" | "finishing" | "draftVersion" | "committed" | "ingestStatus">;

/**
 * The committed settings a resumed import shows read-only: set once Finalize
 * committed them and the start was refused, so Try again starts them as they
 * are. Null while the settings are still a draft.
 */
export function committedSetup(draft: ServerDraft): FinalizeSetupResult | null {
  if (!draft.committed) return null;
  return {
    started: false,
    ingestStatus: draft.ingestStatus,
    committed: { contentPack: draft.contentPack, languageCode: draft.languageCode, finishing: draft.finishing },
    finishing: draft.committed.finishing,
  };
}

/**
 * Everything Configure shows from the server's draft, which a tab adopts when
 * its save was refused as stale (another tab saved first): the form, the
 * Finishing switch, the version the next save is made against, and the
 * committed settings when another tab already finalized. This tab's own
 * unsaved changes are dropped; the Recipe it applied stays.
 */
export function adoptedDraft(
  draft: ServerDraft,
  kept: { applied: AppliedRecipe | null; brandProfileId: string | null; brandTemplateId?: string | null },
): { form: UploadRecipeFormState; finishing: DraftFinishing | null; version: number; committed: FinalizeSetupResult | null } {
  return { form: resumedRecipeForm(draft, kept), finishing: draft.finishing, version: draft.draftVersion, committed: committedSetup(draft) };
}

/**
 * The server-draft reads a tab makes after a stale save or finalize. Only the
 * latest read may be adopted, and only when its draft is newer than the
 * version this tab knows: a delayed answer never undoes a change made since.
 */
export function createServerDraftReads(knownVersion: () => number) {
  let latest = 0;
  return {
    /** Starts a read; the check says whether a draft at `version` may still be adopted. */
    begin() {
      const read = ++latest;
      return (version: number) => read === latest && version > knownVersion();
    },
  };
}
