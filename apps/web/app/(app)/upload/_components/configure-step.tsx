"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { ingestSnapshotQueryOptions, linkMetadataQueryOptions } from "@narriflow/api-client/ingest";
import { useQuery } from "@tanstack/react-query";
import { Box, chakra, Flex, Stack, Text } from "@chakra-ui/react";
import { Sparkles, ArrowRight } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import { Spinner } from "@narriflow/ui/components/spinner";
import { detectLinkProvider, type DraftFinishing, type GenerationMode, sourceLanguageCodeFromFormValue } from "@narriflow/validators";
import type { FinalizeAnswer, FinalizeSetupResult, FinalizeStartFailure, GenerationDraftSaveResult } from "@narriflow/validators/api/ingest";
import { ApiError, isApiError } from "@narriflow/api-client/core";
import { upgradePromptFromFailure } from "@/lib/authenticated-request-browser";
import { clipLengthsTooLong, processedSeconds } from "../../_shared/clip-limit-and-lengths";
import { speechCleanupCreditEstimate, speechCleanupCreditLine } from "../../_shared/speech-cleanup-options";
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
import { createDraftSaveQueue } from "../_lib/draft-save-queue";
import { finalizedFinishing, finishingPlan, reappliedFinishing, type UploadRecipeContext, type UploadRecipeForm } from "../_lib/upload-recipe-form";
import { adoptedDraft, createServerDraftReads } from "../_lib/configure-draft";
import { RecipeSetup, recipeLine, type RecipeLooks } from "./recipe-picker";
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
  /** The whole video's length as known so far; the finished import's probed one replaces it. */
  sourceDurationSec: number | null;
  /** The upload form: Configure edits its clip settings and can save them back to the Recipe. */
  recipeForm: UploadRecipeForm;
  recipeContext: UploadRecipeContext;
  recipeLooks: RecipeLooks;
  /** The Finishing switch, from the Recipe or the resumed draft. */
  initialFinishing: DraftFinishing | null;
  /** The version the next draft save is made against. */
  draftVersion: number;
  /** Only the person who started the import commits its Finishing. */
  canCommitFinishing: boolean;
  /** The settings Finalize already committed when a start was refused; shown read-only with Try again. */
  initialCommitted: FinalizeSetupResult | null;
}

const NOT_CREATOR_LINE = "Only the person who started this import can run its finishing. These clips will wait for review without it.";

type Setup = { contentPack: FinalizeSetupResult["committed"]["contentPack"]; languageCode: string | null; finishing: DraftFinishing | null };

/** The committed settings in a line, to compare with what this tab sent and to show read-only. */
function setupLine(setup: Setup) {
  const finishing = setup.finishing?.state === "on" ? setup.finishing.settings : null;
  return recipeLine({ languageCode: setup.languageCode, contentPack: setup.contentPack, finishing });
}

