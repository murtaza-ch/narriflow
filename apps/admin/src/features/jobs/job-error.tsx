import { Stack, Text } from "@chakra-ui/react";
import { hasUserErrorMessage, userErrorMessage } from "@narriflow/validators";

/** The code, and above it the sentence the customer sees when there is one. */
export function JobError({ code, wrap = false }: { code: string | null; wrap?: boolean }) {
  if (!code) return <Text color="fg.muted">—</Text>;
  const message = hasUserErrorMessage(code) ? userErrorMessage(code) : null;
  return (
    <Stack gap="0" minW="0">
      {message ? (
        <Text truncate={!wrap} maxW={wrap ? undefined : "240px"} title={message}>
          {message}
        </Text>
      ) : null}
      <Text fontFamily="mono" fontSize="12px" color="fg.muted" truncate={!wrap} maxW={wrap ? undefined : "240px"} title={code}>
        {code}
      </Text>
    </Stack>
  );
}
