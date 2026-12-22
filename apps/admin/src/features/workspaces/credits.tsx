import { Flex, Stack, Table, Text } from "@chakra-ui/react";
import { adminCreditUsageOptions, adminWorkspaceCreditsOptions } from "@narriflow/api-client/admin/credits";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import {
  ADMIN_CREDIT_GRANT_LIMIT,
  ADMIN_USAGE_STATES,
  adminCreditUsageQuery,
  type AdminCreditUsageRow,
  type AdminWorkspaceCredits,
  OVERRIDABLE_LIMIT_LABELS,
} from "@narriflow/validators/admin/credits";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { CopyableId } from "../../components/copyable-id";
import { RevokeGrantAction } from "../../components/credits/grant-actions";
import { formatLimit } from "../../components/credits/limit-units";
import { RemoveLimitOverrideAction, SetLimitOverrideAction } from "../../components/credits/override-actions";
import { RefundCreditsAction } from "../../components/credits/refund-credits-action";
import { ErrorState } from "../../components/error-state";
import type { FilterDefinition } from "../../components/filters/types";
import { Panel } from "../../components/panel";
import { Property, PropertyList } from "../../components/property-list";
import { RelativeTime } from "../../components/relative-time";
import { SimpleTable } from "../../components/simple-table";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceList } from "../../components/table/resource-list";
import { type Tone, ToneBadge } from "../../components/tone-badge";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";

const month = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const formatMonth = (value: string) => month.format(new Date(value));

const STATE: Record<AdminCreditUsageRow["state"], { tone: Tone; label: string }> = {
  reserved: { tone: "info", label: "Reserved" },
  settled: { tone: "success", label: "Settled" },
  released: { tone: "neutral", label: "Released" },
  refunded: { tone: "warning", label: "Refunded" },
};

const INTAKE: Record<string, string> = { link: "Link", upload: "Upload", rss: "RSS feed" };

const FILTERS: FilterDefinition[] = [
  { key: "state", label: "State", type: "multi", options: ADMIN_USAGE_STATES.map((value) => ({ value, label: STATE[value].label })) },
];

/** One Workspace's month, grants, limits and credit ledger. */
export function WorkspaceCredits({ id }: { id: string }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminWorkspaceCreditsOptions(transport, scope, id));

  if (!result.data) {
    return result.error ? (
      <ErrorState error={result.error} onRetry={() => void result.refetch()} />
    ) : (
      <Stack gap="4" aria-busy>
        <Bone h="32" w="full" />
        <Bone h="40" w="full" />
      </Stack>
    );
  }

  return (
    <Stack gap="4">
      <Month month={result.data.month} />
      <Grants credits={result.data} />
      <Limits credits={result.data} />
      <Ledger id={id} />
    </Stack>
  );
}

function Month({ month: facts }: { month: AdminWorkspaceCredits["month"] }) {
  return (
    <Panel title="Credits this month" description={`${formatMonth(facts.periodStart)}, UTC`}>
      <PropertyList>
        <Property label="Plan base">{formatNumber(facts.planCredits)}</Property>
        {facts.allowance > facts.planCredits ? <Property label="Raised to by override">{formatNumber(facts.allowance)}</Property> : null}
        <Property label="Active grants">+ {formatNumber(facts.granted)}</Property>
        <Property label="Effective limit">= {formatNumber(facts.limit)}</Property>
        <Property label="Used">{formatNumber(facts.used)}</Property>
        <Property label="Reserved">{formatNumber(facts.reserved)}</Property>
        <Property label="Remaining">{formatNumber(facts.remaining)}</Property>
        <Property label="Renews">
          <RelativeTime value={facts.renewsAt} />
        </Property>
      </PropertyList>
    </Panel>
  );
}

function Grants({ credits }: { credits: AdminWorkspaceCredits }) {
  return (
    <Panel
      title="Credit grants"
      description={credits.grants.length === ADMIN_CREDIT_GRANT_LIMIT ? `The ${ADMIN_CREDIT_GRANT_LIMIT} newest.` : undefined}
    >
      <SimpleTable
        label="Credit grants"
        columns={["Month", "Credits", "Reason", "Status", "Created", "Audit ID", ""]}
        empty="No credits have been granted."
      >
        {credits.grants.map((grant) => (
          <Table.Row key={grant.id}>
            <Table.Cell whiteSpace="nowrap">{formatMonth(grant.periodStart)}</Table.Cell>
            <Table.Cell fontVariantNumeric="tabular-nums">{formatNumber(grant.credits)}</Table.Cell>
            <Table.Cell maxW="280px" whiteSpace="normal" overflowWrap="anywhere">{grant.reason}</Table.Cell>
            <Table.Cell>
              <ToneBadge tone={grant.revokedAt ? "neutral" : "success"}>{grant.revokedAt ? "Revoked" : "Active"}</ToneBadge>
            </Table.Cell>
            <Table.Cell>
              <RelativeTime value={grant.createdAt} />
            </Table.Cell>
            <Table.Cell>
              <CopyableId value={grant.auditEventId} label="audit ID" />
            </Table.Cell>
            <Table.Cell textAlign="end">
              {grant.revokedAt ? null : (
                <RevokeGrantAction
                  workspaceId={credits.workspaceId}
                  grantId={grant.id}
                  credits={grant.credits}
                  trigger={
                    <Button size="xs" variant="outline">
                      Revoke
                    </Button>
                  }
                />
              )}
            </Table.Cell>
          </Table.Row>
        ))}
      </SimpleTable>
    </Panel>
  );
}

