import { Badge, Box, Flex } from "@chakra-ui/react";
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

/** A normal state: a small dot and the word, quiet enough to repeat down a table. */
export function StatusText({ children }: { children: ReactNode }) {
  return (
    <Flex as="span" display="inline-flex" align="center" gap="1.5" fontSize="13px" whiteSpace="nowrap">
      <Box as="span" boxSize="1.5" borderRadius="full" bg="fg.subtle" flexShrink={0} aria-hidden />
      {children}
    </Flex>
  );
}

/**
 * A state. Only an exception (warning, danger) or work in progress (info) is
 * filled; a healthy or ordinary one reads as quiet text.
 */
export function ToneBadge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  if (tone === "neutral" || tone === "success") return <StatusText>{children}</StatusText>;
  const { palette, icon: Icon } = TONE_STYLE[tone];
  return (
    <Badge variant="subtle" colorPalette={palette} gap="1" px="1.5" whiteSpace="nowrap">
      <Icon size={11} aria-hidden />
      {children}
    </Badge>
  );
}
