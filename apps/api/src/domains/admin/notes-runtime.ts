import { adminActions } from "@narriflow/services/admin/admin-action-runtime";
import { createAdminNotes } from "@narriflow/services/admin/notes";
import type { ApiConfig } from "../../config";
import type { NotesRouteDeps } from "./notes";

export function createNotesRouteDeps(_config: ApiConfig): NotesRouteDeps {
  return { notes: createAdminNotes({ actions: adminActions }) };
}
