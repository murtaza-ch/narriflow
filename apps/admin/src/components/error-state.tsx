import { Flex, Stack, Text } from "@chakra-ui/react";
import { isApiError } from "@narriflow/api-client";
import { Button } from "@narriflow/ui/components/button";
import { TriangleAlert } from "lucide-react";
import { CopyableId } from "./copyable-id";

/** A failed read: what happened, the request ID for the logs, and Retry. */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const apiError = isApiError(error) ? error : null;
  return (
    <Stack role="alert" align="center" textAlign="center" gap="3" py="10" px="4">
      <Flex boxSize="10" borderRadius="full" bg="danger.subtle" color="danger.fg" align="center" justify="center" aria-hidden>
        <TriangleAlert size={18} />
      </Flex>
      <Stack gap="1">
        <Text fontSize="14px" lineHeight="20px" fontWeight="600">
          This could not be loaded
        </Text>
        <Text fontSize="13px" lineHeight="20px" color="fg.muted">
          {apiError?.message ?? "Something went wrong."}
        </Text>
      </Stack>
      {apiError?.requestId ? (
        <Flex align="center" gap="2" fontSize="12px" color="fg.muted">
          Request ID
          <CopyableId value={apiError.requestId} label="request ID" />
        </Flex>
      ) : null}
      {onRetry ? (
        <Button size="sm" variant="outline" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </Stack>
  );
}
