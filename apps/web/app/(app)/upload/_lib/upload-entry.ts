import { createContext, useCallback, useContext, useState } from "react";

/** Which import the page shows: its `?project=` (null for a fresh one), how many
 * imports it has opened, and the project its own Commit just wrote into the link. */
export interface EntryState {
  projectId: string | null;
  generation: number;
  committed: string | null;
}

/** The page reads its link once, so a link naming another import opens it anew
 * (a failed import's "Upload video instead", Back to a draft). Commit's own
 * rewrite to its project keeps the page; leaving that project ends the exception. */
export function nextEntry(state: EntryState, projectId: string | null): EntryState {
  if (state.projectId === projectId) return state;
  if (projectId !== null && projectId === state.committed) return { ...state, projectId };
  return { projectId, generation: state.generation + 1, committed: null };
}

const MarkCommittedContext = createContext<(projectId: string) => void>(() => {});
export const MarkCommittedEntry = MarkCommittedContext.Provider;

/** Commit calls this with its project before it rewrites the link. */
export function useMarkCommittedEntry(): (projectId: string) => void {
  return useContext(MarkCommittedContext);
}

/** The page's import for `projectId`; other query parameters never open a new one. */
export function useEntryGeneration(projectId: string | null): { generation: number; markCommitted: (projectId: string) => void } {
  const [state, setState] = useState<EntryState>({ projectId, generation: 0, committed: null });
  const next = nextEntry(state, projectId);
  if (next !== state) setState(next);
  const markCommitted = useCallback((committed: string) => setState((current) => ({ ...current, committed })), []);
  return { generation: next.generation, markCommitted };
}
