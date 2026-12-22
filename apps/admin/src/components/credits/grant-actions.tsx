import { Field } from "@chakra-ui/react";
import { grantAdminCredits, revokeAdminCreditGrant } from "@narriflow/api-client/admin/credits";
import { Input } from "@narriflow/ui/components/input";
import { ADMIN_GRANT_MAX_CREDITS } from "@narriflow/validators/admin/credits";
import { type ReactElement, useState } from "react";
import { formatNumber } from "../../lib/format";
import { ActionDialog } from "../action-dialog";
import { useCreditsWrite } from "./use-credits-write";

export function GrantCreditsAction({ workspaceId, limit, trigger }: {
  workspaceId: string;
  /** This month's limit now. */
  limit: number;
  trigger: ReactElement<{ onClick?: () => void; disabled?: boolean }>;
}) {
  const write = useCreditsWrite();
  const [typed, setTyped] = useState("");
  const credits = Number(typed);
  const valid = Number.isInteger(credits) && credits >= 1 && credits <= ADMIN_GRANT_MAX_CREDITS;

  return (
    <ActionDialog
      trigger={trigger}
      permission="credits.grant"
      title="Grant credits"
      description="Added to this UTC month only. Unused credits don't roll over."
      confirmLabel="Grant credits"
      successMessage="Credits granted"
      ready={valid}
      changes={valid ? [{ label: "Limit this month", before: formatNumber(limit), after: formatNumber(limit + credits) }] : undefined}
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

export function RevokeGrantAction({ workspaceId, grantId, credits, trigger }: {
  workspaceId: string;
  grantId: string;
  credits: number;
  trigger: ReactElement<{ onClick?: () => void; disabled?: boolean }>;
}) {
  const write = useCreditsWrite();
  return (
    <ActionDialog
      trigger={trigger}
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
