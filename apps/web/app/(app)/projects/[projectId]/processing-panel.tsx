"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Box, Flex, Stack, Text, VisuallyHidden } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { Switch } from "@narriflow/ui/components/switch";
import { deriveProcessingChecklist, processingStageState, userErrorMessage, type PipelineStepState, type ProcessingNode, type ProcessingNodeId, type ProcessingStageInput, type CaptionPresetId } from "@narriflow/validators";
import {
  AlertTriangle,
  AudioLines,
  Check,
  Download,
  Film,
  Flag,
  type LucideIcon,
  RotateCcw,
  ScanSearch,
} from "lucide-react";
import {
  ingestRecoveryAction,
  ingestRecoveryLabel,
  latestIngestEvent,
  liveEventWins,
  mergeIngestWithLiveEvent,
  mergeStageWithLiveEvent,
} from "@/lib/project-state";
import {
  advanceDisplay,
  DISPLAY_TICK_MS,
  expectedStageSeconds,
  ingestStageClock,
  overallTarget,
  type ProgressStage,
  type StageClock,
  stageLocalPercent,
  stageOverrunning,
  workflowStageClock,
} from "@/lib/progress-estimate";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import type { UpgradePrompt } from "../../_components/upgrade";
import {
  invalidateAfterNotifyPreference,
  projectCommands,
  projectMutationOptions,
} from "@narriflow/api-client/projects";
import { useMutation } from "@tanstack/react-query";
import { requireClipApi, useClipApi } from "@/lib/clip-media";
import { apiFailureMessage } from "@/lib/publishing-client";
import { RetryIngestButton } from "./render-clips-button";
import { useEmptyRunNotes } from "./more-moments";
import { type SnapshotRun, useProjectEvents } from "./project-events-provider";
import { AdvancedClipSettings } from "./advanced-clip-settings";
import { type GenerationKind, useProjectGeneration } from "./use-project-generation";

const STEP_ICONS: Record<ProcessingNodeId, LucideIcon> = {
  import: Download,
  transcribe: AudioLines,
  detect: ScanSearch,
  render: Film,
  done: Flag,
};

const STEP_STATE_WORDS: Record<PipelineStepState, string> = {
  done: "complete",
  active: "in progress",
  failed: "failed",
  todo: "not started",
};

const NODE_COLORS: Record<PipelineStepState, { node: string; mark: string; label: string }> = {
  done: { node: "accent.solid", mark: "accent.contrast", label: "fg" },
  active: { node: "accent.subtle", mark: "accent.fg", label: "fg" },
  failed: { node: "danger.subtle", mark: "danger.fg", label: "danger.fg" },
  todo: { node: "bg.soft", mark: "fg.subtle", label: "fg.subtle" },
};

const PROGRESS_STAGE_OF: Partial<Record<ProcessingNodeId, ProgressStage>> = {
  import: "import",
  transcribe: "transcribe",
  detect: "detect",
  render: "render",
};

type StageClocks = Record<ProgressStage, StageClock>;

/** Wall-clock time on the panel's display tick; stops while `enabled` is false. */
function useTick(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setNow(Date.now()), DISPLAY_TICK_MS);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

/** The overall percent on screen: starts at the estimate, then rises toward it on each tick and never falls. */
function useDisplayedPercent(target: (now: number) => number, frozen: boolean) {
  const latestTarget = useRef(target);
  useEffect(() => {
    latestTarget.current = target;
  });
  const [state, setState] = useState(() => {
    const now = Date.now();
    return { now, display: target(now) };
  });
  useEffect(() => {
    if (frozen) return;
    const timer = setInterval(() => {
      const now = Date.now();
      setState((current) => ({ now, display: advanceDisplay(current.display, latestTarget.current(now)) }));
    }, DISPLAY_TICK_MS);
    return () => clearInterval(timer);
  }, [frozen]);
  return state;
}

