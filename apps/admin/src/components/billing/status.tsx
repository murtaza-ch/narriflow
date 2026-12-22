import { type Tone, ToneBadge } from "../tone-badge";

const PROVIDER_STATUS: Record<string, { tone: Tone; label: string }> = {
  active: { tone: "success", label: "Active" },
  trialing: { tone: "info", label: "Trialing" },
  past_due: { tone: "warning", label: "Past due" },
  unpaid: { tone: "danger", label: "Unpaid" },
  paused: { tone: "neutral", label: "Paused" },
  incomplete: { tone: "warning", label: "Incomplete" },
  incomplete_expired: { tone: "neutral", label: "Expired" },
  canceled: { tone: "neutral", label: "Canceled" },
};

export const providerStatusLabel = (status: string) => PROVIDER_STATUS[status]?.label ?? status;

export function ProviderStatusBadge({ status, complimentary }: { status: string | null; complimentary?: boolean }) {
  if (complimentary) return <ToneBadge tone="info">Free plan</ToneBadge>;
  if (!status) return <span>—</span>;
  const known = PROVIDER_STATUS[status];
  return <ToneBadge tone={known?.tone}>{known?.label ?? status}</ToneBadge>;
}
