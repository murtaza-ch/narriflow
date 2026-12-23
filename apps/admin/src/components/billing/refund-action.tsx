import { Field } from "@chakra-ui/react";
import { refundAdminPayment } from "@narriflow/api-client/admin/subscriptions";
import { Input } from "@narriflow/ui/components/input";
import type { AdminPayment } from "@narriflow/validators/admin/subscriptions";
import { useState } from "react";
import { formatMoney } from "../../lib/format";
import { useWrite } from "../../lib/use-write";
import { ActionDialog } from "../action-dialog";
import type { RecipientProps } from "../recipient";
import type { Opening } from "./dialog-props";
import { centsToInput, parseDollars } from "./form";

export function RefundPayment({
  workspaceId,
  payment,
  recipient,
  ...opening
}: Opening & { workspaceId: string; payment: AdminPayment; recipient?: RecipientProps }) {
  const write = useWrite();
  const [amount, setAmount] = useState("");
  const cents = parseDollars(amount);
  const tooMuch = cents !== null && cents > payment.refundableCents;
  const money = (value: number) => formatMoney(value, payment.currency, { exact: true });

  return (
    <ActionDialog
      {...opening}
      permission="payment.refund"
      title="Refund payment"
      recipient={recipient}
      description={`${money(payment.amountCents)} payment, ${money(payment.refundableCents)} can be refunded.`}
      confirmLabel="Refund"
      successMessage="Refund sent"
      destructive
      ready={cents !== null && !tooMuch}
      changes={
        cents !== null && !tooMuch
          ? [{ label: "Refunded", before: money(payment.refundedCents), after: money(payment.refundedCents + cents) }]
          : undefined
      }
      consequences={[
        "The money goes back to the card it came from. A refund cannot be undone.",
        "The plan does not change. Cancel the subscription separately if needed.",
      ]}
      onOpen={() => setAmount(centsToInput(payment.refundableCents))}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (cents === null) return;
        await refundAdminPayment(write(idempotencyKey), workspaceId, { chargeId: payment.id, amountCents: cents, refundedCents: payment.refundedCents, reason });
      }}
    >
      <Field.Root required invalid={tooMuch || (amount !== "" && cents === null)}>
        <Field.Label>Amount</Field.Label>
        <Input inputMode="decimal" value={amount} autoComplete="off" onChange={(event) => setAmount(event.target.value)} />
        <Field.ErrorText>
          {tooMuch ? `At most ${money(payment.refundableCents)}.` : "Enter an amount such as 12.50."}
        </Field.ErrorText>
      </Field.Root>
    </ActionDialog>
  );
}
