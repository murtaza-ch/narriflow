import { Box, Flex } from "@chakra-ui/react";
import type { AdminAnnouncementRow, AdminAnnouncementState } from "@narriflow/validators/admin/announcements";
import type { AnnouncementTone } from "@narriflow/validators/api/notices";
import { tierName } from "../../components/workspace-status";

export const STATE_LABELS: Record<AdminAnnouncementState, string> = {
  draft: "Draft",
  scheduled: "Scheduled",
  live: "Live",
  ended: "Ended",
};

/** Filled for what customers see, a ring for what is coming; the rest is quiet. */
const DOTS: Record<AdminAnnouncementState, { bg: string; border: string; text: string }> = {
  live: { bg: "accent.solid", border: "accent.solid", text: "fg" },
  scheduled: { bg: "transparent", border: "accent.solid", text: "fg" },
  draft: { bg: "transparent", border: "fg.subtle", text: "fg.muted" },
  ended: { bg: "fg.subtle", border: "fg.subtle", text: "fg.muted" },
};

export function StateMark({ state }: { state: AdminAnnouncementState }) {
  const { bg, border, text } = DOTS[state];
  return (
    <Flex as="span" display="inline-flex" align="center" gap="1.5" fontSize="13px" lineHeight="20px" color={text} whiteSpace="nowrap">
      <Box as="span" boxSize="2" borderRadius="full" bg={bg} borderWidth="1.5px" borderColor={border} flexShrink={0} aria-hidden />
      {STATE_LABELS[state]}
    </Flex>
  );
}

export const TONE_LABELS: Record<AnnouncementTone, string> = { info: "Info", warning: "Warning", danger: "Danger" };

export function audienceText({ audienceTiers }: Pick<AdminAnnouncementRow, "audienceTiers">): string {
  return audienceTiers.length > 0 ? audienceTiers.map(tierName).join(", ") : "All plans";
}
