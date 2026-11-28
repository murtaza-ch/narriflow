"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Box, chakra, Flex, SimpleGrid, Stack, Text } from "@chakra-ui/react";
import { CheckCircle2, Send, Users } from "lucide-react";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import { NumberInput } from "@narriflow/ui/components/number-input";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { clipAspectRatioOptions, PLAN_CATALOG, socialPlatformSchema, type ClipAspectRatio, type SocialPlatform } from "@narriflow/validators";
import { featureUpgradePrompt } from "@/lib/feature-upgrade-prompt";
import { SocialPlatformMark } from "@/lib/social-platform-mark";
import { SOCIAL_PLATFORM_LABELS } from "@/lib/social-post-status";
import { ChoiceChip } from "../_shared/choice-chip";
import { UpgradeGem, useUpgrade } from "../_components/upgrade";
import { RatioIcon } from "../upload/_components/format-settings";
import type { FinishingDraft } from "./finishing-form";
import type { QueueAccount } from "./recipes-data";

function toggle<T>(values: T[], value: T, on: boolean): T[] {
  return on ? [...values.filter((entry) => entry !== value), value] : values.filter((entry) => entry !== value);
}

function FieldLabel({ htmlFor, children }: { htmlFor?: string; children: string }) {
  return (
    <chakra.label htmlFor={htmlFor} display="block" fontSize="13px" fontWeight="500" color="fg">
      {children}
    </chakra.label>
  );
}

/** The plan prompts Finishing and its review rounds raise, or null when the plan includes them. */
export function useFinishingUpgrade(available: boolean) {
  const { currentTier, openUpgrade } = useUpgrade();
  return {
    upgrade: available ? null : featureUpgradePrompt(currentTier, "campaign.operations", "Upgrade to finish clips automatically"),
    // Review rounds go out under a Business grant; below it the option explains the upgrade.
    reviewUpgrade: featureUpgradePrompt(currentTier, "review.rooms", "Upgrade to send review rounds"),
    openUpgrade,
  };
}

/** Finish: which clips to export, in which formats and resolution, and the copy to write. */
export function FinishFields({
  idPrefix,
  draft,
  format,
  onChange,
  disabled = false,
}: {
  idPrefix: string;
  draft: FinishingDraft;
  /** The Recipe's own format, which Finishing exports in until formats are picked. */
  format: ClipAspectRatio;
  onChange: (draft: FinishingDraft) => void;
  disabled?: boolean;
}) {
  const set = (patch: Partial<FinishingDraft>) => onChange({ ...draft, ...patch });
  const formats = draft.aspectRatios ?? [format];
  return (
    <Stack gap="5">
      <SimpleGrid columns={{ base: 1, sm: 2 }} gap="3">
        <Stack gap="1.5">
          <FieldLabel htmlFor={`${idPrefix}-top-clips`}>Top clips</FieldLabel>
          <NumberInput value={draft.topClips} onValueChange={(topClips) => set({ topClips })} min={1} max={10} size="sm" disabled={disabled} inputProps={{ id: `${idPrefix}-top-clips` }} />
        </Stack>
        <Stack gap="1.5">
          <FieldLabel htmlFor={`${idPrefix}-min-score`}>Minimum score</FieldLabel>
          <NumberInput value={draft.minScore} onValueChange={(minScore) => set({ minScore })} min={0} max={100} size="sm" disabled={disabled} inputProps={{ id: `${idPrefix}-min-score` }} />
        </Stack>
      </SimpleGrid>

      <Stack gap="2" role="group" aria-label="Export formats">
        <FieldLabel>Export formats</FieldLabel>
        <Flex wrap="wrap" gap="1.5">
          {clipAspectRatioOptions.map((option) => {
            const ratio = option.value as ClipAspectRatio;
            const on = formats.includes(ratio);
            return (
              <ChoiceChip key={ratio} on={on} disabled={disabled} showMark={false} onToggle={() => set({ aspectRatios: toggle(formats, ratio, !on) })}>
                <RatioIcon ratio={ratio} />
                {option.label}
              </ChoiceChip>
            );
          })}
        </Flex>
        {draft.aspectRatios ? null : (
          <Text fontSize="12px" color="fg.subtle">
            Follows the recipe&apos;s format.
          </Text>
        )}
      </Stack>

      <Stack gap="2">
        <FieldLabel>Resolution</FieldLabel>
        <SegmentedControl
          aria-label="Resolution"
          items={[
            { value: "1080p", label: "1080p" },
            { value: "720p", label: "720p" },
          ]}
          value={draft.resolution}
          onValueChange={(value) => set({ resolution: value as FinishingDraft["resolution"] })}
          disabled={disabled}
          size="sm"
          alignSelf="flex-start"
        />
        <Text fontSize="12px" color="fg.subtle">
          Your plan&apos;s resolution limit still applies.
        </Text>
      </Stack>

      <Stack gap="2" role="group" aria-label="Write post copy for">
        <FieldLabel>Write post copy for</FieldLabel>
        <Flex wrap="wrap" gap="1.5">
          {socialPlatformSchema.options.map((platform: SocialPlatform) => {
            const on = draft.copyPlatforms.includes(platform);
            return (
              <ChoiceChip key={platform} on={on} disabled={disabled} icon={<SocialPlatformMark platform={platform} size="4" />} onToggle={() => set({ copyPlatforms: toggle(draft.copyPlatforms, platform, !on) })}>
                {SOCIAL_PLATFORM_LABELS[platform]}
              </ChoiceChip>
            );
          })}
        </Flex>
      </Stack>
    </Stack>
  );
}

