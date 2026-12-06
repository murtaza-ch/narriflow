import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { Clock3 } from "lucide-react";
import { lowestTier } from "@narriflow/validators";
import { UpgradeButton } from "../../_components/upgrade";
import { retentionBannerCopy, type RetentionPlanEnded } from "./retention-banner-copy";

export function RetentionBanner({
  canManageBilling,
  planEnded = null,
}: {
  canManageBilling: boolean;
  /** Set when a paid plan ended and its Projects still stay. */
  planEnded?: RetentionPlanEnded | null;
}) {
  const { title, body } = retentionBannerCopy(planEnded);
  return (
    <Flex
      as="aside"
      aria-label="Project retention"
      align={{ base: "flex-start", sm: "center" }}
      justify="space-between"
      direction={{ base: "column", sm: "row" }}
      gap="4"
      borderWidth="1px"
      borderColor="border.card"
      borderRadius="l3"
      py="4"
      px={{ base: "4", md: "5" }}
      bg="bg.panel"
    >
      <Flex gap="3" align="flex-start">
        <Box color="accent.fg" pt="0.5" flexShrink={0}>
          <Clock3 size={18} strokeWidth={1.75} aria-hidden="true" />
        </Box>
        <Stack gap="1">
          <Text fontSize="14px" fontWeight="500" color="fg">
            {title}
          </Text>
          <Text fontSize="13px" color="fg.muted" lineHeight="1.55">
            {body}
          </Text>
        </Stack>
      </Flex>
      {canManageBilling ? (
        <UpgradeButton tier={lowestTier((plan) => plan.limits.projectRetentionHours === null)} flexShrink={0}>
          Keep my projects
        </UpgradeButton>
      ) : (
        <Text fontSize="12.5px" color="fg.muted" flexShrink={0}>Ask the workspace owner to upgrade.</Text>
      )}
    </Flex>
  );
}
