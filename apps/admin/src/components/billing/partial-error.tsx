import { Flex, Text } from "@chakra-ui/react";
import { isApiError } from "@narriflow/api-client";
import { Button } from "@narriflow/ui/components/button";
import { TriangleAlert } from "lucide-react";
import { CopyableId } from "../copyable-id";

/**
 * `ErrorState` in one line, for figures that failed while the rest of the page
 * still reads. `what` names them.
 */
export function PartialError({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  const apiError = isApiError(error) ? error : null;
  return (
    <Flex
      role="alert"
      align="center"
      wrap="wrap"
      columnGap="4"
      rowGap="2"
      px="4"
      py="3"
      bg="bg.panel"
      borderWidth="1px"
      borderColor="border.card"
      borderRadius="12px"
      fontSize="13px"
      lineHeight="20px"
    >
      <Flex align="center" gap="2" flex="1 1 240px" minW="0">
        <Flex color="danger.fg" aria-hidden>
          <TriangleAlert size={16} />
        </Flex>
        <Text>
          <Text as="span" fontWeight="600">
            {what} could not be loaded.
          </Text>{" "}
          <Text as="span" color="fg.muted">
            {apiError?.message ?? "Something went wrong."}
          </Text>
        </Text>
      </Flex>
      {apiError?.requestId ? (
        <Flex align="center" gap="2" fontSize="12px" color="fg.muted" minW="0">
          Request ID
          <CopyableId value={apiError.requestId} label="request ID" />
        </Flex>
      ) : null}
      <Button size="xs" variant="outline" onClick={onRetry}>
        Retry
      </Button>
    </Flex>
  );
}
