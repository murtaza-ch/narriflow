/** What needs a person now, and what failed most in the period. */
import { Link as ChakraLink, Stack, Table, Text } from "@chakra-ui/react";
import { adminAttentionOptions } from "@narriflow/api-client/admin/metrics";
import { Bone } from "@narriflow/ui/components/page-loading";
import type { AdminMetricsOverview, AdminMetricWindow } from "@narriflow/validators/admin/metrics";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { SimpleTable } from "../../components/simple-table";
import { ToneBadge } from "../../components/tone-badge";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { attentionLink, failureLink, type ListLink } from "./links";

/** The target lists check their own filters, so the search is passed as it is. */
function ListAnchor({ link, children }: { link: ListLink | null; children: ReactNode }) {
  if (!link) return children;
  return (
    <ChakraLink asChild fontWeight="500">
      {link.to === "/workspaces" ? (
        <Link to="/workspaces" search={link.search as never}>
          {children}
        </Link>
      ) : (
        <Link to="/jobs/$kind" params={link.params} search={link.search as never}>
          {children}
        </Link>
      )}
    </ChakraLink>
  );
}

export function NeedsAttention() {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminAttentionOptions(transport, scope));
  const items = result.data?.items;

  return (
    <Panel title="Needs attention" description="Checked now, whatever the period.">
      {!items ? (
        result.error ? (
          <ErrorState error={result.error} onRetry={() => void result.refetch()} />
        ) : (
          <Bone h="24" w="full" />
        )
      ) : items.length === 0 ? (
        <Text fontSize="13px" color="fg.muted">
          Nothing needs attention.
        </Text>
      ) : (
        <Stack as="ul" gap="2" listStyleType="none" fontSize="13px">
          {items.map((item) => {
            const link = attentionLink(item.key);
            return (
              <Stack as="li" key={item.key} direction="row" gap="2" align="baseline">
                <ToneBadge tone={item.severity === "critical" ? "danger" : "warning"}>
                  {item.severity === "critical" ? "Critical" : "Warning"}
                </ToneBadge>
                <Text flex="1" minW="0">
                  {item.summary}
                </Text>
                {link ? <ListAnchor link={link}>View</ListAnchor> : null}
              </Stack>
            );
          })}
        </Stack>
      )}
    </Panel>
  );
}

export function TopFailures({ data, window }: { data: AdminMetricsOverview | undefined; window: AdminMetricWindow }) {
  return (
    <Panel title="Top failures" description="Most frequent error codes in the period.">
      {data ? (
        <SimpleTable label="Top failures" columns={["Job", "Error code", "Failures"]} empty="No failures in this period.">
          {data.failures.map((failure) => (
            <Table.Row key={`${failure.kind}:${failure.code}`}>
              <Table.Cell>{failure.kind}</Table.Cell>
              <Table.Cell fontFamily="mono" overflowWrap="anywhere">
                {failure.code}
              </Table.Cell>
              <Table.Cell fontVariantNumeric="tabular-nums">
                <ListAnchor link={failureLink(failure.kind, failure.code, window)}>{formatNumber(failure.count)}</ListAnchor>
              </Table.Cell>
            </Table.Row>
          ))}
        </SimpleTable>
      ) : (
        <Bone h="24" w="full" />
      )}
    </Panel>
  );
}