/** The active step's own meter: thin, determinate, no number. The overall bar carries the percent. */
function StepMeter({ clock, expectedSeconds }: { clock: StageClock; expectedSeconds: number }) {
  const now = useTick(true);
  const local = stageLocalPercent(clock, expectedSeconds, now);
  return (
    <Box aria-hidden="true" h="3px" borderRadius="full" bg="bg.muted" overflow="hidden">
      <Box
        h="full"
        bg="accent.solid"
        borderRadius="full"
        transition={`width ${DISPLAY_TICK_MS}ms linear`}
        style={{ width: `${Math.max(2, local)}%` }}
      />
    </Box>
  );
}

// No entrance animation on the card or its steps: the detection settings
// drawer renders in place (its fields belong to the retry form), and a
// transformed ancestor would trap its fixed-position backdrop.
function ChecklistStepper({
  nodes,
  recovery,
  clocks,
  sourceSeconds,
}: {
  nodes: ProcessingNode[];
  /** The failed step's own explanation and next action, in place of its bare error message. */
  recovery: Partial<Record<ProcessingNodeId, ReactNode>>;
  clocks: StageClocks;
  sourceSeconds: number | null;
}) {
  return (
    <Stack as="ol" aria-label="Processing progress" gap="0" listStyleType="none" m="0" p="0">
      {nodes.map((node, index) => {
        const colors = NODE_COLORS[node.state];
        const StepIcon = STEP_ICONS[node.id];
        const isLast = index === nodes.length - 1;
        const stage = PROGRESS_STAGE_OF[node.id];
        const failure =
          node.state === "failed"
            ? (recovery[node.id] ??
              (node.errorCode ? <FailureMessage>{userErrorMessage(node.errorCode)}</FailureMessage> : null))
            : null;
        return (
          <Flex
            key={node.id}
            as="li"
            aria-current={node.state === "active" ? "step" : undefined}
            gap="3.5"
            align="stretch"
          >
            <Flex direction="column" align="center" flexShrink={0} aria-hidden="true">
              <Flex
                position="relative"
                w="28px"
                h="28px"
                align="center"
                justify="center"
                borderRadius="full"
                bg={colors.node}
                color={colors.mark}
                transition="background-color 300ms ease, color 300ms ease"
              >
                {node.state === "done" ? (
                  <Check size={14} strokeWidth={3} />
                ) : node.state === "failed" ? (
                  <AlertTriangle size={13} strokeWidth={2.25} />
                ) : (
                  <StepIcon size={14} strokeWidth={2} />
                )}
                {node.state === "active" && (
                  <Box
                    position="absolute"
                    inset="-3px"
                    borderRadius="full"
                    borderWidth="2px"
                    borderColor="transparent"
                    borderTopColor="accent.solid"
                    animation="spin"
                    animationDuration="1.2s"
                  />
                )}
              </Flex>
              {!isLast && (
                <Box
                  w="2px"
                  flex="1"
                  minH="12px"
                  my="1.5"
                  borderRadius="full"
                  bg={node.state === "done" ? "accent.solid" : "bg.muted"}
                  transition="background-color 300ms ease"
                />
              )}
            </Flex>
            <Stack
              gap="2"
              flex="1"
              minW="0"
              mt={node.state === "active" || node.state === "failed" ? "-1.5" : "0"}
              mb={isLast ? "0" : "4"}
              pt={node.state === "active" || node.state === "failed" ? "2.5" : "1"}
              pb={node.state === "active" || node.state === "failed" ? "3" : "0"}
              px={node.state === "active" || node.state === "failed" ? "3.5" : "0"}
              borderRadius="l2"
              bg={node.state === "failed" ? "danger.subtle" : node.state === "active" ? "bg.soft" : "transparent"}
              transition="background-color 300ms ease"
            >
              <Flex align="baseline" justify="space-between" gap="3" wrap="wrap">
                <Text fontSize="14px" fontWeight="500" lineHeight="20px" color={colors.label}>
                  {node.label}
                  <VisuallyHidden>, {STEP_STATE_WORDS[node.state]}</VisuallyHidden>
                </Text>
                {node.detail && (
                  <Text fontSize="12px" color="fg.muted" fontVariantNumeric="tabular-nums">
                    {node.detail}
                  </Text>
                )}
              </Flex>
              {node.state === "active" && stage ? (
                <StepMeter clock={clocks[stage]} expectedSeconds={expectedStageSeconds(stage, sourceSeconds)} />
              ) : null}
              {failure}
            </Stack>
          </Flex>
        );
      })}
    </Stack>
  );
}

