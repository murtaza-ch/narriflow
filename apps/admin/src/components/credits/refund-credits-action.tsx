import { refundAdminProjectCredits } from "@narriflow/api-client/admin/credits";
import { formatNumber } from "../../lib/format";
import { useWrite } from "../../lib/use-write";
import { ActionDialog, type ActionDialogProps } from "../action-dialog";
import type { Opening } from "../billing/dialog-props";

/** Refunds one project's settled credits. */
export function RefundCreditsAction({ workspaceId, projectId, credits, recipient, ...opening }: Opening & {
  workspaceId: string;
  projectId: string;
  /** What the project was charged, when the caller knows it. */
  credits?: number;
  /** Who gets the credits back, when the caller knows it. */
  recipient?: ActionDialogProps["recipient"];
}) {
  const write = useWrite();
  return (
    <ActionDialog
      {...opening}
      recipient={recipient}
      permission="usage.refund"
      title={credits === undefined ? "Refund credits" : `Refund ${formatNumber(credits)} credits`}
      description={`Project ${projectId}`}
      confirmLabel="Refund credits"
      successMessage="Credits refunded"
      consequences={[
        "The credits go back to the month they were charged in. A past month's credits can't be spent again.",
        "A project is refunded once.",
      ]}
      onSubmit={({ reason, idempotencyKey }) => refundAdminProjectCredits(write(idempotencyKey), workspaceId, projectId, reason)}
    />
  );
}
