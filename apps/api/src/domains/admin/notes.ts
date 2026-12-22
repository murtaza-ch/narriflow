import { createRouteApp } from "../../http/admission";
import type { AdmissionTable } from "../platform/admission-table";

export const notesAdmission = {} as const satisfies AdmissionTable;

/** Services the notes routes call. `notes-runtime.ts` supplies the production instances. */
export type NotesRouteDeps = Record<never, never>;

export function createNotesRoutes(_deps: NotesRouteDeps) {
  return createRouteApp(notesAdmission);
}

export type NotesRoutes = ReturnType<typeof createNotesRoutes>;
