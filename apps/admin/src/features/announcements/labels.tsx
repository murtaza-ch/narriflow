import type { AdminAnnouncementRow, AdminAnnouncementState } from "@narriflow/validators/admin/announcements";
import type { AnnouncementTone } from "@narriflow/validators/api/notices";
import { type Tone, ToneBadge } from "../../components/tone-badge";
import { tierName } from "../../components/workspace-status";
import { formatUtc } from "../../lib/format";

export const STATE: Record<AdminAnnouncementState, { label: string; tone: Tone }> = {
  draft: { label: "Draft", tone: "neutral" },
  scheduled: { label: "Scheduled", tone: "info" },
  live: { label: "Live", tone: "success" },
  ended: { label: "Ended", tone: "neutral" },
};

export const TONE_LABELS: Record<AnnouncementTone, string> = { info: "Info", warning: "Warning", danger: "Danger" };

export function StateBadge({ state }: { state: AdminAnnouncementState }) {
  return <ToneBadge tone={STATE[state].tone}>{STATE[state].label}</ToneBadge>;
}

export function audienceText({ audienceTiers }: Pick<AdminAnnouncementRow, "audienceTiers">): string {
  return audienceTiers.length > 0 ? audienceTiers.map(tierName).join(", ") : "All plans";
}

export function windowText({ startsAt, endsAt }: Pick<AdminAnnouncementRow, "startsAt" | "endsAt">): string {
  const from = startsAt ? formatUtc(new Date(startsAt)) : "On publish";
  const to = endsAt ? formatUtc(new Date(endsAt)) : "No end";
  return `${from} → ${to}`;
}
