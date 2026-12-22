import { Button } from "@narriflow/ui/components/button";
import { RefundCreditsAction } from "../../components/credits/refund-credits-action";
import type { RefundSlot } from "../../features/jobs/job-actions";

/** Puts the credit refund into the job lists, which only offer the place for it. */
export const jobRefund: RefundSlot = (target) => (
  <RefundCreditsAction
    {...target}
    trigger={
      <Button size="xs" variant="outline">
        Refund credits
      </Button>
    }
  />
);
