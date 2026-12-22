"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Box, chakra, Flex, HStack, Stack, Text } from "@chakra-ui/react";
import { AlertTriangle, Upload } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import { toaster } from "@narriflow/ui/components/toaster";
import Link from "next/link";
import type { BrandTemplateSummary, GenerationMode, LinkProviderId, RecipeSnapshot } from "@narriflow/validators";
import { googleDriveFileViewUrl, hasFeature, MAX_UPLOAD_SIZE_BYTES, MAX_UPLOAD_SIZE_LABEL, uploadMimeTypeForFile } from "@narriflow/validators";
import { SourceComposer } from "@/app/_components/source-composer/source-composer";
import { checkSourceFile, checkSourceLink, type LinkProblem } from "@/app/_components/source-composer/source-checks";
import { forgetDrivePick, receiveDrivePick, receiveHandedOffFile } from "@/app/_components/source-composer/source-handoff";
import { clipLengthsTooLong, processedSeconds } from "../../_shared/clip-limit-and-lengths";
import { speechCleanupCreditEstimate, speechCleanupCreditLine } from "../../_shared/speech-cleanup-options";
import { LENGTH_UNAVAILABLE_LABEL } from "../../_shared/processing-timeline";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import { LanguageSelect } from "./language-select";
import { RecipeSetup, type RecipeLooks } from "./recipe-picker";
import { importGenerationContext, resumedRecipeForm, type UploadRecipeContext, useUploadRecipeForm } from "../_lib/upload-recipe-form";
import { linkRecipeDraftKey, resumedLinkRecipe } from "../_lib/link-recipe-draft";
import { ClipStyleSettings } from "./clip-style-settings";
import { SourceSetupFlow } from "./source-setup-flow";
import { VideoPreview } from "./video-preview";
import { BrandTemplatePicker, type UploadBrandProfile } from "./brand-template-picker";
import { FrozenUploadSetup } from "./frozen-upload-setup";
import { focusUploadSessionStatusForPhase, UploadSessionSecondaryActions, UploadSessionStatusPanel } from "./upload-session-status";
import { useIntake } from "../_lib/intake-context";
import { safelyGetUploadResumeStorage, savedUploadSetup } from "../_lib/upload-resume";
import { createUploadSessionBrowserAdapter } from "../_lib/upload-session-browser";
import type { DrivePick } from "../_lib/google-drive-picker";
import type { SourcePickerConfig } from "../_lib/source-pickers";
import { SourcePickers } from "./source-pickers";
import { LengthButton, planFit } from "./source-card";
import { LinkImportFlow, type LinkResumeData, type UploadUsageSummary } from "./link-import-flow";

type TabId = "file" | "link";

/** Failure notice: Labeled danger panel with an icon — never muted small text. */
function ErrorNotice({ message }: { message: string }) {
  return (
    <Flex role="alert" align="center" gap="2.5" px="3" py="2.5" bg="danger.subtle" borderRadius="l2">
      <Box color="danger.fg" flexShrink={0}>
        <AlertTriangle size={14} strokeWidth={2} />
      </Box>
      <Text fontSize="13px" fontWeight="500" color="danger.fg">
        {message}
      </Text>
    </Flex>
  );
}

interface UploadShellProps {
  /** Saved Recipes the setup form can be filled from, and the Workspace's
   *  default Recipe (null when none). */
  recipes: { items: RecipeSnapshot[]; defaultId: string | null };
  brandTemplates: {
    builtIns: BrandTemplateSummary[];
    mine: BrandTemplateSummary[];
    /** The look an import with no brand gets now; previews only, never submitted. */
    effectiveDefaultId: string | null;
  };
  brandProfiles: { items: UploadBrandProfile[]; defaultId: string | null };
  /** A link chosen on the landing page or home (`/upload?url=…`). */
  initialUrl?: string | null;
  /** A file chosen on the landing page or home waits in the hand-off (`/upload?file=1`). */
  initialFile?: boolean;
  /** A Google Drive file picked on home waits in the hand-off (`/upload?drive=1`). */
  initialDrive?: boolean;
  initialMode?: GenerationMode;
  /** Present when the page mounted with `?project=<id>` — the link flow's
   *  Step 2 (Configure) resume, read from the resume query. */
  resumeData: LinkResumeData | null;
  usageSummary: UploadUsageSummary;
  youtubeImportAvailable: boolean;
  youtubeImportUnavailableMessage: string;
  /** Cloud file pickers the deployment has configured. */
  sourcePickers: SourcePickerConfig;
}

