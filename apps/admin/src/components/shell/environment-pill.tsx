import { Box } from "@chakra-ui/react";
import { ToneBadge } from "../tone-badge";

const PILLS = {
  development: { tone: "info", label: "Development", short: "Dev" },
  production: { tone: "warning", label: "Production", short: "Prod" },
} as const;

/** Which data this is. Production is marked as the one to be careful with. */
export function EnvironmentPill({ environment }: { environment: keyof typeof PILLS }) {
  const { tone, label, short } = PILLS[environment];
  return (
    <ToneBadge tone={tone}>
      <Box as="span" display={{ base: "none", sm: "inline" }}>
        {label}
      </Box>
      <Box as="span" display={{ base: "inline", sm: "none" }}>
        {short}
      </Box>
    </ToneBadge>
  );
}
