import { toaster } from "@narriflow/ui/components/toaster";
import type { ActionDialogProps } from "../action-dialog";
import type { RecipientProps } from "../recipient";
import type { BillingTarget } from "./form";

/** Who a billing dialog is about. */
export const recipientOf = ({ workspaceName, ownerEmail, plan }: BillingTarget): RecipientProps => ({
  name: workspaceName,
  detail: ownerEmail,
  plan,
});

/** How a billing action is opened: by its own button, or by the opener after a menu choice. */
export type Opening = Pick<ActionDialogProps, "trigger" | "open" | "onClose" | "onReopen">;

/** Stripe changed, but the Workspace has not been updated from it yet. */
export function reportSync({ synced }: { synced: boolean }) {
  if (synced) return;
  toaster.create({
    type: "warning",
    title: "Changed in Stripe, not read back yet",
    description: "It updates on its own. Reconcile billing to try again now.",
  });
}