/**
 * The panel's header: the source, the title, "<stage> · N%", and the one
 * overall bar. Only this part re-renders on the display tick; the media well
 * is the same element each time, so React skips it.
 */
function ProgressHeader({
  mediaWell,
  title,
  clocks,
  sourceSeconds,
  stoppedAt,
  current,
}: {
  mediaWell: ReactNode;
  title: string;
  clocks: StageClocks;
  sourceSeconds: number | null;
  /** The step the run stopped at; the bar holds. */
  stoppedAt: string | null;
  /** The step in progress and how the header names it. */
  current: { stage: ProgressStage | null; label: string };
}) {
  const stopped = stoppedAt !== null;
  const { now, display } = useDisplayedPercent((at) => overallTarget(clocks, sourceSeconds, at), stopped);
  const percent = Math.floor(display);
  const overrunning =
    !stopped && current.stage !== null
      ? stageOverrunning(clocks[current.stage], expectedStageSeconds(current.stage, sourceSeconds), now)
      : false;
  return (
    <Stack gap="5">
      <Flex gap="4" align="center" direction={{ base: "column", sm: "row" }} textAlign={{ base: "center", sm: "left" }}>
        <Box w={{ base: "220px", sm: "168px" }} maxW="full" flexShrink={0}>
          {mediaWell}
        </Box>
        <Stack gap="1.5" minW="0" w="full" flex="1" align={{ base: "center", sm: "flex-start" }}>
          <Text textStyle="title" fontSize="16px" color="fg" w="full" overflowWrap="anywhere" lineClamp={2}>
            {title}
          </Text>
          <Flex align="center" gap="2" minW="0" maxW="full" fontSize="13px" color={stopped ? "danger.fg" : "fg.muted"}>
            <Box
              boxSize="2"
              flexShrink={0}
              borderRadius="full"
              bg={stopped ? "danger.solid" : "accent.solid"}
              animation={stopped ? undefined : "pulse 1.6s ease-in-out infinite"}
            />
            <Text as="span" truncate fontVariantNumeric="tabular-nums">
              {stopped ? `Stopped at ${stoppedAt}` : `${current.label} · ${percent}%`}
            </Text>
          </Flex>
          {overrunning ? (
            <Text fontSize="12px" color="fg.subtle">
              Taking longer than usual, still working
            </Text>
          ) : null}
        </Stack>
      </Flex>
      <Box
        role="progressbar"
        aria-label="Overall progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        h="6px"
        borderRadius="full"
        bg="bg.muted"
        overflow="hidden"
      >
        <Box
          h="full"
          borderRadius="full"
          bg={stopped ? "danger.solid" : "accent.solid"}
          transition={`width ${DISPLAY_TICK_MS}ms linear`}
          style={{ width: `${Math.max(2, display)}%` }}
        />
      </Box>
    </Stack>
  );
}

function FailureMessage({ children }: { children: ReactNode }) {
  return (
    <Text fontSize="13px" color="fg.muted" maxW="60ch">
      {children}
    </Text>
  );
}

function EmptyRunMessage({ projectId }: { projectId: string }) {
  return useEmptyRunNotes(projectId).map((note) => <FailureMessage key={note}>{note}</FailureMessage>);
}

