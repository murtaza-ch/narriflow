import { adminNotesListQuery } from "@narriflow/validators/admin/notes";
import { createFileRoute } from "@tanstack/react-router";
import { NotesPanel } from "../../../../features/notes/notes-panel";
import { listSearch } from "../../../../lib/search";

export const Route = createFileRoute("/_staff/users/$id/notes")({
  validateSearch: listSearch(adminNotesListQuery),
  component: NotesTab,
});

function NotesTab() {
  return <NotesPanel subject={{ targetType: "user", targetId: Route.useParams().id }} tags />;
}
