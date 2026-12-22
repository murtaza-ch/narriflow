import { Text } from "@chakra-ui/react";
import { adminCreditUsageOptions } from "@narriflow/api-client/admin/credits";
import { ADMIN_USAGE_STATES, adminCreditUsageQuery, type AdminCreditUsageRow } from "@narriflow/validators/admin/credits";
import { useQuery } from "@tanstack/react-query";
import { Copy, Undo2 } from "lucide-react";
import { useMemo } from "react";
import { ActionsMenu } from "../../components/actions-menu";
import { CopyableId } from "../../components/copyable-id";
import { copyText } from "../../components/copy-text";
import { RefundCreditsAction } from "../../components/credits/refund-credits-action";
import type { FilterDefinition } from "../../components/filters/types";
import { useMenuDialogs } from "../../components/menu-dialogs";
import { RelativeTime } from "../../components/relative-time";
import { createResourceColumns } from "../../components/table/columns";
import { ResourceList } from "../../components/table/resource-list";
import { type Tone, ToneBadge } from "../../components/tone-badge";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { useListQuery } from "../../lib/use-list-query";
import { formatMonth } from "./credit-month";

const STATE: Record<AdminCreditUsageRow["state"], { tone: Tone; label: string }> = {
  reserved: { tone: "info", label: "Held" },
  settled: { tone: "success", label: "Used" },
  released: { tone: "neutral", label: "Released" },
  refunded: { tone: "warning", label: "Refunded" },
};

const INTAKE: Record<string, string> = { link: "Link", upload: "Upload", rss: "RSS feed" };

const RELEASE_REASONS: Readonly<Record<string, string>> = {
  reconciled_upload_session_terminal: "Upload did not finish",
  reconciled_intake_missing: "Project no longer exists",
  reconciled_ingest_terminal: "Import failed or was cancelled",
};

/** The reason is a failure code when the system wrote it, and a sentence when staff did. */
function reasonWords(reason: string): string {
  if (reason.includes(" ")) return reason;
  const words = reason.replaceAll("_", " ");
  return RELEASE_REASONS[reason] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

const FILTERS: FilterDefinition[] = [
  { key: "state", label: "State", type: "multi", options: ADMIN_USAGE_STATES.map((value) => ({ value, label: STATE[value].label })) },
];

/** What each project took from the Workspace's credits. */
export function CreditLedger({ workspaceId }: { workspaceId: string }) {
  const list = useListQuery(adminCreditUsageQuery);
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminCreditUsageOptions(transport, scope, workspaceId, list.query));
  const { choose, dialogs } = useMenuDialogs<AdminCreditUsageRow>((row) => row.id);
  const columns = useMemo(() => ledgerColumns(choose), [choose]);
  return (
    <>
      <ResourceList
        id="credit-ledger"
        label="Project usage"
        titled
        noun="entries"
        columns={columns}
        list={list}
        result={result}
        searchPlaceholder="Project ID"
        filters={FILTERS}
        getRowId={(row) => row.id}
        empty={{ title: "No credits used yet" }}
      />
      {dialogs.map(({ key, choice, opening }) => (
        <RefundCreditsAction
          key={key}
          {...opening}
          workspaceId={workspaceId}
          projectId={choice.projectId}
          credits={choice.settledCredits ?? 0}
        />
      ))}
    </>
  );
}

function ledgerColumns(refund: (row: AdminCreditUsageRow) => void) {
  const column = createResourceColumns<AdminCreditUsageRow>();
  return column.columns([
    column.accessor("projectTitle", {
      header: "Project",
      cell: (cell) => cell.getValue() ?? <Text as="span" color="fg.muted">Deleted project</Text>,
    }),
    column.accessor("projectId", {
      header: "Project ID",
      meta: { hidden: true },
      cell: (cell) => <CopyableId value={cell.getValue()} label="project ID" />,
    }),
    column.accessor("intakeKind", { header: "Intake", meta: { width: "96px", hidden: true }, cell: (cell) => INTAKE[cell.getValue()] ?? cell.getValue() }),
    column.accessor("periodStart", { header: "Month", meta: { width: "104px" }, cell: (cell) => formatMonth(cell.getValue()) }),
    column.accessor("reservedCredits", {
      header: "Held",
      meta: { align: "end", width: "76px", mobile: "detail", mobileLabel: "Held" },
      cell: (cell) => formatNumber(cell.getValue()),
    }),
    column.accessor("settledCredits", {
      header: "Used",
      meta: { align: "end", width: "76px", mobile: "detail", mobileLabel: "Used" },
      cell: (cell) => {
        const value = cell.getValue();
        return value === null ? "—" : formatNumber(value);
      },
    }),
    column.accessor("state", {
      header: "State",
      meta: { width: "120px", mobile: "status" },
      cell: (cell) => <ToneBadge tone={STATE[cell.getValue()].tone}>{STATE[cell.getValue()].label}</ToneBadge>,
    }),
    column.accessor("reason", {
      header: "Reason",
      cell: (cell) => {
        const value = cell.getValue();
        return value ? (
          <Text truncate maxW={{ md: "240px" }} title={value}>
            {reasonWords(value)}
          </Text>
        ) : (
          "—"
        );
      },
    }),
    column.accessor("createdAt", {
      header: "Created",
      meta: { sortField: "createdAt", width: "128px" },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.accessor("updatedAt", {
      header: "Updated",
      meta: { sortField: "updatedAt", hidden: true },
      cell: (cell) => <RelativeTime value={cell.getValue()} />,
    }),
    column.display({
      id: "actions",
      header: "Actions",
      cell: ({ row }) => (
        <ActionsMenu
          iconOnly
          label={`Actions for ${row.original.projectTitle ?? "deleted project"}`}
          groups={[
            {
              actions: [
                {
                  key: "refund",
                  label: "Refund credits",
                  icon: Undo2,
                  permission: "usage.refund",
                  blocked: row.original.state === "settled" ? undefined : "Only used credits can be refunded.",
                  onSelect: () => refund(row.original),
                },
                { key: "copy", label: "Copy project ID", icon: Copy, onSelect: () => void copyText(row.original.projectId, "Project ID") },
              ],
            },
          ]}
        />
      ),
    }),
  ]);
}