function RetryForm({
  kind,
  projectId,
  label,
  pendingLabel,
  settings,
}: {
  kind: GenerationKind;
  projectId: string;
  label: string;
  pendingLabel: string;
  settings: ReactNode;
}) {
  const { pending, error, onSubmit } = useProjectGeneration(projectId, kind);
  return (
    <form onSubmit={onSubmit}>
      <Flex align="center" gap="2" wrap="wrap" mt="1">
        <Button type="submit" size="sm" loading={pending} loadingText={pendingLabel}>
          <RotateCcw size={16} />
          <Text ms="1">{label}</Text>
        </Button>
        {settings}
      </Flex>
      {error ? (
        <Flex align="center" gap="1.5" color="danger.fg" mt="2">
          <AlertTriangle size={12} aria-hidden />
          <Text fontSize="xs">{error}</Text>
        </Flex>
      ) : null}
    </form>
  );
}

function NotifyToggle({
  projectId,
  initialNotifyOnComplete,
}: {
  projectId: string;
  initialNotifyOnComplete: boolean;
}) {
  const api = useClipApi();
  const [checked, setChecked] = useState(initialNotifyOnComplete);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    ...projectMutationOptions,
    mutationFn: async (notifyOnComplete: boolean) => {
      const { projects, queryClient, scope } = requireClipApi(api);
      await projectCommands.setNotifyPreference(projects, projectId, { notifyOnComplete });
      await invalidateAfterNotifyPreference(queryClient, scope, projectId);
    },
    onMutate: (next) => {
      setError(null);
      setChecked(next);
    },
    // The switch returns to what is saved when the change is refused.
    onError: (failure, next) => {
      setChecked(!next);
      setError(apiFailureMessage(failure, "Could not save this preference."));
    },
  });

  return (
    <Stack gap="1" align="flex-start">
      <Switch checked={checked} onCheckedChange={(next) => save.mutate(next)} disabled={save.isPending}>
        Email me when clips are ready
      </Switch>
      {error && (
        <Flex align="center" gap="1.5" color="danger.fg">
          <AlertTriangle size={12} aria-hidden />
          <Text fontSize="xs">{error}</Text>
        </Flex>
      )}
    </Stack>
  );
}

export interface ProcessingPanelProps {
  projectId: string;
  mediaWell: ReactNode;
  projectTitle: string;
  notifyOnComplete: boolean;
  ingestStatus: string;
  ingestErrorCode: string | null;
  ingestAttemptsExhausted: boolean;
  /** The latest ingest was a Google Drive Picker import, which only a new pick can recover. */
  ingestFromDrivePicker: boolean;
  /** Pre-formatted "Retry limit reached (N/MAX)…" copy, from the Project screen's view model. */
  ingestRetryLimitMessage: string;
  transcribe: ProcessingStageInput;
  detect: ProcessingStageInput;
  render: ProcessingStageInput;
  mode: "clip" | "caption_only";
  quotaBlockedMessage: string | null;
  /** The plan that would clear the quota block; `null` when none does (the top plan). */
  quotaUpgrade: UpgradePrompt | null;
  advancedSettingsProps: {
    sourceDurationSec: number | null;
    sourceEdgeSec: number | null;
    sourceFrames?: string[];
    defaultProcessingStartSec: number | null;
    defaultProcessingEndSec: number | null;
    defaultCaptionPreset: CaptionPresetId;
  };
  defaultSourceLanguageCode: string | null;
  /** Role and workspace status allow retries and preferences; otherwise progress is read-only. */
  canEdit: boolean;
}

/**
 * Phase 2a — replaces the Step 01/02 form cards in the Clips tab while a run
 * is in flight, or ingest is still running with a committed pack. Consumes
 * the shared progress context (ProjectEventsProvider) directly so live progress
 * shows without a second connection; the provider also refreshes the Project's
 * queries on its existing 5s throttle.
 */
const HEADER_LABELS: Record<ProcessingNodeId, string> = {
  import: "Importing your video",
  transcribe: "Transcribing",
  detect: "Finding the best moments",
  render: "Rendering clips",
  done: "Finishing up",
};

function ingestStepState(status: string): PipelineStepState {
  return status === "ready" ? "done" : status === "failed" ? "failed" : "active";
}

function isIngestEvent(event: { stage: string }): boolean {
  return event.stage === "ingest" || event.stage.startsWith("ingest_");
}

function runOfStage(run: SnapshotRun | null, stage: string): SnapshotRun | null {
  return run?.stage === stage ? run : null;
}

