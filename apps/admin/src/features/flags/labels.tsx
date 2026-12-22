import type { AdminFlagMode, AdminFlagRow } from "@narriflow/validators/admin/flags";
import { type Tone, ToneBadge } from "../../components/tone-badge";

export const MODE: Record<AdminFlagMode, { label: string; tone: Tone }> = {
  default: { label: "Default", tone: "neutral" },
  off: { label: "Off", tone: "neutral" },
  on: { label: "On for all", tone: "success" },
  targeted: { label: "Targeted", tone: "warning" },
};

export function ModeBadge({ flag }: { flag: Pick<AdminFlagRow, "mode" | "defaultEnabled"> }) {
  const { label, tone } = MODE[flag.mode];
  return (
    <ToneBadge tone={tone}>
      {flag.mode === "default" ? `${label} (${flag.defaultEnabled ? "on" : "off"})` : label}
    </ToneBadge>
  );
}
