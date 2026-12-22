import { toaster } from "@narriflow/ui/components/toaster";
import type { ActionDialogProps } from "../action-dialog";

/** How a billing action is opened: by its own button, or already open after a menu choice. */
export type Opening = Pick<ActionDialogProps, "trigger" | "defaultOpen" | "onClose">;

/** Stripe changed, but the Workspace has not been updated from it yet. */
export function reportSync({ synced }: { synced: boolean }) {
  if (synced) return;
  toaster.create({
    type: "warning",
    title: "Changed in Stripe, not read back yet",
    description: "It updates on its own. Reconcile billing to try again now.",
  });
}
