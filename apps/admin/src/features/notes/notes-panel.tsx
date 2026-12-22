import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { adminNotesOptions } from "@narriflow/api-client/admin/notes";
import { Bone } from "@narriflow/ui/components/page-loading";
import { type AdminNote, adminNotesListQuery, type AdminSubject } from "@narriflow/validators/admin/notes";
import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "../../components/error-state";
import { PagedHistory } from "../../components/paged-history";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { ToneBadge } from "../../components/tone-badge";
import { useStaffSession } from "../../lib/staff";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { AddNote, DeleteNote, EditNote } from "./note-dialogs";
import { AddTag, TagList } from "./tags-panel";

/**
 * The staff notes of a user or a Workspace: pinned first, then newest first.
 * `tags` puts the tags above them, where the page shows them nowhere else.
 */
export function NotesPanel({ subject, tags = false }: { subject: AdminSubject; tags?: boolean }) {
  const list = useListQuery(adminNotesListQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminNotesOptions(transport, scope, subject, list.query));
  const notes = result.data ? [...result.data.pinned, ...result.data.items] : [];

  return (
    <Panel title="Notes" description="Staff only" actions={<AddNote subject={subject} />}>
      {tags ? (
        <Flex align="center" gap="3" wrap="wrap" pb="3" mb="1" borderBottomWidth="1px" borderColor="border.subtle">
          <TagList subject={subject} />
          <AddTag subject={subject} />
        </Flex>
      ) : null}
      <PagedHistory list={list} nextCursor={result.data?.nextCursor} stale={result.isPlaceholderData}>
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
      </PagedHistory>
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
      <Text fontSize="13px" lineHeight="20px" mt="1.5" maxW="72ch" whiteSpace="pre-wrap" overflowWrap="anywhere">
        {note.body}
      </Text>
    </Box>
  );
}
