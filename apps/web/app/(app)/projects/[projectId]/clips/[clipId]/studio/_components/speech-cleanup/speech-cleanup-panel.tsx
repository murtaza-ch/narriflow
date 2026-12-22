"use client";

import type { ReactNode } from "react";
import { Box, Flex, Kbd, Slider, Stack, Text, VisuallyHidden } from "@chakra-ui/react";
import { AlertTriangle, AudioLines, Check, ChevronLeft, ChevronRight, Headphones, Info, Play, Sparkles, Square } from "lucide-react";
import { Spinner } from "@narriflow/ui/components/spinner";
import {
  SPEECH_CLEANUP_MAX_PAUSE_SEC,
  SPEECH_CLEANUP_MIN_PAUSE_SEC,
  cleanupWordsText,
  type RuleFillerCategory,
  type SpeechCleanupCategory,
  type SpeechCleanupProposalItem,
} from "@narriflow/validators";
import {
  BAD_TAKES_HINT,
  FILLER_HINT,
  FILLER_LEVELS,
  PAUSE_LEVELS,
  RULE_FILLER_OPTIONS,
  rulePauseSeconds,
  rulePausesAt,
} from "../../../../../../../_shared/speech-cleanup-options";
import { useStudio } from "../studio-shell";
import { PANEL_PX, PanelEmpty, PanelSegmented, studioSliderCss } from "../tool-panels/panel-ui";
import { PanelSwitch } from "../tool-panels/caption-controls";
import { useSpeechCleanup, type SpeechCleanupReview } from "./speech-cleanup-provider";
import {
  CATEGORY_STYLES,
  FALLBACK_COPY,
  aiNeedsAnalysis,
  emptyCleanupCopy,
  pauseChipLabel,
  ruleCategoryOptions,
  summaryLine,
  type AnalyzeFailure,
  type CostChip,
} from "./speech-cleanup-review";

// The Speech cleanup panel (plan D1): AI cleanup or Rule-based settings, then one review of every
// proposed cut, item by item or by category, before a single Apply. The transcript strikes the same
// items while this panel is open.

export function SpeechCleanupPanel() {
  const review = useSpeechCleanup();
  if (!review) return null;
  return <PanelBody review={review} />;
}

function PanelBody({ review }: { review: SpeechCleanupReview }) {
  const { state, dispatch, proposal } = review;
  const { mode } = state.settings;
  const reviewing = proposal !== null && proposal.items.length > 0;
  return (
    <Flex direction="column" minH="full">
      <Stack gap="5" px={PANEL_PX} pb="5" flex="1">
        <PanelSegmented
          ariaLabel="Cleanup mode"
          value={mode}
          onChange={(next) => dispatch({ type: "mode", mode: next })}
          items={[
            { value: "ai", label: (<><Sparkles size={13} aria-hidden /> AI cleanup</>), title: "AI finds fillers, false starts and bad takes" },
            { value: "rule", label: "Rule-based", title: "Free: pauses and the filler words a list knows" },
          ]}
        />
        <Notices review={review} />
        {mode === "ai" ? <AiSettings review={review} /> : <RuleSettings review={review} />}
        {state.applied ? <AppliedNote applied={state.applied} /> : null}
        <AlreadyCut review={review} />
        {reviewing ? <ReviewSection review={review} /> : <EmptyReview review={review} />}
        <Announcer review={review} />
      </Stack>
      {reviewing ? <ApplyFooter review={review} /> : null}
    </Flex>
  );
}

// ─── Settings ────────────────────────────────────────────────────────────────

function Field({ label, aside, hint, children }: { label: string; aside?: ReactNode; hint?: ReactNode; children?: ReactNode }) {
  return (
    <Stack gap="2">
      <Flex align="center" justify="space-between" gap="3" minH="20px">
        <Text fontSize="13px" fontWeight="500" color="studio.fg">
          {label}
        </Text>
        {aside}
      </Flex>
      {children}
      {hint ? (
        <Text fontSize="12px" color="studio.fgSubtle" lineHeight="1.5">
          {hint}
        </Text>
      ) : null}
    </Stack>
  );
}

function usePausesMeasured(): boolean {
  return useStudio("speechCleanupSeed").speechCleanupSeed?.pauseRanges != null;
}

const UNMEASURED_HINT = "Pause removal needs this video's audio measured. Import the video again to turn it on.";
/** The clip was trimmed past the audio measured when it was opened (`SpeechCleanupReview.partlyUnmeasured`). */
const PARTLY_UNMEASURED_HINT = "The footage added by your trim isn't measured yet, so no pauses are cut there. Reopen the clip to measure it.";

function pauseHint(measured: boolean, review: SpeechCleanupReview): string | undefined {
  if (!measured) return UNMEASURED_HINT;
  return review.partlyUnmeasured ? PARTLY_UNMEASURED_HINT : undefined;
}

