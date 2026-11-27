/**
 * Where editors keep an unsaved draft: this tab's session storage, so browser
 * Back, a Workspace switch or a crash doesn't lose it. A per-viewer
 * convenience: storage may be missing or throw, and every editor works the
 * same without it. Each editor decides what a stored draft must match.
 */
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function sessionDraftStorage(): DraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function writeDraftItem(key: string, value: unknown, storage: DraftStorage | null) {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch {
    // Full or blocked storage only loses the convenience.
  }
}

export function removeDraftItem(key: string, storage: DraftStorage | null) {
  try {
    storage?.removeItem(key);
  } catch {
    // Nothing to clear.
  }
}
