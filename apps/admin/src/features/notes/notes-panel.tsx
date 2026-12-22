import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { adminNotesOptions } from "@narriflow/api-client/admin/notes";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import { type AdminNote, adminNotesListQuery, type AdminSubject } from "@narriflow/validators/admin/notes";
import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { ToneBadge } from "../../components/tone-badge";
import { useStaffSession } from "../../lib/staff";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { AddNote, DeleteNote, EditNote } from "./note-dialogs";

/** The staff notes of a user or a Workspace: pinned first, then newest first. */
export function NotesPanel({ subject }: { subject: AdminSubject }) {
  const list = useListQuery(adminNotesListQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminNotesOptions(transport, scope, subject, list.query));
  const notes = result.data ? [...result.data.pinned, ...result.data.items] : [];
  const nextCursor = result.data?.nextCursor;

  return (
    <Panel title="Notes" description="Plain text, seen by staff only." actions={<AddNote subject={subject} />}>
      {result.error && !result.data ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : !result.data ? (
        <Bone h="24" w="full" />
      ) : notes.length === 0 ? (
        <Text fontSize="13px" color="fg.muted">
          No notes yet.
        </Text>
      ) : (
        <Stack as="ul" gap="0" listStyleType="none">
          {notes.map((note) => (
            <Note key={note.id} note={note} />
          ))}
        </Stack>
      )}
      {list.hasPreviousPage || nextCursor ? (
        <Flex gap="2" justify="flex-end" mt="3">
          <Button size="xs" variant="outline" disabled={!list.hasPreviousPage} onClick={() => list.previousPage()}>
            Newer
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!nextCursor}
            onClick={() => nextCursor && list.nextPage(nextCursor)}
          >
            Older
          </Button>
        </Flex>
      ) : null}
    </Panel>
  );
}

function Note({ note }: { note: AdminNote }) {
  const { staff } = useStaffSession();
  const changeable = note.author.userId === staff.userId || staff.role === "owner";

  return (
    <Box as="li" py="3" borderTopWidth="1px" borderColor="border.subtle" _first={{ borderTopWidth: "0", pt: "0" }}>
      <Flex justify="space-between" align="center" gap="3" wrap="wrap">
        <Flex align="center" gap="2" wrap="wrap" fontSize="12px" color="fg.muted">
          <Text fontWeight="500" color="fg">
            {note.author.name ?? note.author.email ?? "Removed staff account"}
          </Text>
          <RelativeTime value={note.createdAt} />
          {note.updatedAt === note.createdAt ? null : (
            <span>
              Edited <RelativeTime value={note.updatedAt} />
            </span>
          )}
          {note.pinned ? <ToneBadge tone="info">Pinned</ToneBadge> : null}
        </Flex>
        {changeable ? (
          <Flex gap="1">
            <EditNote note={note} />
            <DeleteNote note={note} />
          </Flex>
        ) : null}
      </Flex>
      <Text fontSize="13px" mt="1.5" whiteSpace="pre-wrap" overflowWrap="anywhere">
        {note.body}
      </Text>
    </Box>
  );
}
