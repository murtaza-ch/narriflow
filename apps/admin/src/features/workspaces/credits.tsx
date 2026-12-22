import { Stack } from "@chakra-ui/react";
import { adminWorkspaceCreditsOptions } from "@narriflow/api-client/admin/credits";
import { Bone } from "@narriflow/ui/components/page-loading";
import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "../../components/error-state";
import { useAdminApi } from "../../lib/use-admin-api";
import { CreditGrants } from "./credit-grants";
import { CreditLedger } from "./credit-ledger";
import { CreditLimits } from "./credit-limits";
import { CreditMonth } from "./credit-month";

/** One Workspace's month, grants, project usage and limits. */
export function WorkspaceCredits({ id }: { id: string }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceCreditsOptions(transport, scope, id));

  if (!result.data) {
    return result.error ? (
      <ErrorState error={result.error} onRetry={() => void result.refetch()} />
    ) : (
      <Stack gap="4" aria-busy>
        <Bone h="64" w="full" borderRadius="12px" />
        <Bone h="40" w="full" borderRadius="12px" />
      </Stack>
    );
  }

  return (
    <Stack gap="4">
      <CreditMonth workspaceId={id} month={result.data.month} />
      {/* The page of grants belongs to this Workspace. */}
      <CreditGrants key={id} workspaceId={id} />
      <CreditLedger workspaceId={id} />
      <CreditLimits credits={result.data} />
    </Stack>
  );
}
