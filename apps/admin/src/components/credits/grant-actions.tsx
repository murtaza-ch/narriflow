import { Field } from "@chakra-ui/react";
import { grantAdminCredits, revokeAdminCreditGrant } from "@narriflow/api-client/admin/credits";
import { Input } from "@narriflow/ui/components/input";
import { ADMIN_GRANT_MAX_CREDITS } from "@narriflow/validators/admin/credits";
import { useState } from "react";
import { formatNumber } from "../../lib/format";
import { useWrite } from "../../lib/use-write";
import { ActionDialog } from "../action-dialog";
import type { Opening } from "../billing/dialog-props";
import type { RecipientProps } from "../recipient";

export function GrantCreditsAction({ workspaceId, limit, used, recipient, ...opening }: Opening & {
  workspaceId: string;
  /** This month's limit now. */
  limit: number;
  /** Used or held this month, which can be more than the limit. */
  used: number;
  recipient?: RecipientProps;
}) {
  const write = useWrite();
  const [typed, setTyped] = useState("");
  const credits = Number(typed);
  const leftOf = (total: number) => Math.max(0, total - used);
  const valid = Number.isInteger(credits) && credits >= 1 && credits <= ADMIN_GRANT_MAX_CREDITS;

  return (
    <ActionDialog
      {...opening}
      permission="credits.grant"
      recipient={recipient}
      title="Grant credits"
      description="Added to this UTC month only. Unused credits don't roll over."
      confirmLabel="Grant credits"
      successMessage="Credits granted"
      ready={valid}
      changes={
        valid
          ? [
              { label: "Left", before: formatNumber(leftOf(limit)), after: formatNumber(leftOf(limit + credits)) },
              { label: "Limit this month", before: formatNumber(limit), after: formatNumber(limit + credits) },
            ]
          : undefined
      }
      onOpen={() => setTyped("")}
      onSubmit={({ reason, idempotencyKey }) => grantAdminCredits(write(idempotencyKey), workspaceId, { credits, reason })}
    >
      <Field.Root required invalid={typed !== "" && !valid}>
        <Field.Label>
          Credits
          <Field.RequiredIndicator />
        </Field.Label>
        <Input inputMode="numeric" autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
        <Field.ErrorText>Enter a whole number from 1 to {formatNumber(ADMIN_GRANT_MAX_CREDITS)}.</Field.ErrorText>
      </Field.Root>
    </ActionDialog>
  );
}

export function RevokeGrantAction({ workspaceId, grantId, credits, ...opening }: Opening & {
  workspaceId: string;
  grantId: string;
  credits: number;
}) {
  const write = useWrite();
  return (
    <ActionDialog
      {...opening}
      permission="credits.grant"
      title={`Revoke ${formatNumber(credits)} credits`}
      confirmLabel="Revoke grant"
      successMessage="Grant revoked"
      destructive
      consequences={[
        "The month's limit drops by the same amount. Credits already spent stay spent.",
        "Videos still processing that no longer fit the limit will fail.",
      ]}
      onSubmit={({ reason, idempotencyKey }) => revokeAdminCreditGrant(write(idempotencyKey), workspaceId, grantId, reason)}
    />
  );
}