export function ProcessingPanel(props: ProcessingPanelProps) {
  const { events, latestByStage, lastSeq, activeRun, projectCreatedAt } = useProjectEvents();
  // Live events merge against the snapshot's sequence (`project-state.ts`).
  const snapshot = { lastSeq, workflowRunId: activeRun?.workflowRunId ?? null };

  const ingestEvent = latestIngestEvent(latestByStage);
  const ingest = mergeIngestWithLiveEvent(props.ingestStatus, ingestEvent, lastSeq);
  const isIngestFailed = ingest.status === "failed";
  const ingestErrorCode = props.ingestErrorCode ?? ingestEvent?.errorCode ?? null;

  const transcribeMerged = mergeStageWithLiveEvent(props.transcribe, latestByStage.stt, snapshot);
  const detectMerged = mergeStageWithLiveEvent(props.detect, latestByStage.moment_detection, snapshot);
  const renderMerged = mergeStageWithLiveEvent(props.render, latestByStage.clip_rendering, snapshot);

  const nodes = deriveProcessingChecklist({
    ingestStatus: ingest.status,
    transcribe: transcribeMerged,
    detect: detectMerged,
    render: renderMerged,
    mode: props.mode,
  });

  // The Import node names its phase from the live merge too (Retrying lives only in events).
  const displayNodes = nodes.map((node) =>
    node.id === "import" && node.state === "active" ? { ...node, detail: ingest.word } : node,
  );

  // Each stage's clock reads its own state, before the checklist folds an
  // import that is still finishing into the transcription that overlaps it.
  const workflowClock = (stage: string, merged: ProcessingStageInput) => {
    const live = latestByStage[stage];
    return workflowStageClock({
      state: processingStageState(merged),
      events: events.filter((event) => event.stage === stage),
      live,
      liveWins: liveEventWins(live, snapshot),
      run: runOfStage(activeRun, stage),
    });
  };
  const clocks: StageClocks = {
    import: ingestStageClock({
      state: ingestStepState(ingest.status),
      projectCreatedAt,
      events: ingestEvent ? [...events.filter(isIngestEvent), ingestEvent] : events.filter(isIngestEvent),
    }),
    transcribe: workflowClock("stt", transcribeMerged),
    detect: workflowClock("moment_detection", detectMerged),
    render: workflowClock("clip_rendering", renderMerged),
  };
  const sourceSeconds = props.advancedSettingsProps.sourceDurationSec;

  const noClipsDetected =
    detectMerged.status === "failed" && detectMerged.errorCode === "no_clips_detected";
  // A mid-run failure that isn't ingest and isn't the distinct "zero clips"
  // outcome (e.g. transcription itself failed, or detection failed for an
  // infra/LLM reason rather than finding nothing).
  const genericFailureStage: "transcribe" | "detect" | null =
    transcribeMerged.status === "failed"
      ? "transcribe"
      : detectMerged.status === "failed" && !noClipsDetected
        ? "detect"
        : null;

  const stopped = isIngestFailed || noClipsDetected || genericFailureStage !== null;
  // The step the run is on, or stopped at: what the header talks about.
  const currentNode = displayNodes.find((node) => node.state === "failed" || node.state === "active") ?? null;
  const currentLabel = currentNode
    ? currentNode.id === "render" && props.mode === "caption_only"
      ? "Rendering your captioned video"
      : HEADER_LABELS[currentNode.id]
    : HEADER_LABELS.done;
  // Any failed step holds the bar, a failed render included.
  const stoppedAt = currentNode?.state === "failed" ? currentNode.label : null;

  const detectionSettings = (
    <AdvancedClipSettings
      {...props.advancedSettingsProps}
      sourceLanguageEditable={false}
      defaultSourceLanguageCode={props.defaultSourceLanguageCode}
      compact
    />
  );
  const retryDetection = (label: string, pendingLabel: string) =>
    props.canEdit ? (
      <RetryForm
        kind="detection"
        projectId={props.projectId}
        label={label}
        pendingLabel={pendingLabel}
        settings={detectionSettings}
      />
    ) : null;

  // Each stopped step explains itself and offers its next step in place, so
  // the panel never dead-ends and never repeats the message.
  const recovery: Partial<Record<ProcessingNodeId, ReactNode>> = {};
  if (isIngestFailed) {
    recovery.import = (
      <>
        <FailureMessage>{userErrorMessage(ingestErrorCode)}</FailureMessage>
        {!props.canEdit ? null : ingestRecoveryAction(ingestErrorCode, props.ingestFromDrivePicker) === "new_upload" ? (
          <Button asChild size="sm" variant="subtle" alignSelf="flex-start" mt="1">
            <Link href="/upload">{ingestRecoveryLabel(props.ingestFromDrivePicker)}</Link>
          </Button>
        ) : (
          <Box mt="1">
            <RetryIngestButton
              projectId={props.projectId}
              disabled={props.ingestAttemptsExhausted}
              limitReachedMessage={props.ingestRetryLimitMessage}
            />
          </Box>
        )}
      </>
    );
  }
  if (genericFailureStage === "transcribe") {
    recovery.transcribe = (
      <>
        <FailureMessage>{userErrorMessage(transcribeMerged.errorCode)}</FailureMessage>
        {props.canEdit ? (
          <RetryForm
            kind="transcription"
            projectId={props.projectId}
            label="Retry transcription"
            pendingLabel="Retrying…"
            settings={
              <AdvancedClipSettings
                {...props.advancedSettingsProps}
                sourceLanguageEditable={true}
                defaultSourceLanguageCode={props.defaultSourceLanguageCode}
                compact
              />
            }
          />
        ) : null}
      </>
    );
  } else if (genericFailureStage === "detect") {
    recovery.detect = (
      <>
        <FailureMessage>{userErrorMessage(detectMerged.errorCode)}</FailureMessage>
        {retryDetection("Retry detection", "Retrying…")}
      </>
    );
  } else if (noClipsDetected) {
    recovery.detect = (
      <>
        <EmptyRunMessage projectId={props.projectId} />
        {retryDetection("Re-run detection", "Starting…")}
      </>
    );
  }

  return (
    <Stack
      gap="7"
      maxW="640px"
      mx="auto"
      w="full"
      p={{ base: "5", md: "8" }}
      bg="bg.panel"
      borderRadius="l3"
      borderWidth="1px"
      borderColor="border.card"
    >
      {/* A stop resets the session floor: the bar restarts from the estimate when work resumes. */}
      <ProgressHeader
        key={`${props.projectId}:${stoppedAt === null ? "running" : "stopped"}`}
        mediaWell={props.mediaWell}
        title={props.projectTitle}
        clocks={clocks}
        sourceSeconds={sourceSeconds}
        stoppedAt={stoppedAt}
        current={{ stage: currentNode ? (PROGRESS_STAGE_OF[currentNode.id] ?? null) : null, label: currentLabel }}
      />

      <ChecklistStepper nodes={displayNodes} recovery={recovery} clocks={clocks} sourceSeconds={sourceSeconds} />

      {/* Once a step has stopped, nothing continues in the background; the
          stopped step's recovery is the next step. */}
      {!stopped ? (
        <Flex
          align="center"
          justify="space-between"
          gap="3"
          wrap="wrap"
          px="3.5"
          py="2.5"
          borderRadius="l2"
          bg="bg.soft"
        >
          <Text fontSize="13px" color="fg.muted">
            Safe to leave this page; processing keeps going.
          </Text>
          {props.canEdit ? (
            <NotifyToggle projectId={props.projectId} initialNotifyOnComplete={props.notifyOnComplete} />
          ) : null}
        </Flex>
      ) : null}

      {/* Quota crossed mid-flight */}
      {props.quotaBlockedMessage && (
        <Box p="4" bg="bg.soft" borderRadius="l2">
          <PlanLimitNotice message={props.quotaBlockedMessage} upgrade={props.quotaUpgrade} />
        </Box>
      )}
    </Stack>
  );
}
