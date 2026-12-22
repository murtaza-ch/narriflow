import { Box, Flex, Text } from "@chakra-ui/react";
import type { AdminFlagMode, AdminFlagRow } from "@narriflow/validators/admin/flags";
import { formatDay } from "../../lib/format";
import { stateText } from "./form";

/** The filter's choices. */
export const MODE_LABELS: Record<AdminFlagMode, string> = {
  default: "Code default",
  off: "Off",
  on: "On for everyone",
  targeted: "Targeted",
};

/** Who changed it last, or that nobody has: the line under a flag's state. */
function sourceText(flag: AdminFlagRow, names: ReadonlyMap<string, string>): string {
  if (flag.mode === "default") return "Code default";
  const by = flag.updatedBy ? ` by ${names.get(flag.updatedBy) ?? flag.updatedBy}` : "";
  const on = flag.updatedAt ? `, ${formatDay(new Date(flag.updatedAt))}` : "";
  return `Changed${by}${on}`;
}

/** `names` maps a staff email to a name. */
export function FlagState({ flag, names }: { flag: AdminFlagRow; names: ReadonlyMap<string, string> }) {
  const on = flag.mode === "default" ? flag.defaultEnabled : flag.mode !== "off";
  return (
    <Box minW="0">
      <Flex align="center" gap="1.5">
        <Box
          boxSize="2"
          borderRadius="full"
          flexShrink={0}
          bg={on ? "accent.solid" : "transparent"}
          borderWidth="1.5px"
          borderColor={on ? "accent.solid" : "fg.subtle"}
          aria-hidden
        />
        <Text whiteSpace="normal" color={on ? "fg" : "fg.muted"}>
          {stateText(flag)}
        </Text>
      </Flex>
      <Text fontSize="12px" lineHeight="16px" color="fg.muted" ps="3.5" whiteSpace="normal">
        {sourceText(flag, names)}
      </Text>
    </Box>
  );
}
