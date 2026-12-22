import { Box, Flex, Text } from "@chakra-ui/react";
import { runAdminJobAction } from "@narriflow/api-client/admin/jobs";
import { Button } from "@narriflow/ui/components/button";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import type { AdminJobAction, AdminJobRow } from "@narriflow/validators/admin/jobs";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { ActionDialog } from "../../components/action-dialog";
import { useAdminApi } from "../../lib/use-admin-api";

export interface RefundTarget {
  workspaceId: string;
  projectId: string;
  /** The settled credits a refund would give back. */
  credits?: number;
}

/** The credit refund of a Project. The route supplies it; this feature only places it. */
export type RefundSlot = (target: RefundTarget) => ReactNode;

/** Null unless the Project's credits are settled, which is the only state a refund accepts. */
export function refundTarget(
  workspaceId: string,
  projectId: string,
  credits: AdminJobRow["credits"],
): RefundTarget | null {
  if (credits?.state !== "settled") return null;
  return { workspaceId, projectId, credits: credits.settled ?? undefined };
}

interface ActionCopy {
  button: string;
  title: string;
  confirm: string;
  success: string;
  consequences: string[];
}

function copyFor(job: AdminJobRow, action: AdminJobAction): ActionCopy {
  if (action === "recheck") {
    return {
      button: "Recheck",
      title: "Recheck this post",
      confirm: "Recheck status",
      success: "Recheck started",
      consequences: ["Asks the platform about the same submission. Nothing is posted again."],
    };
  }
  if (action === "publish_again") {
    return {
      button: "Publish again",
      title: "Publish this post again",
      confirm: "Publish again",
      success: "Post queued again",
      consequences: [
        "Submits the post to the customer's account again.",
        "The first attempt may already be live, so this can post it twice.",
      ],
    };
  }
  if (job.kind === "imports") {
    return {
      button: "Retry",
      title: "Retry this import",
      confirm: "Retry import",
      success: "Import queued again",
      consequences: ["Runs as the Workspace owner.", "Reserves the video's credits again, in the current month."],
    };
  }
  if (job.kind === "exports") {
    return {
      button: "Retry",
      title: "Retry this export",
      confirm: "Retry export",
      success: "Export queued again",
      consequences: ["Runs as the Workspace owner.", "Queues the failed outputs again."],
    };
  }
  return {
    button: "Retry",
    title: "Retry this post",
    confirm: "Retry post",
    success: "Post queued again",
    consequences: ["Publishes the post to the customer's account now."],
  };
}

function JobActionButton({ job, action }: { job: AdminJobRow; action: AdminJobAction }) {
  const { transport, scope } = useAdminApi();
  const queryClient = useQueryClient();
  const [acknowledged, setAcknowledged] = useState(false);
  const copy = copyFor(job, action);
  const publishAgain = action === "publish_again";

  return (
    <ActionDialog
      permission="jobs.retry"
      trigger={
        <Button size="xs" variant="outline">
          {copy.button}
        </Button>
      }
      title={copy.title}
      description={job.project.title}
      confirmLabel={copy.confirm}
      successMessage={copy.success}
      consequences={copy.consequences}
      destructive={publishAgain}
      ready={!publishAgain || acknowledged}
      onOpen={() => setAcknowledged(false)}
      onSubmit={(command) => runAdminJobAction(transport, queryClient, scope, job, action, command)}
    >
      {publishAgain ? (
        <Checkbox checked={acknowledged} onCheckedChange={setAcknowledged}>
          <Text fontSize="13px">I understand this can create a duplicate post</Text>
        </Checkbox>
      ) : null}
    </ActionDialog>
  );
}

/** Dialog events bubble through React to the table row, which would open the record. */
export function RowControls({ children }: { children: ReactNode }) {
  return (
    <Box onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      <Flex gap="1.5" wrap="wrap">
        {children}
      </Flex>
    </Box>
  );
}

const jobRefund = (job: AdminJobRow, refund: RefundSlot | undefined) =>
  refund ? refundTarget(job.workspace.id, job.project.id, job.credits) : null;

export function hasJobActions(job: AdminJobRow, refund: RefundSlot | undefined): boolean {
  return job.actions.length > 0 || jobRefund(job, refund) !== null;
}

/** Everything staff can do with one job. Empty when there is nothing. */
export function JobActions({ job, refund }: { job: AdminJobRow; refund?: RefundSlot }) {
  const target = jobRefund(job, refund);
  if (!hasJobActions(job, refund)) return null;
  return (
    <RowControls>
      {job.actions.map((action) => (
        <JobActionButton key={action} job={job} action={action} />
      ))}
      {target ? refund?.(target) : null}
    </RowControls>
  );
}
