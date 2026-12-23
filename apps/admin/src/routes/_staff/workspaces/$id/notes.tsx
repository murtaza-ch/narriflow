import { adminNotesListQuery } from "@narriflow/validators/admin/notes";
import { createFileRoute } from "@tanstack/react-router";
import { NotesPanel } from "../../../../features/notes/notes-panel";
import { listSearch } from "../../../../lib/search";

export const Route = createFileRoute("/_staff/workspaces/$id/notes")({
  validateSearch: listSearch(adminNotesListQuery),
  component: NotesTab,
});

function NotesTab() {
  return <NotesPanel subject={{ targetType: "workspace", targetId: Route.useParams().id }} tags />;
}
