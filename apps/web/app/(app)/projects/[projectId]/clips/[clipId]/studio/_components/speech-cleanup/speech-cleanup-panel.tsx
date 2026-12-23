"use client";

import type { ReactNode } from "react";
import { Box, Flex, Slider, Stack, Text, VisuallyHidden } from "@chakra-ui/react";
import { AlertTriangle, AudioLines, Check, ChevronLeft, ChevronRight, Info, Minus, Play, Sparkles, Square } from "lucide-react";
import { Spinner } from "@narriflow/ui/components/spinner";
import {
  SPEECH_CLEANUP_MAX_PAUSE_SEC,
  SPEECH_CLEANUP_MIN_PAUSE_SEC,
  cleanupWordsText,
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
  categoryChoice,
  emptyCleanupCopy,
  pauseChipLabel,
  ruleCategoryOptions,
  summaryLine,
  type AnalyzeFailure,
  type AppliedCleanup,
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
        {review.justApplied ? <AppliedNote applied={review.justApplied} /> : null}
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

/** The clip was trimmed past the audio measured when it was opened (`SpeechCleanupReview.partlyUnmeasured`). */
const PARTLY_UNMEASURED_HINT = "The footage added by your trim isn't measured yet, so no pauses are cut there. Reopen the clip to measure it.";

/** A video imported before pauses were measured: the setting has nothing to work on, so it is one quiet line. */
function PausesUnavailable() {
  return (
    <Flex align="center" justify="space-between" gap="3" minH="20px">
      <Text fontSize="13px" fontWeight="500" color="studio.fgSubtle">
        Pauses
      </Text>
      <Text fontSize="12px" color="studio.fgSubtle" textAlign="end">
        Import this video again to use
      </Text>
    </Flex>
  );
}

function AiSettings({ review }: { review: SpeechCleanupReview }) {
  const { state, dispatch } = review;
  const { ai } = state.settings;
  const measured = usePausesMeasured();
  // The hints explain what to choose before paying; once analyzed, the results need the room.
  const explain = review.freshness !== "fresh";
  return (
    <Stack gap="5">
      {measured ? (
        <Field label="Pauses" hint={review.partlyUnmeasured ? PARTLY_UNMEASURED_HINT : undefined}>
          <PanelSegmented ariaLabel="Pauses" size="sm" value={ai.pauses} onChange={(pauses) => dispatch({ type: "ai", patch: { pauses } })} items={PAUSE_LEVELS} />
        </Field>
      ) : null}
      <Field label="Filler words" hint={explain ? FILLER_HINT[ai.fillers] : undefined}>
        <PanelSegmented ariaLabel="Filler words" size="sm" value={ai.fillers} onChange={(fillers) => dispatch({ type: "ai", patch: { fillers } })} items={FILLER_LEVELS} />
      </Field>
      <Field
        label="Bad takes"
        aside={<PanelSwitch label="Remove bad takes" checked={ai.badTakes} onChange={(badTakes) => dispatch({ type: "ai", patch: { badTakes } })} />}
        hint={explain ? BAD_TAKES_HINT : undefined}
      />
      {measured ? null : <PausesUnavailable />}
      {aiNeedsAnalysis(ai) ? <AnalyzeBar review={review} /> : null}
    </Stack>
  );
}

function RuleSettings({ review }: { review: SpeechCleanupReview }) {
  const { state, dispatch, proposal } = review;
  const { rule } = state.settings;
  const measured = usePausesMeasured();
  const pausesOn = rule.pauses !== "off";
  const seconds = rulePauseSeconds(rule.pauses);
  const counts = new Map<SpeechCleanupCategory, number>();
  for (const item of proposal?.items ?? []) counts.set(item.category, (counts.get(item.category) ?? 0) + 1);
  const pauseCount = counts.get("pause") ?? 0;
  const chosen = new Map(review.categories.map((row) => [row.category, categoryChoice(row)]));
  return (
    <Stack gap="5">
      {measured ? (
        <Field
          label="Pauses"
          aside={<PanelSwitch label="Remove pauses" checked={pausesOn} onChange={(on) => dispatch({ type: "rule-pauses", pauses: on ? rulePausesAt(seconds) : "off" })} />}
          hint={review.partlyUnmeasured ? PARTLY_UNMEASURED_HINT : undefined}
        >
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
        </Field>
      ) : null}
      <Field label="Filler words">
        <Stack gap="0" role="group" aria-label="Filler words to remove">
          {ruleCategoryOptions(counts).map((category) => (
            <CategoryCheck
              key={category}
              category={category}
              hint={RULE_FILLER_OPTIONS.find((option) => option.value === category)?.hint}
              count={counts.get(category) ?? 0}
              // The box shows what happens to the items, so it never disagrees with a choice made on one of them.
              checked={chosen.get(category) ?? rule.fillers.includes(category)}
              onChange={(on) => dispatch({ type: "rule-category", category, on })}
            />
          ))}
        </Stack>
      </Field>
      {measured ? null : <PausesUnavailable />}
    </Stack>
  );
}

function CategoryDot({ category, size = "8px" }: { category: SpeechCleanupCategory; size?: string }) {
  return <Box boxSize={size} flexShrink={0} borderRadius="full" bg={CATEGORY_STYLES[category].color} aria-hidden />;
}

/** One type: whether its items go, and how many were found. A part-chosen type shows a dash; a click removes the rest. */
function CategoryCheck({
  category,
  hint,
  count,
  checked,
  disabled = false,
  onChange,
}: {
  category: SpeechCleanupCategory;
  hint?: string;
  count: number;
  checked: boolean | "mixed";
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  const label = CATEGORY_STYLES[category].label;
  return (
    <Flex
      as="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={`Remove ${label.toLowerCase()}, ${count} found`}
      aria-disabled={disabled}
      align="center"
      gap="2.5"
      h="36px"
      px="2"
      mx="-2"
      borderRadius="8px"
      bg="transparent"
      border="none"
      textAlign="start"
      cursor={disabled ? "not-allowed" : "pointer"}
      opacity={disabled ? 0.45 : 1}
      transition="background 120ms ease"
      _hover={disabled ? undefined : { bg: "studio.subtle" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "-2px" }}
      onClick={disabled ? undefined : () => onChange(checked !== true)}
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
        color="studio.canvas"
        transition="background 120ms ease, border-color 120ms ease"
        aria-hidden
      >
        {checked === "mixed" ? <Minus size={11} strokeWidth={3} /> : checked ? <Check size={11} strokeWidth={3} /> : null}
      </Flex>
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
      <Flex align="center" gap="2" minH="20px" color="studio.fgMuted" fontSize="12px" role="status">
        <Check size={13} strokeWidth={2.5} aria-hidden />
        <Text flex="1" truncate>
          {analysis.status === "nothing" ? "Analyzed: no fillers or bad takes" : "Analyzed. Changing levels is free."}
        </Text>
        {/* Only the analysis that charged shows its cost; a replay or a fallback cost nothing and the line says enough. */}
        {!analysis.cached && analysis.credits > 0 ? (
          <Text flexShrink={0} fontVariantNumeric="tabular-nums">
            {analysis.credits} {analysis.credits === 1 ? "credit" : "credits"} used
          </Text>
        ) : null}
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
        1 credit per started clip-minute. Changing levels afterwards is free, and nothing is cut until you apply.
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

/** The last Apply, while the clip still holds it. */
function AppliedNote({ applied }: { applied: AppliedCleanup }) {
  return (
    <Flex gap="2.5" px="3" h="44px" bg="studio.subtle" borderRadius="10px" align="center" role="status">
      <Box color="studio.accentFg" flexShrink={0} aria-hidden>
        <Check size={15} strokeWidth={2.5} />
      </Box>
      <Text fontSize="13px" color="studio.fg" fontVariantNumeric="tabular-nums" truncate>
        {cutsLabel(applied.cuts.length)} applied
      </Text>
      <Text ms="auto" fontSize="12px" color="studio.fgMuted" fontVariantNumeric="tabular-nums" flexShrink={0}>
        {applied.removedSec.toFixed(1)} s shorter
      </Text>
    </Flex>
  );
}

function cutsLabel(count: number): string {
  return `${count} ${count === 1 ? "cut" : "cuts"}`;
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
  if (review.justApplied) return null;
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
    <Stack gap="5">
      {/* Rule-based lists its types in the settings above; an analysis' types are only known here. */}
      {review.state.settings.mode === "ai" ? <CategoryList review={review} /> : null}
      <ItemCard review={review} />
      <ReviewNotes review={review} />
    </Stack>
  );
}

function ReviewNotes({ review }: { review: SpeechCleanupReview }) {
  const { summary } = review;
  if (!summary || (summary.skippedItemIds.length === 0 && !summary.truncated)) return null;
  const skipped = summary.skippedItemIds.length;
  return (
    <Stack gap="2" fontSize="12px" color="studio.fgSubtle" lineHeight="1.5">
      {skipped > 0 ? (
        <Text>
          {skipped === 1 ? "1 item is kept" : `${skipped} items are kept`}: the words {skipped === 1 ? "it repeats are" : "they repeat are"} removed too.
        </Text>
      ) : null}
      {summary.truncated ? <Text>A clip holds up to 500 cuts, so the shortest pauses stay.</Text> : null}
    </Stack>
  );
}

function PreviewButton({ review }: { review: SpeechCleanupReview }) {
  const { audition, canListen, summary } = review;
  const previewing = audition.id === "preview" && audition.status !== "idle";
  const disabled = !canListen || !summary || summary.cuts.length === 0;
  return (
    <Flex
      as="button"
      align="center"
      gap="1.5"
      h="30px"
      px="2.5"
      me="-2.5"
      borderRadius="8px"
      border="none"
      bg="transparent"
      color={previewing ? "studio.accentFg" : "studio.fg"}
      fontSize="13px"
      fontWeight="500"
      cursor={disabled ? "not-allowed" : "pointer"}
      opacity={disabled ? 0.45 : 1}
      aria-disabled={disabled}
      aria-pressed={previewing}
      title={canListen ? "Play the clip with these cuts, without applying them" : "The video is still loading"}
      transition="background 120ms ease, color 120ms ease"
      _hover={disabled ? undefined : { bg: "studio.subtle" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
      onClick={disabled ? undefined : review.preview}
    >
      {previewing ? <Square size={11} fill="currentColor" aria-hidden /> : <Play size={12} fill="currentColor" aria-hidden />}
      {previewing ? "Stop" : "Preview"}
    </Flex>
  );
}

function ProgressLine({ progress }: { progress: number }) {
  return (
    <Box position="absolute" insetInline="0" top="-1px" h="2px" bg="studio.raised" aria-hidden>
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
    <Stack gap="3" p="3.5" bg="studio.subtle" borderRadius="12px" aria-label={`Item ${index + 1} of ${proposal.items.length}`} role="group">
      <Flex align="center" gap="2">
        <CategoryDot category={item.category} />
        <Text fontSize="13px" fontWeight="500" color="studio.fg" truncate>
          {style.label}
        </Text>
        <Text fontSize="12px" color="studio.fgSubtle" flexShrink={0} fontVariantNumeric="tabular-nums">
          {formatClipTime(item.startSec - offset)}
        </Text>
        <Flex ms="auto" me="-1" align="center" flexShrink={0}>
          <Text fontSize="12px" color="studio.fgMuted" fontVariantNumeric="tabular-nums" me="1.5">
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

      <Flex align="center" gap="1">
        <ListenButton active={listening === "after"} disabled={!canListen} label={isRemoved ? "With cut" : "Listen"} onClick={() => review.listen(item, "after")} />
        {/* A kept item sounds the same both ways. */}
        {isRemoved ? <ListenButton active={listening === "before"} disabled={!canListen} label="Original" onClick={() => review.listen(item, "before")} /> : null}
        <Box ms="auto" w="128px" flexShrink={0} css={{ "& > [role=group]": { bg: "studio.canvas" } }}>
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

function ListenButton({ active, disabled, label, onClick }: { active: boolean; disabled: boolean; label: string; onClick: () => void }) {
  return (
    <Flex
      as="button"
      align="center"
      gap="1.5"
      h="28px"
      px="2"
      _first={{ ms: "-2" }}
      borderRadius="8px"
      border="none"
      bg={active ? "studio.accentSubtle" : "transparent"}
      color={active ? "studio.accentFg" : "studio.fgMuted"}
      fontSize="12px"
      fontWeight="500"
      whiteSpace="nowrap"
      cursor={disabled ? "not-allowed" : "pointer"}
      opacity={disabled ? 0.45 : 1}
      aria-disabled={disabled}
      aria-pressed={active}
      transition="background 120ms ease, color 120ms ease"
      _hover={disabled || active ? undefined : { bg: "studio.raised", color: "studio.fg" }}
      _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "1px" }}
      onClick={disabled ? undefined : onClick}
    >
      {active ? <Square size={10} fill="currentColor" aria-hidden /> : <Play size={11} fill="currentColor" aria-hidden />}
      {label}
    </Flex>
  );
}

function CategoryList({ review }: { review: SpeechCleanupReview }) {
  const { categories, readOnly } = review;
  if (categories.length === 0) return null;
  return (
    <Field label="Found in this clip">
      <Stack gap="0" role="group" aria-label="Types to remove">
        {categories.map((row) => (
          <CategoryCheck
            key={row.category}
            category={row.category}
            count={row.total}
            checked={categoryChoice(row)}
            disabled={readOnly}
            onChange={(on) => review.decideCategory(row.category, on)}
          />
        ))}
      </Stack>
    </Field>
  );
}

function ApplyFooter({ review }: { review: SpeechCleanupReview }) {
  const { summary, readOnly, freshness, state } = review;
  const stale = state.settings.mode === "ai" && freshness === "stale";
  const disabled = readOnly || stale || !summary || summary.cuts.length === 0;
  const title = readOnly ? "Read-only in this tab" : stale ? "Analyze again first" : undefined;
  const cuts = summary?.cuts.length ?? 0;
  const previewing = review.audition.id === "preview" && review.audition.status !== "idle";
  return (
    <Box position="sticky" bottom="0" px={PANEL_PX} pt="2.5" pb="4" bg="studio.canvas" borderTopWidth="1px" borderColor="studio.border">
      {previewing ? <ProgressLine progress={review.audition.progress} /> : null}
      <Flex align="center" justify="space-between" gap="3" mb="2.5" minH="30px">
        <Text fontSize="13px" color={cuts > 0 ? "studio.fg" : "studio.fgSubtle"} fontVariantNumeric="tabular-nums">
          {summary && cuts > 0 ? `${summary.removedSec.toFixed(1)} s shorter` : "Nothing selected"}
        </Text>
        <PreviewButton review={review} />
      </Flex>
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
        {cuts > 0 ? `Apply ${cutsLabel(cuts)}` : "Apply"}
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
