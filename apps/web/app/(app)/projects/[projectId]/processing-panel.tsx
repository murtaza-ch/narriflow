"use client";

import { type ReactNode, useState } from "react";
import Link from "next/link";
import { Box, Flex, Stack, Text, VisuallyHidden } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { Switch } from "@narriflow/ui/components/switch";
import { userErrorMessage, type PipelineStepState, type ProcessingNode, type ProcessingNodeId, type CaptionPresetId } from "@narriflow/validators";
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
import { ingestRecoveryAction, ingestRecoveryLabel } from "@/lib/project-state";
import {
  DISPLAY_TICK_MS,
  type ProgressStage,
  type StageClock,
  stageLocalPercent,
  stageOverrunning,
  stageShape,
} from "@/lib/progress-estimate";
import type { ProcessingProgressModel } from "@/lib/processing-progress";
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
import { useProgressDisplayValue, useProjectEvents } from "./project-events-provider";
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

/** The active step's own meter: thin, determinate, no number. The overall bar carries the percent. */
function StepMeter({ clock, stage, sourceSeconds }: { clock: StageClock; stage: ProgressStage; sourceSeconds: number | null }) {
  // The page's one display tick: it holds while the run is stopped or retrying.
  const { now } = useProgressDisplayValue();
  const local = stageLocalPercent(clock, stageShape(stage, sourceSeconds), now);
  return (
    <Box aria-hidden="true" h="3px" borderRadius="full" bg="bg.muted" overflow="hidden">
      <Box
        data-step-meter-fill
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
                <StepMeter clock={clocks[stage]} stage={stage} sourceSeconds={sourceSeconds} />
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
  progress,
}: {
  mediaWell: ReactNode;
  title: string;
  progress: ProcessingProgressModel;
}) {
  const { value, now } = useProgressDisplayValue();
  const { stopped, retrying, current } = progress;
  const percent = Math.floor(value);
  const overrunning =
    !stopped && !retrying && current.stage !== null
      ? stageOverrunning(progress.clocks[current.stage], stageShape(current.stage, progress.sourceSeconds), now)
      : false;
  const status = stopped
    ? `Stopped at ${current.node?.label ?? current.label}`
    : retrying
      ? `${current.label} · Retrying · ${percent}%`
      : `${current.label} · ${percent}%`;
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
              animation={stopped || retrying ? undefined : "pulse 1.6s ease-in-out infinite"}
            />
            <Text as="span" truncate fontVariantNumeric="tabular-nums" data-progress-status>
              {status}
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
          style={{ width: `${Math.max(2, value)}%` }}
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
  ingestAttemptsExhausted: boolean;
  /** The latest ingest was a Google Drive Picker import, which only a new pick can recover. */
  ingestFromDrivePicker: boolean;
  /** Pre-formatted "Retry limit reached (N/MAX)…" copy, from the Project screen's view model. */
  ingestRetryLimitMessage: string;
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
 * is in flight, or ingest is still running with a committed pack. Reads the
 * page's progress model and displayed percent from ProjectEventsProvider, so
 * live progress shows without a second connection and a remount keeps the bar
 * where it was.
 */
export function ProcessingPanel(props: ProcessingPanelProps) {
  const { progress } = useProjectEvents();
  const { nodes, clocks, sourceSeconds, ingestErrorCode } = progress;
  const transcribeMerged = progress.transcribe;
  const detectMerged = progress.detect;
  const isIngestFailed = progress.ingest.status === "failed";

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
            <Link href="/upload">{ingestRecoveryLabel(props.ingestFromDrivePicker, ingestErrorCode)}</Link>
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
      <ProgressHeader mediaWell={props.mediaWell} title={props.projectTitle} progress={progress} />

      <ChecklistStepper nodes={nodes} recovery={recovery} clocks={clocks} sourceSeconds={sourceSeconds} />

      {/* Once a step has stopped, nothing continues in the background; the
          stopped step's recovery is the next step. Once every step is done,
          nothing is left to keep going. */}
      {!progress.stopped && !progress.complete ? (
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