function Limits({ credits }: { credits: AdminWorkspaceCredits }) {
  return (
    <Panel title="Limits and overrides" description="An override only raises a limit above the plan's.">
      <SimpleTable
        label="Limits and overrides"
        columns={["Limit", "Plan default", "Override", "Effective", "In use", "Expires", ""]}
        empty="No limits."
      >
        {credits.limits.map(({ key, planDefault, override, effective, usage }) => (
          <Table.Row key={key}>
            <Table.Cell whiteSpace="nowrap">{OVERRIDABLE_LIMIT_LABELS[key]}</Table.Cell>
            <Table.Cell>{formatLimit(key, planDefault)}</Table.Cell>
            <Table.Cell>
              {override ? (
                <Flex gap="2" align="center" wrap="wrap" title={override.reason}>
                  <Text as="span">{formatLimit(key, override.value)}</Text>
                  {!override.live ? <ToneBadge>Expired</ToneBadge> : null}
                  {override.live && planDefault === 0 ? <ToneBadge tone="warning">Ignored on this plan</ToneBadge> : null}
                </Flex>
              ) : (
                "—"
              )}
            </Table.Cell>
            <Table.Cell>{formatLimit(key, effective)}</Table.Cell>
            <Table.Cell>{usage === null ? "—" : formatLimit(key, usage)}</Table.Cell>
            <Table.Cell>{override ? override.expiresAt ? <RelativeTime value={override.expiresAt} /> : "Never" : "—"}</Table.Cell>
            <Table.Cell>
              <Flex gap="2" justify="flex-end" align="center">
                {planDefault === 0 ? (
                  <Text fontSize="12px" color="fg.muted" whiteSpace="nowrap">
                    Not in this plan
                  </Text>
                ) : credits.closed ? null : (
                  <SetLimitOverrideAction
                    workspaceId={credits.workspaceId}
                    tier={credits.tier}
                    limitKey={key}
                    current={override ?? undefined}
                    trigger={
                      <Button size="xs" variant="outline" aria-label={`${override ? "Edit" : "Add"} override: ${OVERRIDABLE_LIMIT_LABELS[key]}`}>
                        {override ? "Edit" : "Add"}
                      </Button>
                    }
                  />
                )}
                {override ? (
                  <RemoveLimitOverrideAction
                    workspaceId={credits.workspaceId}
                    limitKey={key}
                    value={override.live ? override.value : planDefault}
                    planDefault={planDefault}
                    trigger={
                      <Button size="xs" variant="ghost" aria-label={`Remove override: ${OVERRIDABLE_LIMIT_LABELS[key]}`}>
                        Remove
                      </Button>
                    }
                  />
                ) : null}
              </Flex>
            </Table.Cell>
          </Table.Row>
        ))}
      </SimpleTable>
    </Panel>
  );
}

function Ledger({ id }: { id: string }) {
  const list = useListQuery(adminCreditUsageQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminCreditUsageOptions(transport, scope, id, list.query));
  const columns = useMemo(() => ledgerColumns(id), [id]);
  return (
    <Stack gap="3" as="section" aria-label="Project credit ledger">
      <Text as="h2" fontSize="sm" fontWeight="500">
        Project credit ledger
      </Text>
      <ResourceList
        id="credit-ledger"
        label="Project credit ledger"
        noun="ledger entries"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Project ID"
        filters={FILTERS}
        getRowId={(row) => row.id}
        empty={{ title: "No credits used yet" }}
      />
    </Stack>
  );
}

function ledgerColumns(workspaceId: string) {
  const column = createResourceColumns<AdminCreditUsageRow>();
  return column.columns([
    column.accessor("projectId", { header: "Project", cell: (cell) => <CopyableId value={cell.getValue()} label="project ID" /> }),
    column.accessor("intakeKind", { header: "Intake", cell: (cell) => INTAKE[cell.getValue()] ?? cell.getValue() }),
    column.accessor("periodStart", { header: "Month", meta: { mobile: "detail" }, cell: (cell) => formatMonth(cell.getValue()) }),
    column.accessor("reservedCredits", { header: "Reserved", meta: { align: "end", mobile: "detail", mobileLabel: "Reserved" }, cell: (cell) => formatNumber(cell.getValue()) }),
    column.accessor("settledCredits", {
      header: "Settled",
      meta: { align: "end" },
      cell: (cell) => {
        const value = cell.getValue();
        return value === null ? "—" : formatNumber(value);
      },
    }),
    column.accessor("state", {
      header: "State",
      meta: { mobile: "status" },
      cell: (cell) => <ToneBadge tone={STATE[cell.getValue()].tone}>{STATE[cell.getValue()].label}</ToneBadge>,
    }),
    column.accessor("reason", { header: "Reason", cell: (cell) => cell.getValue() ?? "—" }),
    column.accessor("createdAt", {
      header: "Created",
      meta: { sortField: "createdAt" },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.accessor("updatedAt", {
      header: "Updated",
      meta: { sortField: "updatedAt" },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.display({
      id: "actions",
      header: "Actions",
      meta: { align: "end" },
      cell: ({ row }) =>
        row.original.state === "settled" ? (
          <RefundCreditsAction
            workspaceId={workspaceId}
            projectId={row.original.projectId}
            credits={row.original.settledCredits ?? 0}
            trigger={
              <Button size="xs" variant="outline">
                Refund credits
              </Button>
            }
          />
        ) : null,
    }),
  ]);
}