/** "Video file · 1.4 GB": what a chosen file is and how big. */
function fileDetail(file: File): string {
  const kind = file.type.startsWith("audio/") ? "Audio file" : "Video file";
  const gb = file.size / 1024 ** 3;
  const size = gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.max(1, Math.round(file.size / 1024 ** 2))} MB`;
  return `${kind} · ${size}`;
}

export function UploadShell({
  recipes,
  brandTemplates,
  brandProfiles,
  initialUrl,
  initialFile = false,
  initialDrive = false,
  initialMode = "clip",
  resumeData,
  usageSummary,
  youtubeImportAvailable,
  youtubeImportUnavailableMessage,
  sourcePickers,
}: UploadShellProps) {
  const router = useRouter();
  const intake = useIntake();
  const createUploadAdapter = useCallback(
    () =>
      createUploadSessionBrowserAdapter({
        storage: safelyGetUploadResumeStorage(() => window.localStorage),
        // The bytes go straight to storage; only these five commands reach the API.
        controls: intake.actions.uploadSessions,
        navigate(projectId) {
          void intake.accepted();
          router.push(`/projects/${projectId}`);
        },
      }),
    [router, intake],
  );
  // A disposed adapter ignores every later call, so the effect that disposes
  // an adapter must also be the one that created it. A memoized adapter
  // disposed by an effect cleanup survives React's remounts (Strict Mode, Fast
  // Refresh) and then silently drops every upload.
  const [uploadAdapter, setUploadAdapter] = useState(createUploadAdapter);
  useEffect(() => {
    const adapter = createUploadAdapter();
    setUploadAdapter(adapter);
    return () => adapter.dispose();
  }, [createUploadAdapter]);
  const uploadSnapshot = useSyncExternalStore(uploadAdapter.subscribe, uploadAdapter.snapshot, uploadAdapter.snapshot);
  const confirmUploadUnload = uploadAdapter.shouldConfirmUnload();

  // A link that can be imported opens its settings; anything else waits in the composer with the reason.
  // A Drive pick from home is read once, before the first render.
  const [handedDrive] = useState(() => (initialDrive ? receiveDrivePick() : null));
  // Taken once this page shows it; a render React discards before then still finds it.
  useEffect(() => {
    if (handedDrive) forgetDrivePick(handedDrive);
  }, [handedDrive]);
  const [opening] = useState((): { link: { url: string; provider: LinkProviderId } | null; url: string; notice: LinkProblem | null } => {
    if (handedDrive) return { link: { url: googleDriveFileViewUrl(handedDrive.fileId), provider: "gdrive" }, url: "", notice: null };
    if (!initialUrl?.trim()) return { link: null, url: "", notice: null };
    const check = checkSourceLink(initialUrl);
    if (!check.ok) return { link: null, url: initialUrl.trim(), notice: check.problem };
    if (check.provider === "youtube" && !youtubeImportAvailable) {
      return { link: null, url: check.url, notice: { message: youtubeImportUnavailableMessage } };
    }
    return { link: check, url: "", notice: null };
  });

  // Source state
  const [activeTab, setActiveTab] = useState<TabId>(resumeData || opening.link ? "link" : "file");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [linkUrl, setLinkUrl] = useState(opening.link?.url ?? "");
  const [linkProvider, setLinkProvider] = useState<LinkProviderId | null>(opening.link?.provider ?? null);
  // A Google Drive Picker choice, held only until Commit sends it to the server.
  const [driveFile, setDriveFile] = useState<DrivePick | null>(handedDrive);
  const [composerUrl, setComposerUrl] = useState(opening.url);
  const [composerNotice, setComposerNotice] = useState<LinkProblem | null>(opening.notice);
  // A file handed over from the landing page or home arrives after the first render.
  const [receiving, setReceiving] = useState(initialFile);

  // Settings: one form, filled from the default Recipe once when the page
  // opens, or from a resumed link draft. Below the plan for Brand Profiles no
  // brand is offered, so the picker explains the upgrade instead.
  const brandProfilesAvailable = hasFeature(usageSummary.tier, "brand.profiles");
  const offeredProfiles = brandProfilesAvailable ? brandProfiles.items : [];
  const recipeContext: UploadRecipeContext = {
    recipes: recipes.items,
    defaultRecipeId: recipes.defaultId,
    brandProfiles: offeredProfiles,
    brandProfilesAvailable,
    defaultBrandProfileId: brandProfiles.defaultId,
    initialMode,
    finishingAvailable: hasFeature(usageSummary.tier, "campaign.operations"),
  };
  const recipeForm = useUploadRecipeForm(
    recipeContext,
    resumeData
      ? () =>
          resumedRecipeForm(resumeData, {
            ...resumedLinkRecipe(linkRecipeDraftKey(intake.scope.workspaceId, resumeData.projectId), resumeData.brandProfileId),
            brandTemplateId: resumeData.brandTemplateId,
          })
      : undefined,
  );
  const { settings, brandTemplateId } = recipeForm.state;
  const { languageCode, brandProfileId, clip } = settings;
  const { mode } = clip;
  const setMode = (next: GenerationMode) => recipeForm.setClip({ mode: next });
  const recipeLooks: RecipeLooks = {
    templates: [...brandTemplates.mine, ...brandTemplates.builtIns],
    brandProfiles: offeredProfiles,
    defaultTemplateId: brandTemplates.effectiveDefaultId,
    defaultBrandProfileId: brandProfiles.defaultId,
  };
  const [durationSec, setDurationSec] = useState<number | null>(null);
  // The file's length couldn't be read: the page says so instead of reading forever.
  const [durationUnavailable, setDurationUnavailable] = useState(false);
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(0);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const uploadStatusRef = useRef<HTMLDivElement | null>(null);

  const busy = ["preparing", "uploading", "verifying", "queued"].includes(uploadSnapshot.phase);
  const uploadSourceLocked = uploadSnapshot.phase !== "idle";

  // Full-page drop target state
  const [pageDragActive, setPageDragActive] = useState(false);
  const dragDepthRef = useRef(0);

  // Auto-fill title from filename
  useEffect(() => {
    if (title.trim()) return;
    if (activeTab === "file" && file) {
      setTitle(file.name.replace(/\.[^/.]+$/, ""));
    }
  }, [activeTab, file, title]);

  useEffect(() => {
    focusUploadSessionStatusForPhase(uploadSnapshot.phase, uploadStatusRef.current);
  }, [uploadSnapshot.phase]);

  useEffect(() => {
    if (!confirmUploadUnload) return;
    const confirmInterruptedTransfer = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", confirmInterruptedTransfer);
    return () => window.removeEventListener("beforeunload", confirmInterruptedTransfer);
  }, [confirmUploadUnload]);

  const previewSource = useMemo(() => (activeTab === "file" && file ? { kind: "file" as const, file } : null), [activeTab, file]);

  // A new file starts its length over.
  const sourceIdentity = previewSource ? `${previewSource.file.name}:${previewSource.file.size}:${previewSource.file.lastModified}` : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: sourceIdentity is an explicit reset trigger for derived duration state.
  useEffect(() => {
    setDurationSec(null);
    setDurationUnavailable(false);
    setStartSec(0);
    setEndSec(0);
  }, [sourceIdentity]);

  function handleDurationKnown(seconds: number) {
    setDurationUnavailable(false);
    setDurationSec((prev) => {
      if (prev === seconds) return prev;
      setStartSec(0);
      setEndSec(seconds);
      return seconds;
    });
  }

  const acceptFile = useCallback((next: File) => {
    setFile(next);
    setActiveTab("file");
    setErrorMessage(null);
    setComposerNotice(null);
    setDurationSec(null);
    setDurationUnavailable(false);
    setStartSec(0);
    setEndSec(0);
  }, []);

  // The hand-off is read once; the page's address forgets it so a reload starts from the composer.
  const received = useRef(false);
  useEffect(() => {
    if (!initialFile || received.current) return;
    received.current = true;
    void receiveHandedOffFile().then((handed) => {
      if (handed.kind === "file") acceptFile(handed.file);
      else if (handed.kind === "lost") {
        setComposerNotice({ message: `“${handed.name}” wasn't kept while you signed in. Choose it again to continue.` });
      }
      setReceiving(false);
      router.replace(initialMode === "caption_only" ? "/upload?mode=caption_only" : "/upload", { scroll: false });
    });
  }, [initialFile, initialMode, acceptFile, router]);

  // Full-page drop target: dropping anywhere on /upload accepts the file
  // (and stops the browser from navigating away).
  useEffect(() => {
    function hasFiles(event: DragEvent) {
      return Array.from(event.dataTransfer?.types ?? []).includes("Files");
    }
    function onDragEnter(event: DragEvent) {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setPageDragActive(true);
    }
    function onDragOver(event: DragEvent) {
      if (!hasFiles(event)) return;
      event.preventDefault();
    }
    function onDragLeave(event: DragEvent) {
      if (!hasFiles(event)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setPageDragActive(false);
    }
    function onDrop(event: DragEvent) {
      dragDepthRef.current = 0;
      setPageDragActive(false);
      if (!hasFiles(event)) return;
      event.preventDefault();
      // The composer checks and takes the drops that land on it.
      if (event.target instanceof Element && event.target.closest("[data-source-composer]")) return;
      if (busy || uploadSourceLocked) return;
      const dropped = event.dataTransfer?.files?.[0];
      if (!dropped) return;
      const refusal = checkSourceFile(dropped);
      if (refusal) toaster.error({ title: "This file can't be used", description: refusal });
      else acceptFile(dropped);
    }
    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [busy, uploadSourceLocked, acceptFile]);

  // A file picked again while its earlier upload is still open continues that
  // Upload Session, whose settings the server froze: the form shows those,
  // read-only. Read again as the session moves, so a discard frees the form, and
  // so does a closed session: a fresh upload uses what the form shows.
  const uploadPhase = uploadSnapshot.phase;
  const uploadsFresh = uploadSnapshot.canStartFresh;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the saved record changes with the session's phase.
  const frozenSetup = useMemo(
    () => (activeTab === "file" && file && !uploadsFresh ? savedUploadSetup(safelyGetUploadResumeStorage(() => window.localStorage), file) : null),
    [activeTab, file, uploadPhase, uploadsFresh],
  );

  const sourceChosen = Boolean(resumeData) || (activeTab === "file" && Boolean(file)) || (activeTab === "link" && linkUrl.trim().length > 0);

  const videoSec = processedSeconds(durationSec, processingRange());
  // The length field says why. Submitting would spend credits on a run that can't make a clip.
  const tooShort = mode === "clip" && !frozenSetup && clipLengthsTooLong(clip.clipLengthRanges, videoSec);
  const submitDisabled = busy || !file || !title.trim() || tooShort;
  const cleanupCreditLine = mode === "clip" && !frozenSetup ? speechCleanupCreditLine(speechCleanupCreditEstimate(clip.speechCleanup, clip, videoSec), clip.speechCleanup) : null;
  const fit = planFit(usageSummary, durationSec, "Credits confirmed after upload");

  function chooseLink(url: string, provider: LinkProviderId) {
    setErrorMessage(null);
    setComposerNotice(null);
    setActiveTab("link");
    setLinkUrl(url);
    setLinkProvider(provider);
    setDriveFile(null);
  }

  function chooseDriveFile(picked: DrivePick) {
    chooseLink(googleDriveFileViewUrl(picked.fileId), "gdrive");
    setDriveFile(picked);
  }

  function handleChangeSource() {
    if (busy || uploadSourceLocked) return;
    setFile(null);
    setLinkUrl("");
    setLinkProvider(null);
    setDriveFile(null);
    setErrorMessage(null);
    setTitle("");
    setActiveTab("file");
  }

  /** This source's processing range: null unless part of a known duration is chosen. */
  function processingRange() {
    const hasKnownDuration = typeof durationSec === "number" && durationSec > 0;
    const nextStartSec = Math.max(0, Math.floor(startSec));
    const nextEndSec = hasKnownDuration ? Math.min(durationSec, Math.max(nextStartSec + 1, Math.floor(endSec))) : null;
    const hasCustomWindow = hasKnownDuration && nextEndSec !== null && (nextStartSec > 0 || nextEndSec < durationSec);

    return {
      processingStartSec: hasCustomWindow ? nextStartSec : null,
      processingEndSec: hasCustomWindow ? nextEndSec : null,
    };
  }

  async function handleFileUploadAndGenerate() {
    if (!file || !title.trim()) {
      setErrorMessage("Add a title and choose a file.");
      return;
    }
    if (file.size > MAX_UPLOAD_SIZE_BYTES) {
      setErrorMessage(`That file is over the ${MAX_UPLOAD_SIZE_LABEL} limit. Trim it before uploading.`);
      return;
    }
    if (!uploadMimeTypeForFile(file)) {
      setErrorMessage("Unsupported file type. Upload an MP4, MOV, WebM, MKV, MP3, WAV, M4A or AAC file.");
      return;
    }

    setErrorMessage(null);
    await (uploadsFresh ? uploadAdapter.startFresh : uploadAdapter.start)({
      file,
      title: title.trim(),
      brandTemplateId,
      brandProfileId,
      generationContext: { ...importGenerationContext(recipeForm.state, processingRange()), ...(recipeForm.submittedFinishing && { finishing: recipeForm.submittedFinishing }) },
      declaredDurationSeconds: durationSec,
    });
  }

  const submitLabel = mode === "caption_only" ? "Upload & create captions" : "Upload & get AI clips";

  if (receiving) return null;

  return (
    <Box position="relative">
      {/* Full-page drop overlay — dropping anywhere on /upload works. */}
      {pageDragActive && !(busy || uploadSourceLocked) && (
        <Flex position="fixed" inset="0" zIndex="overlay" align="center" justify="center" bg="bg/85" backdropFilter="blur(2px)" pointerEvents="none">
          <Flex direction="column" align="center" gap="3" px="12" py="10" borderWidth="1px" borderColor="accent.solid" borderRadius="l3" bg="bg.panel">
            <Box color="accent.fg">
              <Upload size={24} strokeWidth={1.75} />
            </Box>
            <Text textStyle="title" fontSize="18px" color="fg">
              {sourceChosen ? "Drop to use this file instead" : "Drop to upload"}
            </Text>
            <Text fontSize="13px" color="fg.muted">
              Anywhere on this page
            </Text>
          </Flex>
        </Flex>
      )}

      {!sourceChosen ? (
        <Stack gap="6" maxW="640px" mx="auto" pt={{ base: "2", md: "8" }} animation="fade-up">
          <Stack gap="1.5" textAlign="center">
            <chakra.h1 textStyle="title" fontSize={{ base: "22px", md: "26px" }} fontWeight="560" letterSpacing="-0.02em">
              What are we making?
            </chakra.h1>
            <Text fontSize="13.5px" color="fg.muted">
              Choose clips or captions, then add a link or a file.
            </Text>
          </Stack>
          <SourceComposer
            tone="app"
            mode={mode}
            onModeChange={setMode}
            url={composerUrl}
            onUrlChange={setComposerUrl}
            onLink={(link) => chooseLink(link.url, link.provider)}
            onFile={acceptFile}
            refuseLink={(provider) => (provider === "youtube" && !youtubeImportAvailable ? youtubeImportUnavailableMessage : null)}
            notice={
              composerNotice ? (
                <>
                  {composerNotice.message}
                  {composerNotice.action ? (
                    <>
                      {" "}
                      <Link href={composerNotice.action.href}>{composerNotice.action.label}</Link>
                    </>
                  ) : null}
                </>
              ) : null
            }
            startWith={initialFile ? "file" : "link"}
            below={
              <Stack gap="3">
                <SourcePickers
                  config={sourcePickers}
                  disabled={busy || uploadSourceLocked}
                  onDriveFile={chooseDriveFile}
                  onDropboxLink={(link) => chooseLink(link, "dropbox")}
                  onError={setErrorMessage}
                />
                {errorMessage && <ErrorNotice message={errorMessage} />}
              </Stack>
            }
          />
        </Stack>
      ) : activeTab === "link" ? (
        <LinkImportFlow
          linkUrl={resumeData?.sourceMediaUrl ?? linkUrl}
          linkProvider={(resumeData?.sourceProvider as LinkProviderId | null) ?? linkProvider ?? "youtube"}
          recipeForm={recipeForm}
          recipeContext={recipeContext}
          recipeLooks={recipeLooks}
          brandTemplates={brandTemplates}
          brandProfiles={{ ...brandProfiles, items: offeredProfiles }}
          usageSummary={usageSummary}
          resumeData={resumeData}
          driveFile={driveFile}
          onCommitted={() => setDriveFile(null)}
          onChangeSource={handleChangeSource}
        />
      ) : (
        <SourceSetupFlow
          title={title}
          onTitleChange={setTitle}
          sourceLabel={file?.name ?? "Local file"}
          sourceDetail={file ? fileDetail(file) : null}
          mode={mode}
          onModeChange={setMode}
          modeLocked={Boolean(frozenSetup)}
          canContinue={Boolean(file) && Boolean(title.trim()) && !fit.blocked}
          blockedReason={!title.trim() ? "Name the project to continue." : null}
          locked={busy || (uploadSourceLocked && !uploadsFresh)}
          sourceLocked={busy || uploadSourceLocked}
          onChangeSource={handleChangeSource}
          media={
            <VideoPreview
              source={previewSource}
              onDurationKnown={handleDurationKnown}
              onDurationUnavailable={() => setDurationUnavailable(true)}
              durationSec={durationSec}
            />
          }
          length={
            <LengthButton
              durationSec={durationSec}
              startSec={startSec}
              endSec={endSec}
              unknown={durationUnavailable ? LENGTH_UNAVAILABLE_LABEL : "Reading length…"}
              disabled={Boolean(frozenSetup)}
              onChange={(start, end) => {
                setStartSec(start);
                setEndSec(end);
              }}
            />
          }
          notices={fit.limitMessage ? <PlanLimitNotice message={fit.limitMessage} upgrade={fit.upgrade} /> : null}
          creditLine={fit.creditLine}
          settings={
            frozenSetup ? (
              <FrozenUploadSetup setup={frozenSetup} profiles={brandProfiles.items} />
            ) : (
              <>
                <RecipeSetup
                  form={recipeForm}
                  context={recipeContext}
                  looks={recipeLooks}
                  brand={
                    <BrandTemplatePicker
                      builtIns={brandTemplates.builtIns}
                      mine={brandTemplates.mine}
                      profiles={offeredProfiles}
                      profileValue={brandProfileId}
                      value={brandTemplateId}
                      onProfileChange={recipeForm.setBrand}
                      onChange={recipeForm.setBrandTemplateId}
                      noBrandTemplateId={brandTemplates.effectiveDefaultId}
                    />
                  }
                />
                <LanguageSelect value={languageCode} onChange={recipeForm.setLanguage} inlineLabel />
              </>
            )
          }
          configuration={
            frozenSetup ? (
              <FrozenUploadSetup setup={frozenSetup} profiles={brandProfiles.items} />
            ) : (
              <ClipStyleSettings
                mode={mode}
                defaultAspectRatio={clip.defaultAspectRatio}
                setDefaultAspectRatio={(defaultAspectRatio) => recipeForm.setClip({ defaultAspectRatio })}
                maxClips={clip.maxClips}
                setMaxClips={(maxClips) => recipeForm.setClip({ maxClips })}
                clipLengthRanges={clip.clipLengthRanges}
                setClipLengthRanges={(clipLengthRanges) => recipeForm.setClip({ clipLengthRanges })}
                videoSec={videoSec}
                captionPreset={clip.captionPreset}
                setCaptionPreset={(captionPreset) => recipeForm.setClip({ captionPreset })}
                autoHook={clip.autoHook}
                setAutoHook={(autoHook) => recipeForm.setClip({ autoHook })}
                speechCleanup={clip.speechCleanup}
                setSpeechCleanup={(speechCleanup) => recipeForm.setClip({ speechCleanup })}
                addEmojis={clip.addEmojis}
                setAddEmojis={(addEmojis) => recipeForm.setClip({ addEmojis })}
                specificMoments={clip.specificMoments}
                setSpecificMoments={(specificMoments) => recipeForm.setClip({ specificMoments })}
              />
            )
          }
          actions={
            <Stack gap="3" pt="1">
              <UploadSessionStatusPanel snapshot={uploadSnapshot} statusRef={uploadStatusRef} />
              {errorMessage && <ErrorNotice message={errorMessage} />}
              {uploadSnapshot.phase === "idle" && !frozenSetup ? (
                <Box w="full" maxW="480px" mx="auto">
                  <RecipeSetup form={recipeForm} context={recipeContext} looks={recipeLooks} variant="bar" />
                </Box>
              ) : null}
              {tooShort && (
                <Text fontSize="12px" color="warning.fg" textAlign="center">
                  Choose a shorter clip length or Auto.
                </Text>
              )}
              <HStack gap="2" w="full" maxW="480px" mx="auto">
                <Button disabled={submitDisabled} onClick={() => void handleFileUploadAndGenerate()} type="button" size="md" flex="1" h="46px">
                  {uploadSnapshot.phase === "paused" || (uploadSnapshot.phase === "idle" && frozenSetup)
                    ? "Resume upload"
                    : uploadSnapshot.canStartFresh
                      ? "Start fresh upload"
                      : uploadSnapshot.phase === "failed"
                        ? "Try upload again"
                        : uploadSnapshot.phase === "verifying"
                          ? "Verifying…"
                          : uploadSnapshot.phase === "uploading"
                            ? "Uploading…"
                            : uploadSnapshot.phase === "preparing"
                              ? "Preparing…"
                              : submitLabel}
                </Button>
                <UploadSessionSecondaryActions
                  snapshot={uploadSnapshot}
                  onPause={() => void uploadAdapter.pause()}
                  onDiscard={() => void uploadAdapter.discard()}
                />
              </HStack>
              {cleanupCreditLine && (
                <Text fontSize="12px" color="fg.muted" textAlign="center" fontVariantNumeric="tabular-nums">
                  {cleanupCreditLine}
                </Text>
              )}
            </Stack>
          }
        />
      )}
    </Box>
  );
}
