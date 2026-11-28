"use client";

import { Flex, Stack, Text } from "@chakra-ui/react";
import { Switch } from "@narriflow/ui/components/switch";
import type { GenerationMode } from "@narriflow/validators";
import { SOCIAL_PLATFORM_LABELS } from "@/lib/social-post-status";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import { useFinishingUpgrade } from "../../recipes/finishing-fields";
import { describeImportFinishing } from "../_lib/import-finishing";
import type { ImportFinishing } from "../_lib/upload-recipe-form";

function FinishingUpgradeLine() {
  const { upgrade } = useFinishingUpgrade(false);
  return <PlanLimitNotice message="This recipe finishes its clips on the Pro plan. This import stops at the clips." upgrade={upgrade} />;
}

/**
 * The "Then" row under the Recipe and Brand pair: what runs after this
 * import's clips are ready ("Finish top 3 for review", with the export and
 * copy on one line under it), and a switch to skip it for this import only.
 * `blockedReason` replaces the switch when this person can't run it.
 */
export function FinishingThenRow({
  plan,
  mode,
  onSkippedChange,
  blockedReason = null,
  disabled = false,
}: {
  plan: ImportFinishing;
  mode: GenerationMode;
  onSkippedChange: (skipped: boolean) => void;
  blockedReason?: string | null;
  disabled?: boolean;
}) {
  if (plan.kind === "none") return null;
  if (plan.kind === "upgrade") return <FinishingUpgradeLine />;
  const runs = !plan.skipped && !blockedReason;
  const { label, detail } = describeImportFinishing(plan.finishing, mode, (platform) => SOCIAL_PLATFORM_LABELS[platform]);
  return (
    <Flex align="center" gap="3" px="3" py="2.5" borderRadius="l2" bg="bg.soft">
      <Stack gap="0.5" flex="1" minW="0">
        <Text fontSize="13px" fontWeight="500" color={runs ? "fg" : "fg.muted"} textDecoration={runs ? undefined : "line-through"} transition="color 160ms ease">
          {label}
        </Text>
        <Text fontSize="12px" color="fg.muted">
          {detail}
        </Text>
        {blockedReason ? (
          <Text fontSize="12px" color="fg.muted">
            {blockedReason}
          </Text>
        ) : plan.skipped ? (
          <Text fontSize="12px" color="fg.muted">
            Skipped for this import. The clips will wait for your review.
          </Text>
        ) : plan.reviewRoundsOnlyInAutopilot ? (
          <Text fontSize="12px" color="fg.muted">
            This recipe sends review rounds only from Autopilot, so this import ends ready to review.
          </Text>
        ) : null}
      </Stack>
      {blockedReason ? null : (
        <Switch
          checked={!plan.skipped}
          disabled={disabled}
          onCheckedChange={(on) => onSkippedChange(!on)}
          inputProps={{ "aria-label": "Run this recipe's finishing for this import" }}
        />
      )}
    </Flex>
  );
}