function AiSettings({ review }: { review: SpeechCleanupReview }) {
  const { state, dispatch } = review;
  const { ai } = state.settings;
  const measured = usePausesMeasured();
  return (
    <Stack gap="4">
      <Field label="Pauses" hint={pauseHint(measured, review)}>
        <PanelSegmented
          ariaLabel="Pauses"
          size="sm"
          value={measured ? ai.pauses : "off"}
          onChange={(pauses) => dispatch({ type: "ai", patch: { pauses } })}
          items={PAUSE_LEVELS.map((level) => ({ ...level, disabled: !measured && level.value !== "off" }))}
        />
      </Field>
      <Field label="Filler words" hint={FILLER_HINT[ai.fillers]}>
        <PanelSegmented ariaLabel="Filler words" size="sm" value={ai.fillers} onChange={(fillers) => dispatch({ type: "ai", patch: { fillers } })} items={FILLER_LEVELS} />
      </Field>
      <Field
        label="Bad takes"
        aside={<PanelSwitch label="Remove bad takes" checked={ai.badTakes} onChange={(badTakes) => dispatch({ type: "ai", patch: { badTakes } })} />}
        hint={BAD_TAKES_HINT}
      />
      {aiNeedsAnalysis(ai) ? <AnalyzeBar review={review} /> : null}
    </Stack>
  );
}

function RuleSettings({ review }: { review: SpeechCleanupReview }) {
  const { state, dispatch, proposal } = review;
  const { rule } = state.settings;
  const measured = usePausesMeasured();
  const pausesOn = measured && rule.pauses !== "off";
  const seconds = rulePauseSeconds(rule.pauses);
  const counts = new Map<SpeechCleanupCategory, number>();
  for (const item of proposal?.items ?? []) counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
  const pauseCount = counts.get("pause") ?? 0;
  return (
    <Stack gap="4">
      <Field
        label="Pauses"
        aside={measured ? <PanelSwitch label="Remove pauses" checked={pausesOn} onChange={(on) => dispatch({ type: "rule-pauses", pauses: on ? rulePausesAt(seconds) : "off" })} /> : null}
        hint={pauseHint(measured, review)}
      >
        {measured ? (
          <Stack gap="2" opacity={pausesOn ? 1 : 0.5} transition="opacity 120ms ease">
            <Flex justify="space-between" align="baseline">
              <Text fontSize="12.5px" color="studio.fgMuted">
                Remove pauses longer than
              </Text>
              <Text fontSize="13px" fontWeight="500" color="studio.fg" fontVariantNumeric="tabular-nums">
                {seconds.toFixed(1)} s
              </Text>
            </Flex>
            <Slider.Root
              value={[seconds]}
              min={SPEECH_CLEANUP_MIN_PAUSE_SEC}
              max={SPEECH_CLEANUP_MAX_PAUSE_SEC}
              step={0.1}
              disabled={!pausesOn}
              onValueChange={(event) => dispatch({ type: "rule-pauses", pauses: rulePausesAt(event.value[0]!) })}
              size="sm"
              css={studioSliderCss}
              aria-label={["Shortest pause to remove"]}
              getAriaValueText={({ value }) => `${value.toFixed(1)} seconds`}
            >
              <Slider.Control>
                <Slider.Track>
                  <Slider.Range />
                </Slider.Track>
                <Slider.Thumbs />
              </Slider.Control>
            </Slider.Root>
            <Text fontSize="12px" color="studio.fgSubtle" fontVariantNumeric="tabular-nums" aria-live="polite">
              {pausesOn ? (pauseCount === 0 ? "No pauses that long" : `${pauseCount} ${pauseCount === 1 ? "pause" : "pauses"} found`) : "Pauses stay"}
            </Text>
          </Stack>
        ) : null}
      </Field>
      <Field label="Filler words">
        <Stack gap="0.5" role="group" aria-label="Filler words to remove">
          {ruleCategoryOptions(counts).map((category) => (
            <CategoryCheck
              key={category}
              category={category}
              hint={RULE_FILLER_OPTIONS.find((option) => option.value === category)?.hint}
              count={counts.get(category) ?? 0}
              checked={rule.fillers.includes(category)}
              onChange={(on) => dispatch({ type: "rule-category", category, on })}
            />
          ))}
        </Stack>
      </Field>
    </Stack>
  );
}

function CategoryDot({ category, size = "8px" }: { category: SpeechCleanupCategory; size?: string }) {
  return <Box boxSize={size} flexShrink={0} borderRadius="full" bg={CATEGORY_STYLES[category].color} aria-hidden />;
}

