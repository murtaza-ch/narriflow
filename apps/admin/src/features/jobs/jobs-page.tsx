import { Stack, Text } from "@chakra-ui/react";
import { adminJobAttentionOptions } from "@narriflow/api-client/admin/jobs";
import { invalidateAdmin } from "@narriflow/api-client/admin";
import { Button } from "@narriflow/ui/components/button";
import { ADMIN_JOB_KINDS, type AdminJobKind } from "@narriflow/validators/admin/jobs";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { DetailTabs } from "../../components/detail-layout";
import { Page } from "../../components/page";
import { useBreadcrumbLabel } from "../../components/shell/breadcrumbs";
import { ToneBadge } from "../../components/tone-badge";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import type { RefundSlot } from "./job-actions";
import { JobTable } from "./job-table";
import { KINDS } from "./kinds";

export function JobsPage({ kind, refund }: { kind: AdminJobKind; refund?: RefundSlot }) {
  const { transport, scope } = useAdminApi();
  const queryClient = useQueryClient();
  const attention = useQuery(adminJobAttentionOptions(transport, scope)).data;
  useBreadcrumbLabel(KINDS[kind].label);

  return (
    <Page
      title="Jobs"
      description="Failed and stuck work. Lists show what changed in the last 7 days unless you pick another range."
      actions={
        <Button size="sm" variant="outline" onClick={() => void invalidateAdmin(queryClient, scope, "jobs")}>
          <RefreshCw size={14} aria-hidden />
          Refresh
        </Button>
      }
    >
      <Stack gap="3">
        <DetailTabs
          tabs={ADMIN_JOB_KINDS.map((entry) => ({
            label: (
              <Text as="span" display="inline-flex" alignItems="center" gap="1.5">
                {KINDS[entry].label}
                {attention && attention[entry] > 0 ? (
                  <ToneBadge tone="danger">{formatNumber(attention[entry])}</ToneBadge>
                ) : null}
              </Text>
            ),
            link: { to: "/jobs/$kind", params: { kind: entry } },
          }))}
        />
        <JobTable key={kind} kind={kind} refund={refund} />
      </Stack>
    </Page>
  );
}
