import { Box, Flex } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { ProgressParts } from "@narriflow/ui/components/progress";
import type { ReactNode } from "react";
import type { ListState } from "../lib/use-list-query";

/** One page of something newest first, with the way to older and newer pages. */
export function PagedHistory({
  list,
  nextCursor,
  stale,
  children,
}: {
  list: Pick<ListState, "hasPreviousPage" | "nextPage" | "previousPage">;
  nextCursor: string | null | undefined;
  /** The entries answer an earlier filter or page: nothing here can be used. */
  stale: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {/* The space is always there, so the line arriving moves nothing. */}
      <Box h="2px" mb="1" aria-hidden={!stale}>
        {stale ? (
          <ProgressParts.Root value={null} aria-label="Loading">
            <ProgressParts.Track h="2px">
              <ProgressParts.Range bg="accent.solid" />
            </ProgressParts.Track>
          </ProgressParts.Root>
        ) : null}
      </Box>
      <Box inert={stale} aria-busy={stale}>
        {children}
      </Box>
      {list.hasPreviousPage || nextCursor ? (
        <Flex gap="2" justify="flex-end" mt="3">
          <Button size="xs" variant="outline" disabled={stale || !list.hasPreviousPage} onClick={() => list.previousPage()}>
            Newer
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={stale || !nextCursor}
            onClick={() => nextCursor && list.nextPage(nextCursor)}
          >
            Older
          </Button>
        </Flex>
      ) : null}
    </>
  );
}