function DeliveryOption({
  selected,
  disabled,
  icon,
  title,
  description,
  badge,
  onSelect,
}: {
  selected: boolean;
  disabled: boolean;
  icon: ReactNode;
  title: string;
  description: ReactNode;
  badge?: ReactNode;
  onSelect: () => void;
}) {
  return (
    <chakra.button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      display="flex"
      alignItems="flex-start"
      gap="3"
      w="full"
      p="3.5"
      borderRadius="l2"
      bg={selected ? "accent.subtle" : "bg.soft"}
      textAlign="left"
      cursor={disabled ? "default" : "pointer"}
      transition="background-color 150ms ease"
      _hover={disabled ? undefined : { bg: selected ? "accent.muted" : "bg.softHover" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "accent.focusRing", outlineOffset: "2px" }}
      _motionReduce={{ transition: "none" }}
    >
      <Flex boxSize="8" flexShrink={0} align="center" justify="center" borderRadius="8px" bg={selected ? "accent.solid" : "bg.subtle"} color={selected ? "accent.contrast" : "fg.muted"}>
        {icon}
      </Flex>
      <Box minW="0" flex="1">
        <Flex align="center" gap="2">
          <Text fontSize="13.5px" fontWeight="500" color="fg">
            {title}
          </Text>
          {badge}
        </Flex>
        <Text fontSize="12.5px" color="fg.muted" mt="0.5" lineHeight="1.45">
          {description}
        </Text>
      </Box>
    </chakra.button>
  );
}

/**
 * Deliver: what happens once the clips are finished. One choice of three:
 * leave them ready to review, propose them to connected accounts' queue, or
 * send a review round under an automation grant (Business).
 */
export function DeliverFields({
  draft,
  onChange,
  queueAccounts,
  disabled = false,
}: {
  draft: FinishingDraft;
  onChange: (draft: FinishingDraft) => void;
  queueAccounts: QueueAccount[];
  disabled?: boolean;
}) {
  const { reviewUpgrade, openUpgrade } = useFinishingUpgrade(true);
  const set = (patch: Partial<FinishingDraft>) => onChange({ ...draft, ...patch });
  const reviewTier = reviewUpgrade?.tier ?? null;
  const proposing = draft.delivery === "propose_to_queue";
  return (
    <Stack gap="2" role="radiogroup" aria-label="Deliver">
      <DeliveryOption
        selected={draft.delivery === "ready_to_review"}
        disabled={disabled}
        icon={<CheckCircle2 size={15} />}
        title="Ready to review"
        description="The finished clips wait in the Project with their copy."
        onSelect={() => set({ delivery: "ready_to_review", queueAccountIds: [] })}
      />
      {queueAccounts.length === 0 && !proposing ? (
        <Flex align="center" gap="3" p="3.5" borderRadius="l2" bg="bg.soft">
          <Flex boxSize="8" flexShrink={0} align="center" justify="center" borderRadius="8px" bg="bg.subtle" color="fg.muted">
            <Send size={15} />
          </Flex>
          <Text fontSize="12.5px" color="fg.muted" lineHeight="1.45">
            <chakra.span asChild color="fg" fontWeight="500" textDecoration="underline" textUnderlineOffset="3px">
              <Link href="/settings/social-accounts">Connect a social account</Link>
            </chakra.span>{" "}
            to propose finished clips to your publishing queue.
          </Text>
        </Flex>
      ) : (
        <Stack gap="2" bg={proposing ? "bg.subtle" : undefined} borderRadius="l2">
          <DeliveryOption
            selected={proposing}
            disabled={disabled}
            icon={<Send size={15} />}
            title="Propose to my publishing queue"
            description="Each clip waits there with its copy until you accept it into a posting slot. Nothing posts on its own."
            onSelect={() =>
              set({
                delivery: "propose_to_queue",
                // One connected account is the obvious choice.
                queueAccountIds: draft.queueAccountIds.length === 0 && queueAccounts.length === 1 ? [queueAccounts[0]!.id] : draft.queueAccountIds,
              })
            }
          />
          {proposing ? (
            <Flex role="group" aria-label="Queue accounts" wrap="wrap" columnGap="4" rowGap="2" px="3.5" pb="3.5">
              {queueAccounts.map((account) => (
                <Checkbox
                  key={account.id}
                  size="sm"
                  disabled={disabled}
                  checked={draft.queueAccountIds.includes(account.id)}
                  onCheckedChange={(on) => set({ queueAccountIds: toggle(draft.queueAccountIds, account.id, on) })}
                >
                  {account.displayName} ({SOCIAL_PLATFORM_LABELS[account.platform]})
                </Checkbox>
              ))}
            </Flex>
          ) : null}
        </Stack>
      )}
      <DeliveryOption
        selected={draft.delivery === "send_review_round"}
        disabled={disabled}
        icon={<Users size={15} />}
        title="Send a review round"
        badge={reviewTier ? <UpgradeGem label={`Needs ${PLAN_CATALOG[reviewTier].name}`} /> : null}
        description={
          reviewTier
            ? `Review rounds need the ${PLAN_CATALOG[reviewTier].name} plan; without it the clips wait for you.`
            : "Sends the clips to the reviewers an Autopilot rule's grant names, once per episode. Without an active grant they wait for you."
        }
        onSelect={() => {
          if (reviewUpgrade?.tier) {
            openUpgrade(reviewUpgrade);
            return;
          }
          set({ delivery: "send_review_round", queueAccountIds: [] });
        }}
      />
      {draft.delivery === "send_review_round" && !reviewTier ? (
        <Text fontSize="12px" color="fg.muted" px="1">
          <chakra.span asChild color="fg" fontWeight="500" textDecoration="underline" textUnderlineOffset="3px">
            <Link href="/settings/automation-grants">Manage grants</Link>
          </chakra.span>
        </Text>
      ) : null}
    </Stack>
  );
}
