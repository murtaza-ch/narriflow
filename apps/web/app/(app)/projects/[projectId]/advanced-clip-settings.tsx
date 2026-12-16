"use client";

import { useId, useState } from "react";
import { Box, chakra, CloseButton, Drawer, Field, Flex, Grid, Stack, Text } from "@chakra-ui/react";
import { Check, Info, SlidersHorizontal } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { Select } from "@narriflow/ui/components/select";
import { Switch } from "@narriflow/ui/components/switch";
import { Textarea } from "@narriflow/ui/components/textarea";
import {
  BRAND_DEFAULT_CAPTION_PRESET_ID,
  type CaptionPresetId,
  type ClipPlatformTarget,
  type ContentPack,
} from "@narriflow/validators";
import { SocialPlatformMark } from "@/lib/social-platform-mark";
import { CaptionPresetGallery } from "../../_shared/caption-preset-gallery";
import { ClipLengthField, ClipLimitField } from "../../_shared/clip-limit-and-length-fields";
import { CLIP_LENGTHS_TOO_LONG_FIELD, clipLengthsLabel, clipLengthsThatFit, clipLengthsTooLong, clipLimitLabel, processedSeconds } from "../../_shared/clip-limit-and-lengths";
import { LANGUAGE_OPTIONS } from "../../_shared/languages";
import { InlineLabel, SettingsSection as Section, ToggleCard } from "../../_shared/settings-fields";
import type { ProcessingRange } from "../../upload/_lib/recipe-settings";
import { ProcessingTimeframeFields } from "./processing-timeframe-fields";
import { MomentSuggestions } from "../../_shared/moment-suggestions";
import { ToneChips, toneWords } from "../../_shared/tone-chips";

const platformOptions = [
  { value: "tiktok", label: "TikTok", short: "TikTok" },
  { value: "youtube_shorts", label: "YouTube Shorts", short: "Shorts" },
  { value: "instagram_reels", label: "Instagram Reels", short: "Reels" },
] as const;

const modeItems = [
  { value: "clip", label: "AI clips" },
  { value: "caption_only", label: "Caption only" },
];

const languageItems = LANGUAGE_OPTIONS.map((option) => ({
  label: option.label,
  value: option.code,
}));

interface AdvancedClipSettingsProps {
  sourceLanguageEditable: boolean;
  defaultSourceLanguageCode: string | null;
  /** Whole seconds, for the timeframe's timeline. */
  sourceDurationSec?: number | null;
  /** Where the source really ends: a 29.9 s video shows as 30 s but has no room for a 30 s clip. */
  sourceEdgeSec?: number | null;
  /** Frames from across the source, for the timeframe's film strip. */
  sourceFrames?: string[];
  defaultProcessingStartSec?: number | null;
  defaultProcessingEndSec?: number | null;
  defaultCaptionPreset?: CaptionPresetId;
  /** Sized to sit beside a `sm` action button. */
  compact?: boolean;
}

/**
 * Detection settings — rendered once per pipeline action form. The drawer is
 * NOT portaled so it stays inside the surrounding <form>. Mode submits from
 * inside it; every other value submits through the hidden inputs beside the
 * trigger.
 */
