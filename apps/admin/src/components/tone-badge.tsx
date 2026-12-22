import { Badge } from "@chakra-ui/react";
import { Check, Circle, Info, type LucideIcon, OctagonX, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

/** Each tone has its own shape, so a state never rests on colour alone. */
export const TONE_STYLE: Record<Tone, { palette: string; icon: LucideIcon }> = {
  neutral: { palette: "gray", icon: Circle },
  info: { palette: "accent", icon: Info },
  success: { palette: "success", icon: Check },
  warning: { palette: "warning", icon: TriangleAlert },
  danger: { palette: "danger", icon: OctagonX },
};

export function ToneBadge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  const { palette, icon: Icon } = TONE_STYLE[tone];
  return (
    <Badge variant="subtle" colorPalette={palette} gap="1" px="1.5" whiteSpace="nowrap">
      <Icon size={11} aria-hidden />
      {children}
    </Badge>
  );
}
