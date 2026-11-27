"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { linkMetadataQueryOptions } from "@narriflow/api-client/ingest";
import { useQuery } from "@tanstack/react-query";
import { Box, chakra, Flex, Stack, Text } from "@chakra-ui/react";
import { Sparkles, ArrowRight } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import { Spinner } from "@narriflow/ui/components/spinner";
import { detectLinkProvider, type GenerationMode, sourceLanguageCodeFromFormValue } from "@narriflow/validators";
import { isApiError } from "@narriflow/api-client/core";
import { upgradePromptFromFailure } from "@/lib/authenticated-request-browser";
import type { UpgradePrompt } from "../../_components/upgrade";
import { useIntake } from "../_lib/intake-context";
import { failureFromApiError, intakeFailureMessage } from "../_lib/intake-failure";
import { UploadRefusalUpgrade } from "./upload-session-status";
import { linkRecipeDraftKey, writeLinkRecipeDraft } from "../_lib/link-recipe-draft";
import { importContentPack, type ProcessingRange } from "../_lib/recipe-settings";
import {
  useIngestStream,
  type IngestStageStatus,
} from "../_lib/use-ingest-stream";
import { ClipStyleSettings } from "./clip-style-settings";
import { FinishingThenRow } from "./finishing-then-row";
import { type ImportFinishing, submittedFinishing, type UploadRecipeContext, type UploadRecipeForm } from "../_lib/upload-recipe-form";
import { RecipeSetup, type RecipeLooks } from "./recipe-picker";
import { toaster } from "@narriflow/ui/components/toaster";
import { ImportPill } from "./import-pill";
import { RetryImportBand } from "./retry-import-band";

type CtaPhase = "idle" | "submitting" | "waiting";

interface ConfigureStepProps {
  projectId: string;
  title: string;
  sourceMediaUrl: string;
  sourceInput: string | null;
  initialIngestStatus: IngestStageStatus;
  initialIngestErrorCode: string | null;
  /** The ingest is a Google Drive Picker import, which can't be retried. */
  ingestFromDrivePicker: boolean;
  /** The mode committed at Commit; Configure doesn't change it. */
  mode: GenerationMode;
  processingRange: ProcessingRange;
  /** The upload form: Configure edits its clip settings and can save them back to the Recipe. */
  recipeForm: UploadRecipeForm;
  recipeContext: UploadRecipeContext;
  recipeLooks: RecipeLooks;
  /** What runs after the clips are ready, from the Recipe or the resumed draft. */
  initialFinishing: ImportFinishing;
  /** Only the person who started the import commits its Finishing. */
  canCommitFinishing: boolean;
}

const NOT_CREATOR_LINE = "Only the person who started this import can run its finishing. These clips will wait for review without it.";