export function AdvancedClipSettings({
  sourceLanguageEditable,
  defaultSourceLanguageCode,
  sourceDurationSec = null,
  sourceEdgeSec = sourceDurationSec,
  sourceFrames = [],
  defaultProcessingStartSec = null,
  defaultProcessingEndSec = null,
  defaultCaptionPreset = BRAND_DEFAULT_CAPTION_PRESET_ID,
  compact = false,
}: AdvancedClipSettingsProps) {
  const hookLabelId = useId();
  const silencesLabelId = useId();
  const fillerLabelId = useId();
  const emojisLabelId = useId();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState("clip");
  const [languageCode, setLanguageCode] = useState(defaultSourceLanguageCode ?? "auto");
  const [maxClips, setMaxClips] = useState<ContentPack["maxClips"]>(null);
  const [clipLengthRanges, setClipLengthRanges] = useState<ContentPack["clipLengthRanges"]>(["auto"]);
  const [timeframe, setTimeframe] = useState<ProcessingRange>({
    processingStartSec: defaultProcessingStartSec,
    processingEndSec: defaultProcessingEndSec,
  });
  const [platforms, setPlatforms] = useState<ClipPlatformTarget[]>(
    platformOptions.map((option) => option.value),
  );
  const [autoHook, setAutoHook] = useState(true);
  const [removeSilences, setRemoveSilences] = useState(false);
  const [removeFillerWords, setRemoveFillerWords] = useState(false);
  const [addEmojis, setAddEmojis] = useState(false);
  const [specificMoments, setSpecificMoments] = useState("");
  const [toneConstraints, setToneConstraints] = useState("concise, conversational");
  const [captionPreset, setCaptionPreset] = useState(defaultCaptionPreset);

  const clipMode = mode === "clip";
  const videoSec = processedSeconds(sourceEdgeSec, timeframe);
  const platformSummary =
    platforms.length === platformOptions.length
      ? "All platforms"
      : platformOptions
          .filter((option) => platforms.includes(option.value))
          .map((option) => option.short)
          .join("+");
  const summary = clipMode
    ? [clipLimitLabel(maxClips), clipLengthsLabel(clipLengthsThatFit(clipLengthRanges, videoSec)) ?? "Auto length", platformSummary]
    : ["Caption only"];

  // At least one platform stays selected; the last one can't be switched off.
  function togglePlatform(value: ClipPlatformTarget) {
    setPlatforms((current) =>
      current.includes(value)
        ? current.length > 1
          ? current.filter((item) => item !== value)
          : current
        : [...current, value],
    );
  }

  return (
    <Box minW="0" maxW="full">
      {/* One control: the current settings are its label. */}
      <Button
        type="button"
        variant="subtle"
        size={compact ? "sm" : "xs"}
        maxW="full"
        aria-label={`Detection settings: ${summary.join(", ")}`}
        onClick={() => setOpen(true)}
      >
        <SlidersHorizontal size={16} aria-hidden />
        <Text as="span" ms="1.5" minW="0" truncate fontVariantNumeric="tabular-nums">
          {summary.join(" · ")}
        </Text>
      </Button>

      <input type="hidden" name="clipGenerationMode" value="best" />
      {sourceLanguageEditable && <input type="hidden" name="languageCode" value={languageCode} />}
      <input type="hidden" name="captionPreset" value={captionPreset} />
      <input type="hidden" name="addEmojis" value={String(addEmojis)} />
      {timeframe.processingStartSec === null ? null : (
        <input type="hidden" name="processingStartSec" value={timeframe.processingStartSec} />
      )}
      {timeframe.processingEndSec === null ? null : (
        <input type="hidden" name="processingEndSec" value={timeframe.processingEndSec} />
      )}
      {clipMode && (
        <>
          {maxClips === null ? null : <input type="hidden" name="maxClips" value={maxClips} />}
          {clipLengthsTooLong(clipLengthRanges, videoSec) ? <input type="hidden" name={CLIP_LENGTHS_TOO_LONG_FIELD} value="true" /> : null}
          {clipLengthRanges.map((range) => (
            <input key={range} type="hidden" name="clipLengthRanges" value={range} />
          ))}
          {platforms.map((platform) => (
            <input key={platform} type="hidden" name="platformTargets" value={platform} />
          ))}
          <input type="hidden" name="autoHook" value={String(autoHook)} />
          <input type="hidden" name="removeSilences" value={String(removeSilences)} />
          <input type="hidden" name="removeFillerWords" value={String(removeFillerWords)} />
          <input type="hidden" name="specificMoments" value={specificMoments} />
          <input type="hidden" name="toneConstraints" value={toneConstraints} />
        </>
      )}
      {/* No Portal on purpose: the mode control must stay inside the parent <form>. */}
      <Drawer.Root open={open} onOpenChange={(details) => setOpen(details.open)} size="md">
        <Drawer.Backdrop />
        <Drawer.Positioner>
          <Drawer.Content
            maxW={{ base: "100vw", md: "480px" }}
            h="100dvh"
            bg="bg.sidebar"
            display="flex"
            flexDirection="column"
          >
            <Drawer.Header px={{ base: "4", md: "6" }} py="4" flexShrink={0}>
              <Stack gap="0.5">
                <Drawer.Title fontSize="18px" fontWeight="500">
                  Detection settings
                </Drawer.Title>
                <Text color="fg.muted" fontSize="13px">
                  Applies to the next run.
                </Text>
              </Stack>
            </Drawer.Header>
            <Drawer.CloseTrigger asChild>
              <CloseButton type="button" size="sm" borderRadius="full" aria-label="Close detection settings" />
            </Drawer.CloseTrigger>

            <Drawer.Body
              p="0"
              mx={{ base: "0", md: "2" }}
              bg="bg"
              borderRadius={{ base: "0", md: "12px" }}
              overflowY="auto"
            >
              <Stack gap="8" p="5">
                <Stack gap="3">
                  <SegmentedControl
                    name="mode"
                    items={modeItems}
                    value={mode}
                    onValueChange={setMode}
                    size="md"
                    w="full"
                    css={{ "& > [data-part=item]": { flex: "1", justifyContent: "center" } }}
                  />
                  {sourceLanguageEditable && (
                    <Select
                      ariaLabel="Language"
                      items={languageItems}
                      value={languageCode}
                      onValueChange={setLanguageCode}
                      startElement={<InlineLabel>Language</InlineLabel>}
                      size="md"
                    />
                  )}
                  {!clipMode && (
                    <Flex gap="2" align="center" bg="bg.soft" borderRadius="l2" p="4" color="fg.muted">
                      <Info size={16} aria-hidden />
                      <Text fontSize="13px">
                        Your full video will be transcribed and rendered with captions.
                      </Text>
                    </Flex>
                  )}
                </Stack>

                {clipMode && (
                  <Section title="Clips">
                    <ClipLimitField value={maxClips} onChange={setMaxClips} />
                    <ClipLengthField
                      value={clipLengthRanges}
                      onChange={setClipLengthRanges}
                      videoSec={videoSec}
                    />
                  </Section>
                )}

                {clipMode && (
                  <Section title="Platforms">
                    <Grid templateColumns="repeat(3, minmax(0, 1fr))" gap="2">
                      {platformOptions.map((option) => {
                        const selected = platforms.includes(option.value);
                        return (
                          <chakra.button
                            key={option.value}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => togglePlatform(option.value)}
                            position="relative"
                            display="flex"
                            flexDirection="column"
                            alignItems="flex-start"
                            gap="3"
                            p="3"
                            borderRadius="l2"
                            bg={selected ? "accent.subtle" : "bg.soft"}
                            textAlign="left"
                            cursor="pointer"
                            transition="background-color 150ms ease"
                            _hover={{ bg: selected ? "accent.muted" : "bg.softHover" }}
                          >
                            <SocialPlatformMark platform={option.value} size="6" />
                            <Text fontSize="13px" fontWeight="500" color="fg" lineClamp={1}>
                              {option.label}
                            </Text>
                            {selected && (
                              <Flex
                                position="absolute"
                                top="2.5"
                                right="2.5"
                                boxSize="18px"
                                align="center"
                                justify="center"
                                bg="accent.solid"
                                color="accent.contrast"
                                borderRadius="full"
                              >
                                <Check size={11} strokeWidth={3} />
                              </Flex>
                            )}
                          </chakra.button>
                        );
                      })}
                    </Grid>
                  </Section>
                )}

                {clipMode && (
                  <Section title="Focus">
                    <ToggleCard
                      labelId={hookLabelId}
                      title="Start with a hook"
                      description="Prefer clips that open on an attention-grabbing line"
                    >
                      <Switch
                        checked={autoHook}
                        onCheckedChange={setAutoHook}
                        inputProps={{ "aria-labelledby": hookLabelId }}
                      />
                    </ToggleCard>
                    <ToggleCard
                      labelId={silencesLabelId}
                      title="Remove silences"
                      description="Cuts pauses where the audio is quiet"
                    >
                      <Switch
                        checked={removeSilences}
                        onCheckedChange={setRemoveSilences}
                        inputProps={{ "aria-labelledby": silencesLabelId }}
                      />
                    </ToggleCard>
                    <ToggleCard
                      labelId={fillerLabelId}
                      title="Remove filler words"
                      description="Cuts um, uh and similar sounds"
                    >
                      <Switch
                        checked={removeFillerWords}
                        onCheckedChange={setRemoveFillerWords}
                        inputProps={{ "aria-labelledby": fillerLabelId }}
                      />
                    </ToggleCard>
                    <Field.Root>
                      <Flex justify="space-between" align="center" w="full">
                        <Field.Label fontSize="13px" fontWeight="500">
                          Find a specific moment
                          <chakra.span fontWeight="400" color="fg.subtle" ml="1">
                            Optional
                          </chakra.span>
                        </Field.Label>
                        {specificMoments.length > 0 ? (
                          <Text fontSize="12px" color="fg.subtle" fontVariantNumeric="tabular-nums">
                            {specificMoments.length}/500
                          </Text>
                        ) : null}
                      </Flex>
                      <Textarea
                        value={specificMoments}
                        onChange={(event) => setSpecificMoments(event.target.value)}
                        placeholder="e.g. When they discuss pricing"
                        rows={2}
                        maxLength={500}
                        fontSize="13px"
                      />
                      <MomentSuggestions value={specificMoments} onChange={setSpecificMoments} />
                    </Field.Root>
                    <Field.Root>
                      <Field.Label fontSize="13px" fontWeight="500">
                        Tone
                      </Field.Label>
                      <ToneChips value={toneWords(toneConstraints)} onChange={(tones) => setToneConstraints(tones.join(", "))} />
                    </Field.Root>
                  </Section>
                )}

                <Stack gap="3">
                  <CaptionPresetGallery value={captionPreset} onChange={setCaptionPreset} />
                  <ToggleCard labelId={emojisLabelId} title="Add emojis" description="AI adds emojis that match what is said">
                    <Switch
                      checked={addEmojis}
                      onCheckedChange={setAddEmojis}
                      inputProps={{ "aria-labelledby": emojisLabelId }}
                    />
                  </ToggleCard>
                </Stack>

                <Box bg="bg.soft" borderRadius="l2" p="4">
                  <ProcessingTimeframeFields
                    sourceDurationSec={sourceDurationSec}
                    frames={sourceFrames}
                    value={timeframe}
                    onChange={setTimeframe}
                  />
                </Box>
              </Stack>
            </Drawer.Body>

            <Drawer.Footer px={{ base: "4", md: "6" }} py="3" flexShrink={0}>
              <Button type="button" size="sm" onClick={() => setOpen(false)}>
                Done
              </Button>
            </Drawer.Footer>
          </Drawer.Content>
        </Drawer.Positioner>
      </Drawer.Root>
    </Box>
  );
}
