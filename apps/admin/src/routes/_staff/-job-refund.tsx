import { RefundCreditsAction } from "../../components/credits/refund-credits-action";
import type { RefundSlot } from "../../features/jobs/job-actions";

/** Puts the credit refund into the job lists, which only offer the place for it. */
export const jobRefund: RefundSlot = ({ workspaceName, projectTitle, ...target }, opening) => (
  <RefundCreditsAction
    {...target}
    {...opening}
    recipient={workspaceName ? { name: workspaceName, detail: projectTitle } : undefined}
  />
);
