import { Text } from "@chakra-ui/react";
import { adminPaymentsOptions } from "@narriflow/api-client/admin/subscriptions";
import { adminWorkspaceOptions } from "@narriflow/api-client/admin/workspaces";
import { type AdminPayment, adminPaymentsQuery } from "@narriflow/validators/admin/subscriptions";
import { useQuery } from "@tanstack/react-query";
import { Copy, Undo2 } from "lucide-react";
import { useMemo } from "react";
import { ActionsMenu } from "../../components/actions-menu";
import { RefundPayment } from "../../components/billing/refund-action";
import { words } from "../../components/billing/words";
import { copyText } from "../../components/copy-text";
import { CopyableId } from "../../components/copyable-id";
import { useMenuDialogs } from "../../components/menu-dialogs";
import { Money } from "../../components/money";
import { ACTIONS_COLUMN, createResourceColumns } from "../../components/table/columns";
import { ResourceList } from "../../components/table/resource-list";
import { ToneBadge } from "../../components/tone-badge";
import { formatDay, formatInstant, formatMoney } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { usePagedList } from "../../lib/use-paged-list";

/** Payments, read from Stripe a page at a time, with refunding. */
export function Payments({ workspaceId, plan }: { workspaceId: string; plan: string }) {
  const { transport, scope } = useAdminApi();
  const list = usePagedList(adminPaymentsQuery);
  const result = useQuery(adminPaymentsOptions(transport, scope, workspaceId, list.query));
  // Only to say who a refund is for.
  const workspace = useQuery(adminWorkspaceOptions(transport, scope, workspaceId)).data;
  const recipient = workspace ? { name: workspace.name, detail: workspace.owner.email, plan } : undefined;
  const refund = useMenuDialogs<AdminPayment>((payment) => payment.id);
  const columns = useMemo(() => paymentColumns(refund.choose), [refund.choose]);

  return (
    <>
      <ResourceList
        id="billing-payments"
        label="Payments"
        columns={columns}
        list={list}
        result={result}
        getRowId={(payment) => payment.id}
        empty={{ title: "No payments." }}
      />
      {refund.dialogs.map(({ key, choice, opening }) => (
        <RefundPayment
          key={key}
          workspaceId={workspaceId}
          // The latest read of it: the refund names the amount already refunded.
          payment={result.data?.items.find((payment) => payment.id === choice.id) ?? choice}
          recipient={recipient}
          {...opening}
        />
      ))}
    </>
  );
}

const column = createResourceColumns<AdminPayment>();
const exact = (payment: AdminPayment, cents: number) => formatMoney(cents, payment.currency, { exact: true });
const unsettled = (payment: AdminPayment) => payment.refunds.filter((refund) => refund.status && refund.status !== "succeeded");

function paymentColumns(onRefund: (payment: AdminPayment) => void) {
  return column.columns([
    column.accessor("createdAt", {
      header: "Date",
      cell: ({ getValue }) => {
        const made = new Date(getValue());
        return (
          <time dateTime={getValue()} title={formatInstant(made)}>
            {formatDay(made)}
          </time>
        );
      },
    }),
    column.accessor("amountCents", {
      header: "Amount",
      meta: { align: "end", mobile: "detail" },
      cell: ({ row }) => <Money amountMinor={row.original.amountCents} currency={row.original.currency} exact />,
    }),
    // Null when nothing was refunded, so a phone row leaves it out.
    column.accessor((payment) => (payment.refundedCents || unsettled(payment).length ? payment.refundedCents : null), {
      id: "refunded",
      header: "Refunded",
      meta: { align: "end", mobile: "detail", mobileLabel: "Refunded" },
      cell: ({ row }) => {
        const payment = row.original;
        const waiting = unsettled(payment);
        return (
          <>
            {payment.refundedCents ? exact(payment, payment.refundedCents) : waiting.length > 0 ? null : "—"}
            {waiting.length > 0 ? (
              <Text fontSize="12px" color="fg.muted">
                {waiting.map((refund) => `${exact(payment, refund.amountCents)} ${words(refund.status ?? "").toLowerCase()}`).join(", ")}
              </Text>
            ) : null}
          </>
        );
      },
    }),
    column.accessor("status", {
      header: "Status",
      meta: { mobile: "status" },
      cell: ({ row }) => <PaymentStatus payment={row.original} />,
    }),
    column.accessor("id", {
      header: "Payment",
      meta: { mobile: "detail" },
      cell: ({ getValue }) => <CopyableId value={getValue()} label="payment ID" />,
    }),
    column.display({
      id: ACTIONS_COLUMN,
      cell: ({ row }) => <PaymentMenu payment={row.original} onRefund={onRefund} />,
    }),
  ]);
}

function PaymentStatus({ payment }: { payment: AdminPayment }) {
  const tone = payment.disputed || payment.status === "failed" ? "danger" : payment.status === "succeeded" ? "neutral" : "warning";
  return <ToneBadge tone={tone}>{payment.disputed ? "Disputed" : words(payment.status)}</ToneBadge>;
}

function PaymentMenu({ payment, onRefund }: { payment: AdminPayment; onRefund: (payment: AdminPayment) => void }) {
  return (
    <ActionsMenu
      iconOnly
      label={`Actions for the ${formatDay(new Date(payment.createdAt))} payment`}
      groups={[
        // A phone row has no room for the ID's own column once something was refunded.
        { actions: [{ key: "copy", label: "Copy payment ID", icon: Copy, onSelect: () => void copyText(payment.id, "Payment ID") }] },
        {
          danger: true,
          actions: [
            {
              key: "refund",
              label: "Refund",
              icon: Undo2,
              permission: "payment.refund",
              blocked: payment.refundableCents > 0 ? undefined : "Nothing left to refund",
              // Opened after the menu has given focus back, or the dialog closes at once.
              onSelect: () => setTimeout(() => onRefund(payment), 0),
            },
          ],
        },
      ]}
    />
  );
}
