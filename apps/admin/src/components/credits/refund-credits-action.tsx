import { refundAdminProjectCredits } from "@narriflow/api-client/admin/credits";
import type { ReactElement } from "react";
import { formatNumber } from "../../lib/format";
import { ActionDialog } from "../action-dialog";
import { useCreditsWrite } from "./use-credits-write";

/** Refunds one project's settled credits. */
export function RefundCreditsAction({ workspaceId, projectId, credits, trigger }: {
  workspaceId: string;
  projectId: string;
  /** What the project was charged, when the caller knows it. */
  credits?: number;
  trigger: ReactElement<{ onClick?: () => void; disabled?: boolean }>;
}) {
  const write = useCreditsWrite();
  return (
    <ActionDialog
      trigger={trigger}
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
