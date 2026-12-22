/** What needs a person now, whatever period is shown elsewhere. */
import { Flex, Text } from "@chakra-ui/react";
import { adminAttentionOptions } from "@narriflow/api-client/admin/metrics";
import { Bone } from "@narriflow/ui/components/page-loading";
import { useQuery } from "@tanstack/react-query";
import type { LinkProps } from "@tanstack/react-router";
import { Check } from "lucide-react";
import { type AttentionItem, AttentionList } from "../../components/attention-list";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { useAdminApi } from "../../lib/use-admin-api";
import { attentionLink } from "./links";

export function NeedsAttention() {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminAttentionOptions(transport, scope));
  const items = result.data?.items;

  if (!items) {
    return result.error ? (
      <Panel label="Needs attention">
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      </Panel>
    ) : (
      <Bone h="11" w="full" borderRadius="12px" />
    );
  }

  if (items.length === 0) {
    return (
      <Flex align="center" gap="2" fontSize="13px" lineHeight="20px" color="fg.muted">
        <Check size={16} aria-hidden />
        <Text>Nothing needs attention</Text>
      </Flex>
    );
  }

  return (
    <Panel label="Needs attention" flush>
      <AttentionList
        items={items.map((item): AttentionItem => {
          const link = attentionLink(item.key);
          return {
            id: item.key,
            severity: item.severity,
            summary: item.summary,
            destination: link
              ? {
                  label: link.to === "/workspaces" ? "View workspaces" : "View jobs",
                  // The target lists check their own filters, so the search is passed as it is.
                  link: link as LinkProps,
                }
              : undefined,
          };
        })}
      />
    </Panel>
  );
}
