import { Stack } from "@chakra-ui/react";
import { adminNotesListQuery } from "@narriflow/validators/admin/notes";
import { createFileRoute } from "@tanstack/react-router";
import { NotesPanel } from "../../../../features/notes/notes-panel";
import { TagsPanel } from "../../../../features/notes/tags-panel";
import { listSearch } from "../../../../lib/search";

export const Route = createFileRoute("/_staff/workspaces/$id/notes")({
  validateSearch: listSearch(adminNotesListQuery),
  component: NotesTab,
});

function NotesTab() {
  const subject = { targetType: "workspace", targetId: Route.useParams().id } as const;
  return (
    <Stack gap="4">
      <TagsPanel subject={subject} />
      <NotesPanel subject={subject} />
    </Stack>
  );
}