function CategoryCheck({ category, hint, count, checked, onChange }: { category: RuleFillerCategory; hint?: string; count: number; checked: boolean; onChange: (on: boolean) => void }) {
  const label = CATEGORY_STYLES[category].label;
  return (
    <Flex
      as="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={`${label}, ${count} found`}
      align="center"
      gap="2.5"
      h="36px"
      px="2"
      mx="-2"
      borderRadius="8px"
      bg="transparent"
      border="none"
      textAlign="start"
      cursor="pointer"
      transition="background 120ms ease"
      _hover={{ bg: "studio.subtle" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "-2px" }}
      onClick={() => onChange(!checked)}
    >
      <Flex
        boxSize="16px"
        flexShrink={0}
        align="center"
        justify="center"
        borderRadius="4px"
        bg={checked ? "studio.accent" : "transparent"}
        borderWidth="1.5px"
        borderColor={checked ? "studio.accent" : "studio.borderControl"}
        color="white"
        transition="background 120ms ease, border-color 120ms ease"
        aria-hidden
      >
        {checked ? <Check size={11} strokeWidth={3} /> : null}
      </Flex>
      <CategoryDot category={category} />
      <Text fontSize="13px" color="studio.fg" flexShrink={0}>
        {label}
      </Text>
      {hint ? (
        <Text fontSize="12px" color="studio.fgSubtle" truncate>
          {hint}
        </Text>
      ) : null}
      <Text ms="auto" fontSize="12px" color={count > 0 ? "studio.fgMuted" : "studio.fgSubtle"} fontVariantNumeric="tabular-nums">
        {count}
      </Text>
    </Flex>
  );
}

// ─── Analyze ─────────────────────────────────────────────────────────────────

function CostPill({ cost }: { cost: CostChip }) {
  const content =
    cost.kind === "credits"
      ? `${cost.credits} ${cost.credits === 1 ? "credit" : "credits"}`
      : cost.kind === "cached"
        ? "Already analyzed — free"
        : cost.kind === "refused"
          ? "Not enough credits"
          : "Free";
  return (
    <Flex
      align="center"
      gap="1"
      h="22px"
      px="2"
      flexShrink={0}
      borderRadius="full"
      bg={cost.kind === "refused" ? "studio.subtle" : "studio.raised"}
      color={cost.kind === "refused" ? "studio.danger" : "studio.fgMuted"}
      fontSize="11.5px"
      fontWeight="500"
      fontVariantNumeric="tabular-nums"
      whiteSpace="nowrap"
    >
      {cost.kind === "cached" ? <Check size={11} strokeWidth={2.5} aria-hidden /> : null}
      {content}
    </Flex>
  );
}

function analyzeLabel(review: SpeechCleanupReview): string {
  if (review.state.request.status === "saving") return "Saving your edits…";
  if (review.state.request.status === "analyzing") return "Analyzing…";
  if (review.freshness === "stale") return "Analyze again";
  return "Analyze";
}

function AnalyzeBar({ review }: { review: SpeechCleanupReview }) {
  const { freshness, busy, readOnly, cost } = review;
  if (freshness === "fresh") {
    const analysis = review.state.analysis!;
    return (
      <Flex align="center" gap="2" px="3" py="2.5" bg="studio.subtle" borderRadius="10px" role="status">
        <Flex boxSize="18px" align="center" justify="center" borderRadius="full" bg="studio.raised" color="studio.fg" flexShrink={0} aria-hidden>
          <Check size={11} strokeWidth={3} />
        </Flex>
        <Text fontSize="12.5px" color="studio.fgMuted" flex="1">
          {analysis.status === "nothing" ? "Analyzed: no fillers or bad takes" : "Analyzed. Levels switch instantly, free."}
        </Text>
        {/* A replay is free and says so; every first analysis is charged, at any settings and even when it finds nothing. */}
        <CostPill cost={analysis.cached ? { kind: "cached" } : analysis.credits === 0 ? { kind: "free" } : { kind: "credits", credits: analysis.credits }} />
      </Flex>
    );
  }
  const disabled = busy || readOnly;
  return (
    <Stack gap="2">
      <Flex
        as="button"
        w="full"
        h="44px"
        px="4"
        align="center"
        gap="2"
        borderRadius="10px"
        border="none"
        bg="studio.fg"
        color="studio.canvas"
        fontSize="14px"
        fontWeight="500"
        cursor={busy ? "progress" : readOnly ? "not-allowed" : "pointer"}
        opacity={readOnly ? 0.45 : 1}
        aria-disabled={disabled}
        aria-busy={busy}
        transition="opacity 120ms ease"
        _hover={disabled ? undefined : { opacity: 0.9 }}
        _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" }}
        onClick={disabled ? undefined : () => void review.analyze()}
      >
        {busy ? <Spinner size="sm" color="studio.canvas" /> : <Sparkles size={15} aria-hidden />}
        <Text as="span" flex="1" textAlign="start">
          {analyzeLabel(review)}
        </Text>
        {busy ? null : <CostPill cost={cost} />}
      </Flex>
      <Text fontSize="12px" color="studio.fgSubtle" lineHeight="1.5">
        AI cleanup costs 1 credit per started clip-minute for each analysis. Failed analyses are free; changing levels afterwards is free. Nothing changes until you Apply.
      </Text>
    </Stack>
  );
}

