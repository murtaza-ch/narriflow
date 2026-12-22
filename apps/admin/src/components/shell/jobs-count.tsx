import { Box, Text, VisuallyHidden } from "@chakra-ui/react";
import { adminJobAttentionOptions } from "@narriflow/api-client/admin/jobs";
import { useQuery } from "@tanstack/react-query";
import { useApp } from "../../lib/app-context";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";

/** How many jobs failed or are stuck, beside the Jobs row. Nothing when none. */
export function JobsCount({ collapsed }: { collapsed: boolean }) {
  // The component screen renders the shell with nobody signed in.
  const signedIn = useApp().runtime.scope.snapshot().userId;
  return signedIn ? <Count collapsed={collapsed} /> : null;
}

function Count({ collapsed }: { collapsed: boolean }) {
  const { transport, scope } = useAdminApi();
  const attention = useQuery(adminJobAttentionOptions(transport, scope)).data;
  const total = Object.values(attention ?? {}).reduce((sum, count) => sum + count, 0);
  if (total === 0) return null;
  const meaning = `${formatNumber(total)} failed or stuck`;

  return collapsed ? (
    <Box position="absolute" top="1" right="2" boxSize="1.5" borderRadius="full" bg="danger.solid" title={meaning}>
      <VisuallyHidden>{meaning}</VisuallyHidden>
    </Box>
  ) : (
    <Text
      as="span"
      ms="auto"
      fontSize="12px"
      fontWeight="500"
      color="danger.fg"
      fontVariantNumeric="tabular-nums"
      title={meaning}
    >
      {formatNumber(total)}
      <VisuallyHidden> failed or stuck</VisuallyHidden>
    </Text>
  );
}
