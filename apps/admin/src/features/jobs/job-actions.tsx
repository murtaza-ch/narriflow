import { Text } from "@chakra-ui/react";
import { runAdminJobAction } from "@narriflow/api-client/admin/jobs";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import type { AdminJobAction, AdminJobRow } from "@narriflow/validators/admin/jobs";
import { Banknote, Building2, type LucideIcon, RefreshCw, RotateCcw, Send } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ActionDialog } from "../../components/action-dialog";
import type { MenuActionGroup } from "../../components/actions-menu";
import type { Opening } from "../../components/billing/dialog-props";
import { PermissionButton } from "../../components/permission-button";
import { formatNumber } from "../../lib/format";
import { useWrite } from "../../lib/use-write";

export interface RefundTarget {
  workspaceId: string;
  workspaceName?: string;
  projectId: string;
  projectTitle: string;
  /** The settled credits a refund would give back. */
  credits?: number;
}

/**
 * The credit refund of a Project. The route supplies it; this feature only
 * places it.
 */
export type RefundSlot = (target: RefundTarget, opening: Opening) => ReactNode;

/** Null unless the Project's credits are settled, which is the only state a refund accepts. */
export function refundTarget(
  workspace: { id: string; name?: string },
  project: { id: string; title: string },
  credits: AdminJobRow["credits"],
): RefundTarget | null {
  if (credits?.state !== "settled") return null;
  return {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    projectId: project.id,
    projectTitle: project.title,
    credits: credits.settled ?? undefined,
  };
}

export const refundLabel = (credits: number | undefined): string =>
  credits === undefined ? "Refund credits" : `Refund ${formatNumber(credits)} ${credits === 1 ? "credit" : "credits"}`;

const jobRefundTarget = (job: AdminJobRow, refund: RefundSlot | undefined) =>
  refund ? refundTarget(job.workspace, job.project, job.credits) : null;

const ACTION: Record<AdminJobAction, { label: string; icon: LucideIcon }> = {
  retry: { label: "Retry", icon: RotateCcw },
  recheck: { label: "Recheck", icon: RefreshCw },
  publish_again: { label: "Publish again", icon: Send },
};

/** What a row's menu or the drawer opened. */
export interface JobChoice {
  job: AdminJobRow;
  action: AdminJobAction | "refund";
}

export const choiceKey = ({ job, action }: JobChoice) => `${job.id}:${action}`;

export function jobMenu(
  job: AdminJobRow,
  {
    refund,
    choose,
    openWorkspace,
  }: { refund?: RefundSlot; choose(choice: JobChoice): void; openWorkspace?(id: string): void },
): MenuActionGroup[] {
  const entry = (action: AdminJobAction) => ({
    key: action,
    ...ACTION[action],
    permission: "jobs.retry" as const,
    onSelect: () => choose({ job, action }),
  });
  const target = jobRefundTarget(job, refund);
  return [
    {
      actions: [
        ...job.actions.filter((action) => action !== "publish_again").map(entry),
        ...(target
          ? [
              {
                key: "refund",
                label: refundLabel(target.credits),
                icon: Banknote,
                permission: "usage.refund" as const,
                onSelect: () => choose({ job, action: "refund" }),
              },
            ]
          : []),
      ],
    },
    {
      actions: openWorkspace
        ? [{ key: "workspace", label: "Open workspace", icon: Building2, onSelect: () => openWorkspace(job.workspace.id) }]
        : [],
    },
    { danger: true, actions: job.actions.filter((action) => action === "publish_again").map(entry) },
  ];
}

interface ActionCopy {
  title: string;
  confirm: string;
  success: string;
  consequences: string[];
}

function copyFor(job: AdminJobRow, action: AdminJobAction): ActionCopy {
  if (action === "recheck") {
    return {
      title: "Recheck this post",
      confirm: "Recheck status",
      success: "Recheck started",
      consequences: ["Asks the platform about the same submission. Nothing is posted again."],
    };
  }
  if (action === "publish_again") {
    return {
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
      title: "Retry this import",
      confirm: "Retry import",
      success: "Import queued again",
      consequences: ["Runs as the Workspace owner.", "Reserves the video's credits again, in the current month."],
    };
  }
  if (job.kind === "exports") {
    return {
      title: "Retry this export",
      confirm: "Retry export",
      success: "Export queued again",
      consequences: ["Runs as the Workspace owner.", "Queues the failed outputs again."],
    };
  }
  return {
    title: "Retry this post",
    confirm: "Retry post",
    success: "Post queued again",
    consequences: ["Publishes the post to the customer's account now."],
  };
}

function JobActionDialog({ job, action, ...opening }: Opening & { job: AdminJobRow; action: AdminJobAction }) {
  const write = useWrite();
  const [acknowledged, setAcknowledged] = useState(false);
  const copy = copyFor(job, action);
  const publishAgain = action === "publish_again";

  return (
    <ActionDialog
      {...opening}
      permission="jobs.retry"
      title={copy.title}
      recipient={{ name: job.workspace.name, detail: job.project.title }}
      confirmLabel={copy.confirm}
      successMessage={copy.success}
      consequences={copy.consequences}
      destructive={publishAgain}
      ready={!publishAgain || acknowledged}
      onOpen={() => setAcknowledged(false)}
      onSubmit={({ reason, idempotencyKey }) => runAdminJobAction(write(idempotencyKey), job, action, reason)}
    >
      {publishAgain ? (
        <Checkbox checked={acknowledged} onCheckedChange={setAcknowledged}>
          <Text fontSize="13px">I understand this can create a duplicate post</Text>
        </Checkbox>
      ) : null}
    </ActionDialog>
  );
}

/** The dialog behind a choice. */
export function JobChoiceDialog({ choice, refund, opening }: { choice: JobChoice; refund?: RefundSlot; opening: Opening }) {
  const { job, action } = choice;
  if (action !== "refund") return <JobActionDialog job={job} action={action} {...opening} />;
  // The row the choice was made on, so a refetch cannot take the dialog away.
  const target = jobRefundTarget(job, refund);
  return target ? refund?.(target, opening) : null;
}

export function hasJobActions(job: AdminJobRow, refund: RefundSlot | undefined): boolean {
  return job.actions.length > 0 || jobRefundTarget(job, refund) !== null;
}

/** The drawer's footer: one primary action, the rest beside it. The list holds the dialogs, for its menus too. */
export function JobButtons({ job, refund, choose }: { job: AdminJobRow; refund?: RefundSlot; choose(choice: JobChoice): void }) {
  const target = jobRefundTarget(job, refund);
  return (
    <>
      {job.actions.map((action, index) => {
        const Icon = ACTION[action].icon;
        const primary = index === 0 && action !== "publish_again";
        return (
          <PermissionButton
            key={action}
            permission="jobs.retry"
            size="sm"
            variant={primary ? "solid" : "outline"}
            onClick={() => choose({ job, action })}
          >
            <Icon size={14} aria-hidden />
            {ACTION[action].label}
          </PermissionButton>
        );
      })}
      {target ? (
        <PermissionButton permission="usage.refund" size="sm" variant="outline" onClick={() => choose({ job, action: "refund" })}>
          <Banknote size={14} aria-hidden />
          {refundLabel(target.credits)}
        </PermissionButton>
      ) : null}
    </>
  );
}