export function ConfigureStep({
  projectId,
  title,
  sourceMediaUrl,
  sourceInput,
  initialIngestStatus,
  initialIngestErrorCode,
  ingestFromDrivePicker,
  mode,
  processingRange,
  recipeForm,
  recipeContext,
  recipeLooks,
  initialFinishing,
  canCommitFinishing,
}: ConfigureStepProps) {
  const router = useRouter();
  const intake = useIntake();
  // What the stream starts from. A retry hands it a fresh queued import.
  const [ingestStart, setIngestStart] = useState({
    ingestStatus: initialIngestStatus,
    errorCode: initialIngestErrorCode,
  });
  // Counts accepted retries, so a retry resets the stream even though it restarts at the same queued/null.
  const [retryAttempt, setRetryAttempt] = useState(0);
  const ingestStream = useIngestStream(projectId, ingestStart, { attempt: retryAttempt });

  const { clip } = recipeForm.state.settings;
  const setClip = recipeForm.setClip;

  // Which Recipe these settings came from stays in this tab, so a reload keeps the save-back row.
  const { applied } = recipeForm.state;
  const brandProfileId = recipeForm.state.settings.brandProfileId;
  useEffect(() => {
    writeLinkRecipeDraft(linkRecipeDraftKey(intake.scope.workspaceId, projectId), { applied, brandProfileId });
  }, [intake.scope.workspaceId, projectId, applied, brandProfileId]);

  const [finishingPlan, setFinishingPlan] = useState(initialFinishing);
  // A draft keeps the Finishing whoever saves it; only the import's creator finalizes with it.
  const draftFinishing = submittedFinishing(finishingPlan);

  const [ctaPhase, setCtaPhase] = useState<CtaPhase>("idle");
  const [finalizeError, setFinalizeError] = useState<string | null>(null);
  // Set when Processing Usage refused generation for credits or length and a plan would admit it.
  const [finalizeUpgrade, setFinalizeUpgrade] = useState<UpgradePrompt | null>(null);
  const [savingDraft, setSavingDraft] = useState(false);
  const [saveDraftError, setSaveDraftError] = useState<string | null>(null);
  const [displayTitle, setDisplayTitle] = useState(title);

  // A link imported without a title shows the one YouTube publishes; no title is simply no change.
  const { data: metadata } = useQuery({
    ...linkMetadataQueryOptions({ transport: intake.transport, scope: intake.scope, url: sourceMediaUrl }),
    enabled: title === "Link Import" && detectLinkProvider(sourceMediaUrl) === "youtube",
  });
  useEffect(() => {
    if (metadata?.title) setDisplayTitle(metadata.title);
  }, [metadata?.title]);

  // What drafts and finalize send: the form's fields over the pack it was
  // filled from, so fields Configure doesn't show keep the Recipe's or the
  // resumed draft's values. The mode stays the one committed.
  const currentContentPack = importContentPack({ ...clip, mode }, recipeForm.state.basePack, processingRange);

  function draftSetup(finishing = draftFinishing) {
    return {
      contentPack: currentContentPack,
      languageCode: sourceLanguageCodeFromFormValue(recipeForm.state.settings.languageCode),
      finishing,
    };
  }

  // A quiet draft write when the Finishing switch moves (Commit saved the first
  // draft). "Save and finish later" stays the explicit save; a write after
  // finalize is a no-op.
  function keepDraft(finishing = draftFinishing) {
    void intake.actions.saveDraft(projectId, draftSetup(finishing)).catch(() => undefined);
  }

  function setFinishingSkipped(skipped: boolean) {
    if (finishingPlan.kind !== "runs") return;
    const next = { ...finishingPlan, skipped };
    setFinishingPlan(next);
    keepDraft(submittedFinishing(next));
  }

  // "Save settings and finish later" — used by both the failure band's link
  // and the plain CTA-area link below. Persists the current form values as
  // a draft ContentPack (never triggers generation) before navigating away;
  // a bare `<Link href="/projects/...">` would silently discard whatever
  // the user just configured in Step 2.
  async function handleSaveAndFinishLater() {
    if (savingDraft) return;
    setSavingDraft(true);
    setSaveDraftError(null);
    try {
      await intake.actions.saveDraft(projectId, draftSetup());
    } catch (error) {
      setSavingDraft(false);
      setSaveDraftError(intakeFailureMessage(error, "Could not save your settings. Please try again."));
      return;
    }
    void intake.accepted();
    router.push(`/projects/${projectId}`);
  }

  async function submitFinalize() {
    setCtaPhase("submitting");
    setFinalizeError(null);
    setFinalizeUpgrade(null);

    let result: Awaited<ReturnType<typeof intake.actions.finalize>>;
    try {
      result = await intake.actions.finalize(projectId, draftSetup(canCommitFinishing ? draftFinishing : null));
    } catch (error) {
      setCtaPhase("idle");
      setFinalizeError(intakeFailureMessage(error, "Could not start clip generation. Please try again."));
      // Same refusal shape as Commit, so Configure can offer the plan that admits the source.
      setFinalizeUpgrade(isApiError(error) ? upgradePromptFromFailure(failureFromApiError(error)) : null);
      return;
    }
    if (result.finishing === "dropped_not_creator") {
      toaster.create({ type: "info", title: "Started without finishing", description: NOT_CREATOR_LINE });
    }
    if (result.started) {
      void intake.accepted();
      router.push(`/projects/${projectId}`);
      return;
    }
    // started:false — either still running (wait for the SSE effect below to
    // re-invoke) or ingest just failed (the RetryImportBand below takes over
    // as soon as ingestStream reflects it).
    setCtaPhase(result.ingestStatus === "failed" ? "idle" : "waiting");
  }

  const submitFinalizeEvent = useEffectEvent(submitFinalize);

  // The CTA's guarantee to always resolve: once ingest hits "ready" while
  // we're waiting on it, re-invoke finalize automatically. The worker's own
  // trigger usually wins the race (Phase 0's ordering invariant); this is
  // the client-side backstop either way.
  useEffect(() => {
    if (ctaPhase === "waiting" && ingestStream.ingestStatus === "ready") {
      void submitFinalizeEvent();
    }
  }, [ingestStream.ingestStatus, ctaPhase]);

  const ingestFailed = ingestStream.ingestStatus === "failed";

  return (
    <Stack gap="5" maxW="860px" mx="auto" animation="fade-up">
      <ImportPill
        title={displayTitle}
        sourceMediaUrl={sourceMediaUrl}
        sourceInput={sourceInput}
        ingestStatus={ingestStream.ingestStatus}
      />
      <FinishingThenRow
        plan={finishingPlan}
        mode={mode}
        onSkippedChange={setFinishingSkipped}
        blockedReason={canCommitFinishing ? null : NOT_CREATOR_LINE}
        disabled={ctaPhase !== "idle"}
      />
      <ClipStyleSettings
        mode={mode}
        defaultAspectRatio={clip.defaultAspectRatio}
        setDefaultAspectRatio={(defaultAspectRatio) => setClip({ defaultAspectRatio })}
        clipLengthPreset={clip.clipLengthPreset}
        setClipLengthPreset={(clipLengthPreset) => setClip({ clipLengthPreset })}
        captionPreset={clip.captionPreset}
        setCaptionPreset={(captionPreset) => setClip({ captionPreset })}
        autoHook={clip.autoHook}
        setAutoHook={(autoHook) => setClip({ autoHook })}
        removeSilences={clip.removeSilences}
        setRemoveSilences={(removeSilences) => setClip({ removeSilences })}
        removeFillerWords={clip.removeFillerWords}
        setRemoveFillerWords={(removeFillerWords) => setClip({ removeFillerWords })}
        addEmojis={clip.addEmojis}
        setAddEmojis={(addEmojis) => setClip({ addEmojis })}
        specificMoments={clip.specificMoments}
        setSpecificMoments={(specificMoments) => setClip({ specificMoments })}
        platformTargets={clip.platformTargets}
        setPlatformTargets={(platformTargets) => setClip({ platformTargets })}
        clipCountTarget={clip.clipCountTarget}
        setClipCountTarget={(clipCountTarget) => setClip({ clipCountTarget })}
        toneConstraints={clip.toneConstraints}
        setToneConstraints={(toneConstraints) => setClip({ toneConstraints })}
      />
      <Stack
        gap="2.5"
        position="sticky"
        bottom="0"
        zIndex="10"
        bg="bg"
        py="4"
      >
        {ingestFailed ? (
          <RetryImportBand
            projectId={projectId}
            errorCode={ingestStream.errorCode}
            fromDrivePicker={ingestFromDrivePicker}
            onRetried={() => {
              setIngestStart({ ingestStatus: "queued", errorCode: null });
              setRetryAttempt((attempt) => attempt + 1);
            }}
            onSaveAndFinishLater={handleSaveAndFinishLater}
            savingDraft={savingDraft}
            saveDraftError={saveDraftError}
          />
        ) : (
          <>
            {finalizeError && (
              <Flex
                role="alert"
                align="center"
                gap="2.5"
                px="3"
                py="2.5"
                bg="danger.subtle"
                borderRadius="l2"
                position="relative"
                overflow="hidden"
              >
                <Text fontSize="13px" fontWeight="500" color="danger.fg">
                  {finalizeError}
                </Text>
              </Flex>
            )}
            {finalizeError && finalizeUpgrade && <UploadRefusalUpgrade prompt={finalizeUpgrade} />}
            {ctaPhase === "idle" ? (
              <Box w="full" maxW="400px" mx="auto">
                <RecipeSetup form={recipeForm} context={recipeContext} looks={recipeLooks} variant="bar" />
              </Box>
            ) : null}
            <Button
              onClick={submitFinalize}
              disabled={ctaPhase !== "idle"}
              type="button"
              size="md"
              h="46px"
              w="full"
              maxW="400px"
              mx="auto"
            >
              {ctaPhase === "waiting" ? (
                <>
                  <Spinner size="xs" borderTopColor="brand.contrast" />
                  <Text ms="1.5">Waiting for import…</Text>
                </>
              ) : ctaPhase === "submitting" ? (
                <>
                  <Spinner size="xs" borderTopColor="brand.contrast" />
                  <Text ms="1.5">Working…</Text>
                </>
              ) : (
                <>
                  <Sparkles size={16} />
                  {mode === "clip" ? "Get AI clips" : "Create captioned video"}
                  <ArrowRight size={16} />
                </>
              )}
            </Button>
            <Text fontSize="12px" color="fg.subtle" textAlign="center">
              Need more time?{" "}
              <chakra.button
                type="button"
                onClick={handleSaveAndFinishLater}
                disabled={savingDraft}
                color="fg"
                textDecoration="underline"
                textUnderlineOffset="2px"
                cursor={savingDraft ? "default" : "pointer"}
                opacity={savingDraft ? 0.6 : 1}
                _hover={savingDraft ? undefined : { color: "fg.muted" }}
              >
                {savingDraft ? "saving…" : "Save and finish later"}
              </chakra.button>
              .
            </Text>
            {saveDraftError && (
              <Text fontSize="12px" color="danger.fg" textAlign="center">
                {saveDraftError}
              </Text>
            )}
          </>
        )}
      </Stack>
    </Stack>
  );
}
