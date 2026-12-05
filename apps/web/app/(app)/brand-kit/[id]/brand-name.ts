/**
 * The name field's commit rules. `latest` is the name the brand will have once
 * what is saving lands: the name being saved, or the saved name when nothing is.
 */

/** The name a commit (Enter, leaving the field) should save, or null when it would only repeat `latest` or is empty. */
export function nameToSave(draft: string, latest: string): string | null {
  const next = draft.trim();
  return next && next !== latest ? next : null;
}

/**
 * The field after the saved name changes (a save landed, or another session
 * renamed the brand): it follows the new name unless it holds an edit of its own.
 */
export function draftAfterSavedName(draft: string, previous: string, saving: string | null, next: string): string {
  const shown = draft.trim();
  return shown === previous || shown === saving || shown === next ? next : draft;
}
