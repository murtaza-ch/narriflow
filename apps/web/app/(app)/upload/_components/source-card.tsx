"use client";

import { Box, chakra, Flex, Popover, Portal, Stack, Text } from "@chakra-ui/react";
import { creditsForSourceSeconds, type GenerationMode, resolvePricingTier } from "@narriflow/validators";
import { ArrowLeftRight, ChevronDown, Clock, type LucideIcon, Play, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@narriflow/ui/components/button";
import { Input } from "@narriflow/ui/components/input";
import { ModeCards } from "@/app/_components/source-composer/mode-cards";
import { creditsUpgradePrompt, uploadLengthUpgradePrompt } from "@/lib/authenticated-request-browser";
import { formatTimecode } from "@/lib/format";
import { ProcessingTimeline } from "../../_shared/processing-timeline";
import type { UpgradePrompt } from "../../_components/upgrade";

/** Credits renew at midnight UTC, so the date is read in UTC. */
const RENEWAL_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** An explicit locale so the server render and the browser agree. */
const credits = (value: number) => value.toLocaleString("en-US");

export interface PlanUsage {
  tier: string;
  usedCredits: number;
  reservedCredits: number;
  remainingCredits: number;
  /** The plan's allowance and `grantedCredits` together. */
  limitCredits: number;
  grantedCredits: number;
  maxUploadSeconds: number;
  /** When this month's credits renew. */
  renewsAt: Date | string;
}

export interface PlanFit {
  /** The line under the button: what this source uses and what is left. */
  creditLine: string;
  /** Why the plan can't take this source, or null. */
  limitMessage: string | null;
  /** The plan that would take it; null when none does. */
  upgrade: UpgradePrompt | null;
  /** True when the plan refuses the source; guidance only, admission decides. */
  blocked: boolean;
}

/**
 * Whether the Workspace's plan can take a source of this length, before anything is sent. The whole source is
 * charged, whatever part is processed, and the per-upload cap is the whole source's length too.
 */
export function planFit(usage: PlanUsage, durationSec: number | null, unknownLabel: string): PlanFit {
  const known = typeof durationSec === "number" && durationSec > 0;
  const left = usage.remainingCredits;
  const needed = known ? creditsForSourceSeconds(durationSec) : null;
  const tooLong = known && durationSec > usage.maxUploadSeconds;
  const overMonthly = needed !== null && needed > left;
  const tier = resolvePricingTier(usage.tier);
  const spent = usage.usedCredits + usage.reservedCredits;
  const { grantedCredits } = usage;
  const allowanceCredits = usage.limitCredits - grantedCredits;
  const upgrade = tooLong
    ? uploadLengthUpgradePrompt(tier, durationSec, { spentCredits: spent, requestedCredits: needed as number, grantedCredits, allowanceCredits })
    : overMonthly
      ? creditsUpgradePrompt(tier, spent, needed as number, grantedCredits, allowanceCredits)
      : null;
  const limitMessage = tooLong
    ? `This video is about ${Math.round(durationSec / 60)} min, over the ${Math.round(usage.maxUploadSeconds / 60)}-min per-upload limit on your plan.${upgrade ? "" : " Choose a shorter video."}`
    : overMonthly
      ? `This video needs ${needed} credits, but your workspace has ${left} of ${usage.limitCredits} left this month.${
          upgrade ? "" : ` Credits renew ${RENEWAL_DATE.format(new Date(usage.renewsAt))}.`
        }`
      : null;
  const remaining = `${credits(left)} of ${credits(usage.limitCredits)} left`;
  return {
    creditLine: needed === null ? `${unknownLabel} · ${remaining}` : `Uses ${credits(needed)} ${needed === 1 ? "credit" : "credits"} · ${remaining}`,
    limitMessage,
    upgrade,
    blocked: tooLong || overMonthly,
  };
}

/** "Whole video 03:27": opens the processing range. Before the length is known it says so. */
export function LengthButton({
  durationSec,
  startSec,
  endSec,
  onChange,
  frames,
  disabled = false,
  unknown = "Detecting length…",
}: {
  durationSec: number | null;
  startSec: number;
  endSec: number;
  onChange: (startSec: number, endSec: number) => void;
  frames?: string[];
  disabled?: boolean;
  unknown?: string;
}) {
  const known = typeof durationSec === "number" && durationSec > 0;
  const partial = known && (startSec > 0 || endSec < durationSec);
  return (
    <Popover.Root positioning={{ placement: "bottom-start" }}>
      <Popover.Trigger asChild>
        <chakra.button
          type="button"
          disabled={disabled || !known}
          display="inline-flex"
          alignItems="center"
          gap="1.5"
          flexShrink={0}
          h="28px"
          px="2.5"
          borderRadius="l1"
          bg="bg.soft"
          cursor="pointer"
          transition="background 120ms ease"
          _hover={{ bg: "bg.softHover" }}
          _disabled={{ cursor: "default", _hover: { bg: "bg.soft" } }}
        >
          <Clock size={12} strokeWidth={1.75} />
          <Text fontSize="12px" color="fg">
            {!known ? unknown : partial ? "Part of the video" : "Whole video"}
          </Text>
          {known ? (
            <Text textStyle="data" fontSize="12px" color="fg.muted">
              {partial ? `${formatTimecode(startSec)}–${formatTimecode(endSec)}` : formatTimecode(durationSec)}
            </Text>
          ) : null}
          {known ? <ChevronDown size={12} /> : null}
        </chakra.button>
      </Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          <Popover.Content w="min(400px, calc(100vw - 24px))" p="4">
            <ProcessingTimeline
              frames={frames}
              durationSec={durationSec}
              startSec={startSec}
              endSec={endSec}
              disabled={!known}
              hasSource
              onChange={onChange}
            />
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}

/** Where the video comes from: the service's logo (or a line icon), its name and one line of detail. */
export interface SourceSummary {
  name: string;
  detail?: string | null;
  /** A logo image (YouTube, Google Drive, Dropbox); otherwise `Icon` is drawn. */
  logo?: string | null;
  Icon?: LucideIcon;
}

/** The source row at the top of the card: a logo tile, the name and its detail, and Change. */
function SourceRow({
  source,
  onChange,
  changeDisabled,
}: {
  source: SourceSummary;
  onChange?: () => void;
  changeDisabled: boolean;
}) {
  const Icon = source.Icon;
  return (
    <Flex align="center" gap="3" p="2" pr={onChange ? "2" : "3"} bg="bg.soft" borderRadius="l2" minW="0">
      <Flex
        align="center"
        justify="center"
        flexShrink={0}
        boxSize="9"
        borderRadius="l1"
        bg="bg.panel"
        color="fg.muted"
        boxShadow="0 1px 2px rgba(0, 0, 0, 0.18)"
        aria-hidden="true"
      >
        {source.logo ? (
          <img src={source.logo} alt="" width={18} height={18} style={{ width: 18, height: 18, objectFit: "contain" }} />
        ) : Icon ? (
          <Icon size={17} strokeWidth={1.75} />
        ) : null}
      </Flex>
      <Stack gap="0" minW="0" flex="1">
        <Text fontSize="13.5px" fontWeight="550" lineHeight="1.35" color="fg" truncate>
          {source.name}
        </Text>
        {source.detail ? (
          <Text fontSize="12px" lineHeight="1.35" color="fg.subtle" truncate>
            {source.detail}
          </Text>
        ) : null}
      </Stack>
      {onChange ? (
        <Button
          size="xs"
          variant="ghost"
          color="fg.muted"
          flexShrink={0}
          gap="1.5"
          aria-label="Change source"
          disabled={changeDisabled}
          onClick={onChange}
        >
          <ArrowLeftRight size={13} strokeWidth={2} />
          Change
        </Button>
      ) : null}
    </Flex>
  );
}

/**
 * The settings card a chosen source opens, the same for a link and a file: where it comes from, what to make, the
 * video with its name and length, the Recipe and brand, then one button and what it costs.
 */
export function SourceCard({
  source,
  onChangeSource,
  changeDisabled = false,
  mode,
  onModeChange,
  modeDisabled = false,
  media,
  previewable = false,
  title,
  onTitleChange,
  titleDisabled = false,
  length,
  children,
  footer,
}: {
  source: SourceSummary;
  /** Back to the composer, keeping the mode and settings. */
  onChangeSource?: () => void;
  changeDisabled?: boolean;
  mode: GenerationMode;
  onModeChange: (mode: GenerationMode) => void;
  modeDisabled?: boolean;
  /** The thumbnail, in a MediaWell. */
  media: ReactNode;
  /** The media is a player: Preview opens it full width with its controls. */
  previewable?: boolean;
  title: string;
  onTitleChange: (title: string) => void;
  titleDisabled?: boolean;
  length: ReactNode;
  children: ReactNode;
  footer: ReactNode;
}) {
  const [previewing, setPreviewing] = useState(false);
  const mediaRef = useRef<HTMLDivElement>(null);
  const video = () => mediaRef.current?.querySelector("video") ?? null;
  function openPreview() {
    setPreviewing(true);
    video()
      ?.play()
      .catch(() => {});
  }
  function closePreview() {
    video()?.pause();
    setPreviewing(false);
  }
  // Escape closes the open player, as it would a dialog.
  useEffect(() => {
    if (!previewing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      mediaRef.current?.querySelector("video")?.pause();
      setPreviewing(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewing]);
  return (
    <Stack
      gap="5"
      w="full"
      maxW="520px"
      mx="auto"
      p={{ base: "4", md: "6" }}
      bg="bg.panel"
      borderRadius="l3"
      borderWidth="1px"
      borderColor="border.card"
      animation="fade-up"
    >
      <SourceRow source={source} onChange={onChangeSource} changeDisabled={changeDisabled} />

      <ModeCards value={mode} onChange={onModeChange} tone="app" compact disabled={modeDisabled} />

      <Flex gap="4" align={previewing ? "stretch" : "center"} direction={previewing ? "column" : "row"}>
        <Box
          position="relative"
          w={previewing ? "full" : { base: "104px", sm: "136px" }}
          flexShrink={0}
          transition="width 240ms cubic-bezier(0.2, 0.8, 0.2, 1)"
        >
          <Box
            ref={mediaRef}
            inert={!previewing || undefined}
            pointerEvents={previewing ? "auto" : "none"}
            // Collapsed, the player is a still; open, its own controls show the time, so the chip steps aside.
            css={
              previewing
                ? { "& [data-part='timecode']": { display: "none" } }
                : { "& video::-webkit-media-controls": { display: "none" } }
            }
          >
            {media}
          </Box>
          {previewing ? (
            <chakra.button
              type="button"
              aria-label="Close preview"
              position="absolute"
              top="2"
              insetInlineEnd="2"
              display="grid"
              placeItems="center"
              boxSize="8"
              borderRadius="full"
              bg="rgba(14, 16, 19, 0.6)"
              backdropFilter="blur(10px)"
              color="white"
              cursor="pointer"
              transition="background 120ms ease, transform 120ms ease"
              _hover={{ bg: "rgba(14, 16, 19, 0.8)" }}
              _active={{ transform: "scale(0.94)" }}
              onClick={closePreview}
            >
              <X size={15} strokeWidth={2.25} />
            </chakra.button>
          ) : null}
        </Box>
        <Stack flex="1" minW="0" gap="1.5" align="flex-start">
          <Input
            value={title}
            onChange={(event) => onTitleChange(event.target.value)}
            disabled={titleDisabled}
            placeholder="Give your project a name"
            aria-label="Project title"
            size="sm"
            w="full"
            px="2"
            ms="-2"
            fontSize="15px"
            fontWeight="500"
            bg="transparent"
            _hover={{ bg: "bg.soft" }}
            _focus={{ bg: "bg.soft" }}
          />
          <Flex gap="1.5" wrap="wrap" align="center">
            {length}
            {previewable && !previewing ? (
              <chakra.button
                type="button"
                display="inline-flex"
                alignItems="center"
                gap="1.5"
                h="28px"
                px="2.5"
                borderRadius="l1"
                fontSize="12px"
                color="fg.muted"
                cursor="pointer"
                transition="background 120ms ease, color 120ms ease"
                _hover={{ bg: "bg.soft", color: "fg" }}
                onClick={openPreview}
              >
                <Play size={12} />
                Preview
              </chakra.button>
            ) : null}
          </Flex>
        </Stack>
      </Flex>

      <Stack gap="3">{children}</Stack>

      <Stack gap="2.5">{footer}</Stack>
    </Stack>
  );
}

/** The card's footer: plan and error notices, the one button, and the credit line or what the button waits for. */
export function SourceCardFooter({ notices, button, line }: { notices?: ReactNode; button: ReactNode; line: ReactNode }) {
  return (
    <>
      {notices}
      {button}
      <Text fontSize="12px" color="fg.subtle" textAlign="center" fontVariantNumeric="tabular-nums">
        {line}
      </Text>
    </>
  );
}
