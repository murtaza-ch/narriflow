import { Flex } from "@chakra-ui/react";
import { type Tone, ToneBadge } from "../../components/tone-badge";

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
};

export const STATUS_LABEL: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(STATUS).map(([status, [, label]]) => [status, label]),
);

/** Execution and publication states read as their raw names. */
export function JobStatusBadge({ status, stuck = false }: { status: string; stuck?: boolean }) {
  const [tone, label] = STATUS[status] ?? ["neutral", status.replaceAll("_", " ")];
  return (
    <Flex gap="1" wrap="wrap">
      <ToneBadge tone={tone}>{label}</ToneBadge>
      {stuck ? <ToneBadge tone="warning">Stuck</ToneBadge> : null}
    </Flex>
  );
}
