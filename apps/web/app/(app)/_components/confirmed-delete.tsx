"use client";

import { type ReactNode, useState } from "react";
import { Text } from "@chakra-ui/react";
import { ConfirmDialog } from "@narriflow/ui/components/confirm-dialog";
import { IconButton } from "@narriflow/ui/components/button";
import { toaster } from "@narriflow/ui/components/toaster";
import { useMutation } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { clipActionErrorCopy, failureNeedsStateRefetch } from "../projects/[projectId]/clip-action-error-copy";

interface ConfirmedDelete<Target> {
  /** `detail` tells the target from others with the same name, in the words its row or card uses. */
  question: (target: Target) => { title: string; detail?: string; description: string; confirmLabel: string };
  /** Resolves also when the target is already gone: that is the goal. */
  remove: (target: Target) => Promise<unknown>;
  /** Re-reads what showed the target. */
  refresh: (target: Target) => Promise<unknown>;
  deletedMessage: string;
  failedMessage: string;
  onDeleted?: () => void;
}

/**
 * Asks before a permanent delete and runs it. A refusal stays in the dialog, where it can be read and acted on.
 * Render `dialog` once, outside the row that goes away, so the delete never unmounts its own dialog.
 */
export function useConfirmedDelete<Target>({ question, remove, refresh, deletedMessage, failedMessage, onDeleted }: ConfirmedDelete<Target>): {
  ask: (target: Target) => void;
  dialog: ReactNode;
} {
  // Kept after the dialog closes, so its words do not change while it fades.
  const [target, setTarget] = useState<Target | null>(null);
  const [open, setOpen] = useState(false);
  const deletion = useMutation({
    retry: false,
    mutationFn: async (chosen: Target) => {
      await remove(chosen);
      await refresh(chosen);
    },
    onSuccess: () => {
      setOpen(false);
      toaster.create({ type: "success", title: deletedMessage });
      onDeleted?.();
    },
    onError: (failure, chosen) => {
      if (failureNeedsStateRefetch(failure)) void refresh(chosen);
    },
  });

  const words = target === null ? null : question(target);
  return {
    ask: (chosen) => {
      deletion.reset();
      setTarget(chosen);
      setOpen(true);
    },
    dialog: words ? (
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={words.title}
        description={
          <>
            {words.detail ? (
              <Text as="span" display="block" mb="2" color="fg" fontWeight="500">
                {words.detail}
              </Text>
            ) : null}
            {words.description}
            {deletion.isError ? (
              <Text as="span" role="alert" display="block" mt="3" color="danger.fg">
                {clipActionErrorCopy(deletion.error, failedMessage)}
              </Text>
            ) : null}
          </>
        }
        confirmLabel={words.confirmLabel}
        destructive
        loading={deletion.isPending}
        onConfirm={() => {
          if (target !== null) deletion.mutate(target);
        }}
      />
    ) : null,
  };
}

/** The quiet trash button of a row or card; it turns red under the pointer. */
export function DeleteIconButton({ size = "sm", label, onClick }: { size?: "xs" | "sm"; label: string; onClick: () => void }) {
  return (
    <IconButton
      type="button"
      size={size}
      variant="ghost"
      aria-label={label}
      title={label}
      color="fg.subtle"
      _hover={{ bg: "danger.subtle", color: "danger.fg" }}
      onClick={onClick}
    >
      <Trash2 size={14} />
    </IconButton>
  );
}
