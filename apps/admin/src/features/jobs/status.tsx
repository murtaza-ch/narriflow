import { Flex } from "@chakra-ui/react";
import { type Tone, ToneBadge } from "../../components/tone-badge";
import { words } from "../../lib/words";

const STATUS: Record<string, [Tone, string]> = {
  draft: ["neutral", "Draft"],
  queued: ["neutral", "Queued"],
  scheduled: ["neutral", "Scheduled"],
  cancelled: ["neutral", "Cancelled"],
  superseded: ["neutral", "Superseded"],
  running: ["info", "Running"],
  rendering: ["info", "Rendering"],
  preparing_video: ["info", "Preparing video"],
  publishing: ["info", "Publishing"],
  processing: ["info", "Processing"],
  reconciling: ["info", "Reconciling"],
  waiting: ["warning", "Waiting"],
  partial: ["warning", "Partial"],
  partial_ready: ["warning", "Partly ready"],
  needs_attention: ["warning", "Needs attention"],
  completed: ["success", "Completed"],
  ready: ["success", "Ready"],
  posted: ["success", "Posted"],
  inbox_delivered: ["success", "Sent to inbox"],
  failed: ["danger", "Failed"],
  // Attempts have states of their own.
  admitted: ["neutral", "Not started"],
  released: ["neutral", "Handed back"],
  claimed: ["info", "Starting"],
  preparing: ["info", "Preparing"],
  uploading: ["info", "Uploading"],
  submission_started: ["info", "Submitting"],
  retry_scheduled: ["neutral", "Retry scheduled"],
  succeeded: ["success", "Succeeded"],
  expired: ["warning", "Timed out"],
  interrupted: ["warning", "Interrupted"],
};

export const statusOf = (status: string): { tone: Tone; label: string } => {
  const [tone, label] = STATUS[status] ?? (["neutral", words(status)] as const);
  return { tone, label };
};

export function JobStatusBadge({
  status,
  stuck = false,
  waiting = false,
}: {
  status: string;
  stuck?: boolean;
  /** A queued render that waits for a slot. */
  waiting?: boolean;
}) {
  const { tone, label } = waiting ? { tone: "neutral" as const, label: "Waiting for capacity" } : statusOf(status);
  return (
    <Flex as="span" display="inline-flex" align="center" gap="2">
      <ToneBadge tone={tone}>{label}</ToneBadge>
      {stuck ? <ToneBadge tone="warning">Stuck</ToneBadge> : null}
    </Flex>
  );
}
