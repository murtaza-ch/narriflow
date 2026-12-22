import { Portal, Text, Tooltip, VisuallyHidden } from "@chakra-ui/react";
import { invalidateAdmin } from "@narriflow/api-client/admin";
import { adminJobAttentionOptions } from "@narriflow/api-client/admin/jobs";
import { Button } from "@narriflow/ui/components/button";
import { ADMIN_JOB_KINDS, type AdminJobKind } from "@narriflow/validators/admin/jobs";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useEffect, useRef } from "react";
import { Page } from "../../components/page";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import type { RefundSlot } from "./job-actions";
import { JobTable } from "./job-table";
import { KINDS } from "./kinds";
import { OutcomesPanel } from "./outcomes-panel";
import { useJobList } from "./use-job-list";

const ATTENTION = "Failed in the last 7 days, or stuck now";

function TabCount({ count }: { count: number }) {
  return (
    <Tooltip.Root openDelay={200} closeDelay={0}>
      <Tooltip.Trigger asChild>
        {/* Holds the hidden words, which would otherwise escape the scrolling tabs. */}
        <Text as="span" position="relative" fontSize="12px" color="danger.fg" fontVariantNumeric="tabular-nums">
          {formatNumber(count)}
          <VisuallyHidden> failed or stuck</VisuallyHidden>
        </Text>
      </Tooltip.Trigger>
      <Portal>
        <Tooltip.Positioner>
          <Tooltip.Content>{ATTENTION}</Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  );
}

export function JobsPage({ kind, refund }: { kind: AdminJobKind; refund?: RefundSlot }) {
  const { transport, scope } = useAdminApi();
  const queryClient = useQueryClient();
  const attention = useQuery(adminJobAttentionOptions(transport, scope)).data;
  // On a phone the strip scrolls, and the last kinds start outside it.
  const current = useRef<HTMLParagraphElement>(null);
  const counted = attention !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new kind moves the current tab, and the counts widen the strip
  useEffect(() => {
    current.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [kind, counted]);

  return (
    <Page
      title="Jobs"
      actions={
        <Button size="sm" variant="outline" onClick={() => void invalidateAdmin(queryClient, scope, "jobs")}>
          <RefreshCw size={14} aria-hidden />
          Refresh
        </Button>
      }
      tabs={ADMIN_JOB_KINDS.map((entry) => ({
        label: (
          <Text as="span" display="inline-flex" alignItems="center" gap="1.5" ref={entry === kind ? current : undefined}>
            {KINDS[entry].label}
            {attention && attention[entry] > 0 ? <TabCount count={attention[entry]} /> : null}
          </Text>
        ),
        link: { to: "/jobs/$kind", params: { kind: entry } },
      }))}
    >
      <KindJobs key={kind} kind={kind} refund={refund} />
    </Page>
  );
}

function KindJobs({ kind, refund }: { kind: AdminJobKind; refund?: RefundSlot }) {
  const { list, waiting } = useJobList(kind);
  return (
    <>
      <OutcomesPanel kind={kind} onSelectDay={(day) => list.update({ updated: `${day}..${day}` })} />
      <JobTable kind={kind} list={list} waiting={waiting} refund={refund} />
    </>
  );
}