// ─── Notices ─────────────────────────────────────────────────────────────────

function Notice({ tone = "info", children, action }: { tone?: "info" | "warning"; children: ReactNode; action?: ReactNode }) {
  return (
    <Flex gap="2.5" px="3" py="2.5" bg="studio.subtle" borderRadius="10px" align="flex-start" role={tone === "warning" ? "alert" : "status"}>
      <Box color={tone === "warning" ? "studio.danger" : "studio.fgMuted"} mt="1px" flexShrink={0} aria-hidden>
        {tone === "warning" ? <AlertTriangle size={14} /> : <Info size={14} />}
      </Box>
      <Stack gap="2" flex="1" minW="0">
        <Text fontSize="12.5px" color="studio.fgMuted" lineHeight="1.5">
          {children}
        </Text>
        {action}
      </Stack>
    </Flex>
  );
}

function SoftAction({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <Flex
      as="button"
      alignSelf="flex-start"
      align="center"
      gap="1.5"
      h="28px"
      px="2.5"
      borderRadius="8px"
      border="none"
      bg="studio.raised"
      color="studio.fg"
      fontSize="12px"
      fontWeight="500"
      cursor={disabled ? "not-allowed" : "pointer"}
      opacity={disabled ? 0.45 : 1}
      aria-disabled={disabled}
      _hover={disabled ? undefined : { bg: "studio.borderStrong" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
      onClick={disabled ? undefined : onClick}
    >
      {children}
    </Flex>
  );
}

function failureCopy(failure: AnalyzeFailure): string {
  switch (failure.reason) {
    case "credits":
      return `${failure.message ?? "Not enough credits to analyze this clip."} Rule-based cleanup is free.`;
    case "save":
      return failure.message ?? "Couldn’t save your latest edits, so nothing was analyzed. Try again.";
    case "conflict":
      return "The clip changed while it was being analyzed. Analyze again to review the latest version.";
    case "busy":
      return "This clip is still being analyzed in another tab or window. Try again in a moment; that analysis is free to reuse.";
    case "transcript":
      return "This clip's transcript isn't ready yet, so it can't be analyzed. Try again once transcription finishes.";
    case "request":
      return failure.message ?? "Couldn’t analyze this clip. Check your connection and try again.";
  }
}

function Notices({ review }: { review: SpeechCleanupReview }) {
  const { state, dispatch, freshness } = review;
  const notices: ReactNode[] = [];
  if (state.fallback && state.settings.mode === "rule") {
    notices.push(
      <Notice key="fallback">
        {FALLBACK_COPY[state.fallback]} No credits were charged; Rule-based cleanup is shown instead.
      </Notice>,
    );
  }
  if (state.request.status === "failed") {
    const failure = state.request.failure;
    notices.push(
      <Notice
        key="failed"
        tone="warning"
        action={
          failure.reason === "credits" ? (
            <SoftAction onClick={() => dispatch({ type: "mode", mode: "rule" })}>Use Rule-based</SoftAction>
          ) : state.settings.mode === "ai" ? (
            <SoftAction onClick={() => void review.analyze()} disabled={review.busy || review.readOnly}>
              {failure.reason === "conflict" ? "Analyze again" : "Try again"}
            </SoftAction>
          ) : null
        }
      >
        {failureCopy(failure)}
      </Notice>,
    );
  }
  if (state.settings.mode === "ai" && freshness === "fresh" && review.unmatched > 0) {
    notices.push(
      <Notice key="unmatched" tone="warning">
        {review.unmatched === 1 ? "1 AI suggestion no longer matches" : `${review.unmatched} AI suggestions no longer match`} this clip’s words, so{" "}
        {review.unmatched === 1 ? "it isn’t" : "they aren’t"} offered.
      </Notice>,
    );
  }
  if (state.settings.mode === "ai" && freshness === "fresh" && review.retakesGone > 0) {
    notices.push(
      <Notice key="retakes-gone">
        {review.retakesGone === 1 ? "1 bad take isn’t" : `${review.retakesGone} bad takes aren’t`} offered: the take that replaces{" "}
        {review.retakesGone === 1 ? "it" : "them"} is already cut.
      </Notice>,
    );
  }
  if (state.settings.mode === "ai" && review.summary?.aiOverLimit) {
    notices.push(
      <Notice
        key="over-limit"
        tone="warning"
        action={<SoftAction onClick={() => dispatch({ type: "mode", mode: "rule" })}>Use Rule-based</SoftAction>}
      >
        AI cleanup would remove more than 30% of this clip, so its cuts are left out. Keep some of them, or use Rule-based cleanup.
      </Notice>,
    );
  }
  if (state.settings.mode === "ai" && freshness === "stale" && state.request.status !== "failed") {
    notices.push(
      <Notice key="stale" tone="warning">
        The clip changed since it was analyzed, so its AI suggestions are hidden. Analyze again to review them.
      </Notice>,
    );
  }
  return notices.length > 0 ? <Stack gap="2">{notices}</Stack> : null;
}

function AppliedNote({ applied }: { applied: { cuts: number; removedSec: number } }) {
  return (
    <Flex gap="2.5" px="3" py="2.5" bg="studio.subtle" borderRadius="10px" align="center" role="status">
      <Flex boxSize="20px" align="center" justify="center" borderRadius="full" bg="studio.accent" color="white" flexShrink={0} aria-hidden>
        <Check size={12} strokeWidth={3} />
      </Flex>
      <Text fontSize="12.5px" color="studio.fgMuted" lineHeight="1.5">
        <Text as="span" color="studio.fg" fontWeight="500">
          Applied −{applied.removedSec.toFixed(1)} s
        </Text>{" "}
        in {applied.cuts} {applied.cuts === 1 ? "cut" : "cuts"}. Undo restores it in one step.
      </Text>
    </Flex>
  );
}

/** What an AI analysis of this clip already cut (at generation or an earlier Apply), apart from the
 *  new proposals below it. */
function AlreadyCut({ review }: { review: SpeechCleanupReview }) {
  if (review.applied.length === 0) return null;
  return (
    <Stack gap="1" px="3" py="2.5" bg="studio.subtle" borderRadius="10px" role="group" aria-label="Already cut by AI cleanup">
      <Text fontSize="12.5px" fontWeight="500" color="studio.fgMuted">
        Already cut by AI cleanup
      </Text>
      {review.applied.map((row) => (
        <Flex key={row.category} align="center" gap="2.5" h="26px">
          <CategoryDot category={row.category} />
          <Text fontSize="12.5px" color="studio.fg" truncate>
            {CATEGORY_STYLES[row.category].label}
          </Text>
          <Text ms="auto" fontSize="12px" color="studio.fgMuted" fontVariantNumeric="tabular-nums" flexShrink={0}>
            {row.count}
          </Text>
        </Flex>
      ))}
    </Stack>
  );
}

function EmptyReview({ review }: { review: SpeechCleanupReview }) {
  const { proposal, state, busy, freshness } = review;
  if (busy) {
    return (
      <Flex align="center" gap="3" px="4" py="5" bg="studio.subtle" borderRadius="12px" role="status" aria-live="polite">
        <Spinner size="sm" color="studio.fgMuted" />
        <Text fontSize="13px" color="studio.fgMuted">
          {state.request.status === "saving" ? "Saving your edits first…" : "Listening for fillers, false starts and bad takes…"}
        </Text>
      </Flex>
    );
  }
  if (!proposal || proposal.status === "off") return null;
  // Before an analysis the AI has nothing to show yet; the Analyze bar says what to do.
  if (state.settings.mode === "ai" && aiNeedsAnalysis(state.settings.ai) && freshness !== "fresh") return null;
  if (state.applied) return null;
  const copy = emptyCleanupCopy(state.settings, freshness === "fresh" ? state.analysis!.items : null);
  return (
    <PanelEmpty icon={<AudioLines size={18} />} title={copy.title}>
      {copy.detail}
    </PanelEmpty>
  );
}

// ─── Review ──────────────────────────────────────────────────────────────────

function formatClipTime(sec: number): string {
  const safe = Math.max(0, sec);
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${(safe - minutes * 60).toFixed(1).padStart(4, "0")}`;
}

function ReviewSection({ review }: { review: SpeechCleanupReview }) {
  return (
    <Stack gap="4">
      <SummaryCard review={review} />
      <ItemCard review={review} />
      <CategoryList review={review} />
      <KeyHints />
    </Stack>
  );
}

function SummaryCard({ review }: { review: SpeechCleanupReview }) {
  const { summary, audition, canListen } = review;
  if (!summary) return null;
  const previewing = audition.id === "preview" && audition.status !== "idle";
  return (
    <Box position="relative" px="4" py="3.5" bg="studio.subtle" borderRadius="12px" overflow="hidden">
      <Flex align="center" justify="space-between" gap="3">
        <Box minW="0">
          <Text fontSize="22px" fontWeight="600" color="studio.fg" lineHeight="1.2" letterSpacing="-0.01em" fontVariantNumeric="tabular-nums">
            −{summary.removedSec.toFixed(1)} s
          </Text>
          <Text mt="0.5" fontSize="12.5px" color="studio.fgMuted" fontVariantNumeric="tabular-nums">
            −{Math.round(summary.percent)}% · {summary.cuts.length} {summary.cuts.length === 1 ? "cut" : "cuts"} · {summary.removedItems} of {summary.totalItems} removed
          </Text>
        </Box>
        <Flex
          as="button"
          align="center"
          gap="1.5"
          h="32px"
          px="3"
          flexShrink={0}
          borderRadius="8px"
          border="none"
          bg={previewing ? "studio.accentSubtle" : "studio.raised"}
          color={previewing ? "studio.accentFg" : "studio.fg"}
          fontSize="12.5px"
          fontWeight="500"
          cursor={canListen ? "pointer" : "not-allowed"}
          opacity={canListen ? 1 : 0.45}
          aria-disabled={!canListen}
          aria-pressed={previewing}
          title={canListen ? "Play the clip with these cuts, without applying them" : "The video is still loading"}
          transition="background 120ms ease, color 120ms ease"
          _hover={canListen ? { bg: previewing ? "studio.accentSubtle" : "studio.borderStrong" } : undefined}
          _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
          onClick={canListen ? review.preview : undefined}
        >
          {previewing ? <Square size={11} fill="currentColor" aria-hidden /> : <Play size={12} fill="currentColor" aria-hidden />}
          {previewing ? "Stop" : "Preview"}
        </Flex>
      </Flex>
      {summary.skippedItemIds.length > 0 ? (
        <Text mt="2" fontSize="12px" color="studio.fgSubtle" lineHeight="1.5">
          {summary.skippedItemIds.length === 1 ? "1 item is kept" : `${summary.skippedItemIds.length} items are kept`}: the words{" "}
          {summary.skippedItemIds.length === 1 ? "it repeats are" : "they repeat are"} removed too.
        </Text>
      ) : null}
      {summary.truncated ? (
        <Text mt="2" fontSize="12px" color="studio.fgSubtle" lineHeight="1.5">
          A clip holds up to 500 cuts, so the shortest pauses stay.
        </Text>
      ) : null}
      {previewing ? <ProgressLine progress={audition.progress} /> : null}
    </Box>
  );
}

function ProgressLine({ progress }: { progress: number }) {
  return (
    <Box position="absolute" insetInline="0" bottom="0" h="2px" bg="studio.raised" aria-hidden>
      <Box h="full" bg="studio.accent" style={{ width: `${Math.round(progress * 100)}%` }} transition="width 120ms linear" />
    </Box>
  );
}

/** A few words either side of an item, so it reads in its sentence. */
function itemContext(review: SpeechCleanupReview, item: SpeechCleanupProposalItem): { before: string; after: string } {
  const words = review.proposal?.context.words ?? [];
  const first = item.wordIds[0];
  const last = item.wordIds.at(-1);
  const startIndex = first ?? words.findIndex((word) => word.startSec >= item.endSec - 0.05);
  const beforeEnd = startIndex === -1 ? words.length : startIndex;
  const afterStart = last !== undefined ? last + 1 : beforeEnd;
  const tail = item.category === "bad_take" ? 10 : 6;
  return {
    before: cleanupWordsText(words.slice(Math.max(0, beforeEnd - 6), beforeEnd)),
    after: cleanupWordsText(words.slice(afterStart, afterStart + tail)),
  };
}

function ItemCard({ review }: { review: SpeechCleanupReview }) {
  const { current, proposal, removed, skipped, audition, canListen, readOnly } = review;
  if (!current || !proposal) return null;
  const { item, index } = current;
  const style = CATEGORY_STYLES[item.category];
  const isKeptBadTake = skipped.has(item.id);
  // What the clip will play: a chosen bad take whose retake is removed too stays.
  const isRemoved = removed.has(item.id) && !isKeptBadTake;
  const { before, after } = itemContext(review, item);
  const listening = audition.id === item.id && audition.status !== "idle" ? audition.variant : null;
  const offset = proposal.context.input.window.startSec;
  return (
    <Stack gap="3" px="4" py="3.5" bg="studio.subtle" borderRadius="12px" aria-label={`Item ${index + 1} of ${proposal.items.length}`} role="group">
      <Flex align="center" gap="2">
        <Flex align="center" gap="1.5" h="22px" px="2" borderRadius="full" bg={`${style.color}/15`} flexShrink={0}>
          <CategoryDot category={item.category} size="6px" />
          <Text fontSize="11.5px" fontWeight="600" color={style.color}>
            {style.label}
          </Text>
        </Flex>
        <Text fontSize="12px" color="studio.fgSubtle" fontVariantNumeric="tabular-nums">
          {formatClipTime(item.startSec - offset)}
        </Text>
        <Flex ms="auto" align="center" gap="1">
          <Text fontSize="12px" color="studio.fgMuted" fontVariantNumeric="tabular-nums" me="1">
            {index + 1} of {proposal.items.length}
          </Text>
          <IconButton label="Previous (K)" onClick={() => review.step(-1)}>
            <ChevronLeft size={15} />
          </IconButton>
          <IconButton label="Next (J)" onClick={() => review.step(1)}>
            <ChevronRight size={15} />
          </IconButton>
        </Flex>
      </Flex>

      <Text fontSize="14px" lineHeight="1.65" color="studio.fgMuted" lang={proposal.context.input.languageCode ?? undefined} dir="auto">
        {before ? <>…{before} </> : null}
        {item.category === "pause" ? (
          <PauseChip item={item} removed={isRemoved} />
        ) : (
          <Text
            as="span"
            px="0.5"
            borderRadius="3px"
            bg={isRemoved ? `${style.color}/15` : "transparent"}
            color={isRemoved ? "studio.fgSubtle" : "studio.fg"}
            textDecoration={isRemoved ? "line-through" : "underline dotted"}
            textDecorationColor={style.color}
            textDecorationThickness={isRemoved ? "2px" : "1.5px"}
            textUnderlineOffset="3px"
          >
            {item.text}
          </Text>
        )}
        {after ? <> {after}…</> : null}
      </Text>
      {isKeptBadTake ? (
        <Text fontSize="12px" color="studio.fgSubtle" lineHeight="1.5">
          Kept: the take that replaces it is removed too, so cutting it would leave neither.
        </Text>
      ) : null}

      <Flex align="center" gap="2" wrap="wrap">
        <ListenButton
          active={listening === "after"}
          disabled={!canListen}
          label={isRemoved ? "Listen with this cut" : "Listen"}
          onClick={() => review.listen(item, "after")}
        />
        <ListenButton active={listening === "before"} disabled={!canListen} label="Original" quiet onClick={() => review.listen(item, "before")} />
        <Box ms="auto" w="148px">
          <PanelSegmented
            ariaLabel={`${style.label}: keep or remove`}
            size="sm"
            value={isRemoved ? "remove" : "keep"}
            onChange={(choice) => {
              if (!readOnly) review.decide(item, choice === "remove");
            }}
            items={[
              { value: "keep", label: "Keep", title: "Keep (Enter)", disabled: readOnly },
              { value: "remove", label: "Remove", title: "Remove (X)", disabled: readOnly },
            ]}
          />
        </Box>
      </Flex>
      {listening ? <ProgressLineInline progress={audition.progress} /> : null}
    </Stack>
  );
}

function ProgressLineInline({ progress }: { progress: number }) {
  return (
    <Box h="2px" bg="studio.raised" borderRadius="full" overflow="hidden" aria-hidden>
      <Box h="full" bg="studio.accent" style={{ width: `${Math.round(progress * 100)}%` }} transition="width 120ms linear" />
    </Box>
  );
}

/** "1.9 s → 0.3 s", isolated so the arrow reads left to right inside right-to-left text. */
export function PauseChip({ item, removed }: { item: SpeechCleanupProposalItem; removed: boolean }) {
  const style = CATEGORY_STYLES.pause;
  return (
    <Box
      as="bdi"
      dir="ltr"
      display="inline-flex"
      alignItems="center"
      gap="1"
      h="20px"
      px="1.5"
      mx="0.5"
      verticalAlign="text-bottom"
      borderRadius="6px"
      bg={removed ? `${style.color}/15` : "studio.raised"}
      color={removed ? style.color : "studio.fgSubtle"}
      fontSize="11px"
      fontWeight="500"
      fontVariantNumeric="tabular-nums"
      whiteSpace="nowrap"
    >
      {removed ? pauseChipLabel(item) : `${(item.gapSec ?? item.endSec - item.startSec).toFixed(1)} s pause`}
    </Box>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <Flex
      as="button"
      aria-label={label}
      title={label}
      boxSize="26px"
      align="center"
      justify="center"
      borderRadius="7px"
      border="none"
      bg="transparent"
      color="studio.fgMuted"
      cursor="pointer"
      _hover={{ bg: "studio.raised", color: "studio.fg" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
      onClick={onClick}
    >
      {children}
    </Flex>
  );
}

function ListenButton({ active, disabled, label, quiet = false, onClick }: { active: boolean; disabled: boolean; label: string; quiet?: boolean; onClick: () => void }) {
  return (
    <Flex
      as="button"
      align="center"
      gap="1.5"
      h="28px"
      px="2.5"
      borderRadius="8px"
      border="none"
      bg={active ? "studio.accentSubtle" : quiet ? "transparent" : "studio.raised"}
      color={active ? "studio.accentFg" : quiet ? "studio.fgMuted" : "studio.fg"}
      fontSize="12px"
      fontWeight="500"
      cursor={disabled ? "not-allowed" : "pointer"}
      opacity={disabled ? 0.45 : 1}
      aria-disabled={disabled}
      aria-pressed={active}
      transition="background 120ms ease, color 120ms ease"
      _hover={disabled || active ? undefined : { bg: "studio.borderStrong", color: "studio.fg" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
      onClick={disabled ? undefined : onClick}
    >
      {active ? <Square size={10} fill="currentColor" aria-hidden /> : quiet ? null : <Headphones size={13} aria-hidden />}
      {active ? "Stop" : label}
    </Flex>
  );
}

function CategoryList({ review }: { review: SpeechCleanupReview }) {
  const { categories, readOnly } = review;
  if (categories.length === 0) return null;
  return (
    <Stack gap="1">
      <Text fontSize="13px" fontWeight="500" color="studio.fgMuted" mb="1">
        By type
      </Text>
      {categories.map((row) => {
        const style = CATEGORY_STYLES[row.category];
        const allRemoved = row.removed === row.total;
        return (
          <Flex key={row.category} align="center" gap="2.5" h="36px">
            <CategoryDot category={row.category} />
            <Text fontSize="13px" color="studio.fg" truncate>
              {style.label}
            </Text>
            <Text ms="auto" fontSize="12px" color="studio.fgMuted" fontVariantNumeric="tabular-nums" flexShrink={0}>
              {row.removed} of {row.total}
            </Text>
            <Flex
              as="button"
              align="center"
              justify="center"
              w="84px"
              h="26px"
              flexShrink={0}
              borderRadius="7px"
              border="none"
              bg="studio.raised"
              color="studio.fg"
              fontSize="12px"
              fontWeight="500"
              cursor={readOnly ? "not-allowed" : "pointer"}
              opacity={readOnly ? 0.45 : 1}
              aria-disabled={readOnly}
              aria-label={`${allRemoved ? "Keep" : "Remove"} every ${style.label.toLowerCase()}`}
              _hover={readOnly ? undefined : { bg: "studio.borderStrong" }}
              _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
              onClick={readOnly ? undefined : () => review.decideCategory(row.category, !allRemoved)}
            >
              {allRemoved ? "Keep all" : "Remove all"}
            </Flex>
          </Flex>
        );
      })}
    </Stack>
  );
}

function KeyHints() {
  const key = (label: string) => (
    <Kbd size="sm" bg="studio.raised" color="studio.fgMuted" borderColor="transparent" fontSize="10.5px">
      {label}
    </Kbd>
  );
  return (
    <Flex gap="3" wrap="wrap" fontSize="11.5px" color="studio.fgSubtle" aria-hidden>
      <Flex align="center" gap="1">
        {key("J")}
        {key("K")} move
      </Flex>
      <Flex align="center" gap="1">
        {key("Enter")} keep
      </Flex>
      <Flex align="center" gap="1">
        {key("X")} remove
      </Flex>
      <Flex align="center" gap="1">
        {key("Space")} play
      </Flex>
    </Flex>
  );
}

function ApplyFooter({ review }: { review: SpeechCleanupReview }) {
  const { summary, readOnly, freshness, state } = review;
  const stale = state.settings.mode === "ai" && freshness === "stale";
  const disabled = readOnly || stale || !summary || summary.cuts.length === 0;
  const title = readOnly ? "Read-only in this tab" : stale ? "Analyze again first" : undefined;
  return (
    <Box position="sticky" bottom="0" px={PANEL_PX} pt="3" pb="4" bg="studio.canvas" borderTopWidth="1px" borderColor="studio.border">
      <Flex
        as="button"
        w="full"
        h="44px"
        align="center"
        justify="center"
        gap="2"
        borderRadius="10px"
        border="none"
        bg="studio.fg"
        color="studio.canvas"
        fontSize="14px"
        fontWeight="500"
        cursor={disabled ? "not-allowed" : "pointer"}
        opacity={disabled ? 0.45 : 1}
        title={title}
        aria-disabled={disabled}
        transition="opacity 120ms ease"
        _hover={disabled ? undefined : { opacity: 0.9 }}
        _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" }}
        onClick={disabled ? undefined : review.apply}
      >
        {summary && summary.cuts.length > 0 ? `Apply −${summary.removedSec.toFixed(1)} s` : "Nothing to apply"}
      </Flex>
    </Box>
  );
}

/** Counts read out as they change. */
function Announcer({ review }: { review: SpeechCleanupReview }) {
  const { summary, current, proposal, removed } = review;
  const position = current && proposal ? `Item ${current.index + 1} of ${proposal.items.length}, ${CATEGORY_STYLES[current.item.category].label}, ${removed.has(current.item.id) ? "removed" : "kept"}.` : "";
  return (
    <VisuallyHidden aria-live="polite" aria-atomic>
      {summary ? `${summaryLine(summary)}. ${position}` : ""}
    </VisuallyHidden>
  );
}
