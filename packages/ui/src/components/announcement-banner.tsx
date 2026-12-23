import { Box, Flex, IconButton, Text } from "@chakra-ui/react";
import { Info, type LucideIcon, OctagonAlert, TriangleAlert, X } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "./button";

export type AnnouncementBannerTone = "info" | "warning" | "danger";

/** Each tone has its own shape, so it never rests on colour alone. */
const TONES: Record<AnnouncementBannerTone, { icon: LucideIcon; bg: string; fg: string; label: string }> = {
  info: { icon: Info, bg: "accent.subtle", fg: "accent.fg", label: "Announcement" },
  warning: { icon: TriangleAlert, bg: "warning.subtle", fg: "warning.fg", label: "Warning" },
  danger: { icon: OctagonAlert, bg: "danger.subtle", fg: "danger.fg", label: "Important" },
};

/** A staff announcement, as customers see it. The dashboard previews with the same component. */
export function AnnouncementBanner({
  tone,
  title,
  body,
  link,
  onDismiss,
}: {
  tone: AnnouncementBannerTone;
  title: string;
  body: string;
  /** The anchor element, label included: a framework link or a plain `<a>`. */
  link?: ReactElement;
  /** Without it the banner cannot be closed. */
  onDismiss?(): void;
}) {
  const { icon: Icon, bg, fg, label } = TONES[tone];
  return (
    <Flex role="status" aria-label={label} align="flex-start" gap="3" px={{ base: "4", md: "8" }} py="2" bg={bg}>
      <Box color={fg} mt="1" flexShrink={0} aria-hidden>
        <Icon size={15} />
      </Box>
      <Flex flex="1" minW="0" align="center" justify="space-between" gap="4" wrap="wrap">
        <Text fontSize="sm" color="fg" overflowWrap="anywhere">
          <Text as="strong" fontWeight="600" me="2">
            {title}
          </Text>
          {body}
        </Text>
        {link ? (
          <Button size="sm" variant="subtle" flexShrink={0} asChild>
            {link}
          </Button>
        ) : null}
      </Flex>
      {onDismiss ? (
        <IconButton aria-label={`Dismiss: ${title}`} size="xs" variant="ghost" flexShrink={0} onClick={onDismiss}>
          <X size={14} />
        </IconButton>
      ) : null}
    </Flex>
  );
}