/** A start the server refused after committing the settings, as the failure the intake helpers read. */
function startFailureError(failure: FinalizeStartFailure) {
  // It arrived inside the finalize answer, not as a failed response.
  return new ApiError({ ...failure, status: 200 });
}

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
  sourceDurationSec,
  recipeForm,
  recipeContext,
  recipeLooks,
  initialFinishing,
  draftVersion,
  canCommitFinishing,
  initialCommitted,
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

  // Importing measures the video, so its exact length is read once the import is ready.
  const { data: imported } = useQuery({
    ...ingestSnapshotQueryOptions({ transport: intake.transport, scope: intake.scope, projectId }),
    enabled: ingestStream.ingestStatus === "ready",
    staleTime: 0,
  });
  const importedEdgeSec = imported && "project" in imported ? imported.project.sourceEdgeSec : null;

  const { clip } = recipeForm.state.settings;
  const setClip = recipeForm.setClip;

  // Which Recipe these settings came from stays in this tab, so a reload keeps the save-back row.
  const { applied } = recipeForm.state;
  const brandProfileId = recipeForm.state.settings.brandProfileId;
  useEffect(() => {
    writeLinkRecipeDraft(linkRecipeDraftKey(intake.scope.workspaceId, projectId), { applied, brandProfileId });
  }, [intake.scope.workspaceId, projectId, applied, brandProfileId]);

  // A draft keeps the switch whoever saves it; only the import's creator commits Finishing.
  const [finishing, setFinishing] = useState(initialFinishing);
  // Draft saves go one at a time, latest first, against the version the last one returned.
  const [drafts] = useState(() =>
    createDraftSaveQueue((draft, expectedVersion) => intake.actions.saveDraft(projectId, { ...draft, expectedVersion }), draftVersion),
  );
  // Which server draft this tab may take: only the latest read, and only a newer draft than it knows.
  const [reads] = useState(() => createServerDraftReads(drafts.version));
  // What the import committed, from the last finalize answer. Once set, Configure shows it read-only.
  const [accepted, setAccepted] = useState<FinalizeSetupResult | null>(initialCommitted);
  // Set when this tab took the server's newer draft in place of its own changes.
  const [draftNotice, setDraftNotice] = useState<string | null>(null);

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

  function draftSetup(switched = finishing): Setup {
    return {
      contentPack: currentContentPack,
      languageCode: sourceLanguageCodeFromFormValue(recipeForm.state.settings.languageCode),
      finishing: switched,
    };
  }

  /** Shows the server's newer draft in place of this tab's settings, when `adoptable` still allows it. */
  function adopt(draft: Parameters<typeof adoptedDraft>[0], adoptable: (version: number) => boolean) {
    const { applied, settings, brandTemplateId } = recipeForm.state;
    const adopted = adoptedDraft(draft, { applied, brandProfileId: settings.brandProfileId, brandTemplateId });
    // A later read, or a change this tab saved since, wins over this answer.
    if (!adoptable(adopted.version)) return;
    recipeForm.replace(adopted.form);
    setFinishing(adopted.finishing);
    drafts.adopt(adopted.version);
    if (adopted.committed) setAccepted(adopted.committed);
    setDraftNotice("Updated in another tab.");
  }

  // A save refused as stale means another tab saved a newer draft. This tab
  // never sends its settings over it: it shows the server's draft instead, and
  // the person makes their change again if they still want it.
  async function adoptServerDraft() {
    const adoptable = reads.begin();
    let result: Awaited<ReturnType<typeof intake.actions.resume>>;
    try {
      result = await intake.actions.resume(projectId);
    } catch {
      setDraftNotice("These settings changed in another tab. Reload to see them.");
      return;
    }
    if (result.outcome === "open_project") {
      router.push(`/projects/${projectId}`);
      return;
    }
    if (result.outcome !== "resume") {
      setDraftNotice("These settings changed in another tab. Reload to see them.");
      return;
    }
    adopt(result.data, adoptable);
  }

  function afterSave(result: GenerationDraftSaveResult) {
    if (!result.saved && result.reason === "stale") return adoptServerDraft();
  }

  // A quiet draft write when the Finishing switch moves (Commit wrote the first
  // draft). "Save and finish later" is the explicit save, through the same queue.
  function setFinishingSkipped(skipped: boolean) {
    if (!finishing) return;
    const next: DraftFinishing = { ...finishing, state: skipped ? "off" : "on" };
    setFinishing(next);
    setDraftNotice(null);
    void drafts.save(draftSetup(next)).then(afterSave).catch(() => undefined);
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
    // Committed settings are already kept: the Project page continues with them.
    if (!accepted) {
      try {
        const result = await drafts.save(draftSetup());
        if (!result.saved && result.reason === "stale") {
          setSavingDraft(false);
          await adoptServerDraft();
          return;
        }
      } catch (error) {
        setSavingDraft(false);
        setSaveDraftError(intakeFailureMessage(error, "Could not save your settings. Please try again."));
        return;
      }
    }
    void intake.accepted();
    router.push(`/projects/${projectId}`);
  }

  async function submitFinalize() {
    setCtaPhase("submitting");
    setFinalizeError(null);
    setFinalizeUpgrade(null);

    const sent = draftSetup(finalizedFinishing(finishing, recipeContext.finishingAvailable));
    let result: FinalizeAnswer;
    try {
      // Made from this tab's own latest draft: its saves land first.
      await drafts.idle();
      result = await intake.actions.finalize(projectId, { ...sent, expectedVersion: drafts.version() });
    } catch (error) {
      setCtaPhase("idle");
      setFinalizeError(intakeFailureMessage(error, "Could not start clip generation. Please try again."));
      // Same refusal shape as Commit, so Configure can offer the plan that admits the source.
      setFinalizeUpgrade(isApiError(error) ? upgradePromptFromFailure(failureFromApiError(error)) : null);
      return;
    }
    // Another tab saved a newer draft than this one was made from: nothing was
    // committed, and this tab shows that draft before anything is finalized.
    if ("stale" in result) {
      setCtaPhase("idle");
      const { version, ...draft } = result.draft;
      adopt({ ...draft, draftVersion: version, committed: null, ingestStatus: ingestStream.ingestStatus }, reads.begin());
      return;
    }
    // The answer is what the import committed, whoever committed it first.
    setAccepted(result);
    if (result.startFailure) {
      const error = startFailureError(result.startFailure);
      setCtaPhase("idle");
      setFinalizeError(intakeFailureMessage(error, "Could not start clip generation. Please try again."));
      setFinalizeUpgrade(upgradePromptFromFailure(failureFromApiError(error)));
      return;
    }
    if (result.started) {
      // Another tab or person may have submitted first; their settings are the ones running.
      const adopted =
        setupLine(result.committed) !== setupLine(sent) ||
        result.committed.finishing?.state !== sent.finishing?.state ||
        (!canCommitFinishing && result.finishing === "applied");
      if (result.finishing === "dropped_not_creator") {
        toaster.create({ type: "info", title: "Started without finishing", description: NOT_CREATOR_LINE });
      } else if (adopted) {
        toaster.create({ type: "info", title: "Started with the settings submitted first", description: setupLine(result.committed) });
      }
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
  const committed = accepted?.committed ?? null;
  const shownFinishing = committed ? committed.finishing : finishing;
  const videoSec = processedSeconds(importedEdgeSec ?? sourceDurationSec, processingRange);
  // The length field says why. Submitting would spend credits on a run that can't make a clip.
  const tooShort = mode === "clip" && !committed && clipLengthsTooLong(clip.clipLengthRanges, videoSec);
  const notCreator = committed ? accepted?.finishing === "dropped_not_creator" : !canCommitFinishing;
  const cleanupCreditLine = mode === "clip" && !committed ? speechCleanupCreditLine(speechCleanupCreditEstimate(clip.speechCleanup, clip, videoSec), clip.speechCleanup) : null;

  return (
    <Stack gap="5" maxW="860px" mx="auto" animation="fade-up">
      <ImportPill
        title={displayTitle}
        sourceMediaUrl={sourceMediaUrl}
        sourceInput={sourceInput}
        ingestStatus={ingestStream.ingestStatus}
      />
      <FinishingThenRow
        plan={finishingPlan(shownFinishing, recipeContext.finishingAvailable)}
        mode={mode}
        onSkippedChange={setFinishingSkipped}
        blockedReason={notCreator ? NOT_CREATOR_LINE : null}
        disabled={ctaPhase !== "idle" || committed !== null}
      />
      {committed ? (
        <Stack gap="1" px="3" py="2.5" borderRadius="l2" bg="bg.soft">
          <Text fontSize="13px" color="fg">
            This import continues with the settings it was submitted with.
          </Text>
          <Text fontSize="12px" color="fg.muted">
            {setupLine(committed)}
          </Text>
        </Stack>
      ) : (
        <ClipStyleSettings
          mode={mode}
          defaultAspectRatio={clip.defaultAspectRatio}
          setDefaultAspectRatio={(defaultAspectRatio) => setClip({ defaultAspectRatio })}
          maxClips={clip.maxClips}
          setMaxClips={(maxClips) => setClip({ maxClips })}
          clipLengthRanges={clip.clipLengthRanges}
          setClipLengthRanges={(clipLengthRanges) => setClip({ clipLengthRanges })}
          videoSec={videoSec}
          captionPreset={clip.captionPreset}
          setCaptionPreset={(captionPreset) => setClip({ captionPreset })}
          autoHook={clip.autoHook}
          setAutoHook={(autoHook) => setClip({ autoHook })}
          speechCleanup={clip.speechCleanup}
          setSpeechCleanup={(speechCleanup) => setClip({ speechCleanup })}
          addEmojis={clip.addEmojis}
          setAddEmojis={(addEmojis) => setClip({ addEmojis })}
          specificMoments={clip.specificMoments}
          setSpecificMoments={(specificMoments) => setClip({ specificMoments })}
        />
      )}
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
            {ctaPhase === "idle" && !committed ? (
              <Box w="full" maxW="400px" mx="auto">
                <RecipeSetup
                  form={recipeForm}
                  context={recipeContext}
                  looks={recipeLooks}
                  variant="bar"
                  // Applying a snapshot again replaces the Finishing with that snapshot's too.
                  onApplied={(state) => setFinishing(reappliedFinishing(state, mode))}
                />
              </Box>
            ) : null}
            {tooShort && (
              <Text fontSize="12px" color="warning.fg" textAlign="center">
                Choose a shorter clip length or Auto.
              </Text>
            )}
            <Button
              onClick={submitFinalize}
              disabled={ctaPhase !== "idle" || tooShort}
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
                  {committed ? "Try again" : mode === "clip" ? "Get AI clips" : "Create captioned video"}
                  <ArrowRight size={16} />
                </>
              )}
            </Button>
            {cleanupCreditLine && (
              <Text fontSize="12px" color="fg.muted" textAlign="center" fontVariantNumeric="tabular-nums">
                {cleanupCreditLine}
              </Text>
            )}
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
            {draftNotice && !saveDraftError && (
              <Text role="status" fontSize="12px" color="fg.muted" textAlign="center">
                {draftNotice}
              </Text>
            )}
          </>
        )}
      </Stack>
    </Stack>
  );
}
