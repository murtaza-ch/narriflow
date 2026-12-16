"use client";

import { authEntryHref } from "@/lib/auth-entry";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useRouter } from "next/navigation";
import { Box, chakra, Flex, Grid, HStack, Stack, Text } from "@chakra-ui/react";
import {
  AlertTriangle,
  Upload,
  Link2,
  AudioLines,
  ArrowRight,
  ChevronDown,
  Clock,
} from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import { Input } from "@narriflow/ui/components/input";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { Spinner } from "@narriflow/ui/components/spinner";
import { Radio, RadioGroup } from "@narriflow/ui/components/radio";
import { toaster } from "@narriflow/ui/components/toaster";
import type {
  BrandTemplateSummary,
  GenerationMode,
  LinkProviderId,
  RecipeSnapshot,
} from "@narriflow/validators";
import {
  detectLinkProvider,
  googleDriveFileViewUrl,
  hasFeature,
  LINK_PROVIDERS,
  MAX_UPLOAD_SIZE_BYTES,
  uploadMimeTypeByExtension,
  uploadMimeTypeForFile,
  uploadMimeTypes,
} from "@narriflow/validators";
import { isApiError } from "@narriflow/api-client/core";
import { formatDate, formatTimecode } from "@/lib/format";
import {
  authenticatedRequestFailureMessage,
  classifyAuthenticatedRequestFailure,
  upgradePromptFromFailure,
  type BrowserRequestFailure,
} from "@/lib/authenticated-request-browser";
import { clipLengthsTooLong, processedSeconds } from "../../_shared/clip-limit-and-lengths";
import type { UpgradePrompt } from "../../_components/upgrade";
import { LanguageSelect } from "./language-select";
import { RecipeSetup, type RecipeLooks } from "./recipe-picker";
import { importGenerationContext, resumedRecipeForm, type UploadRecipeContext, useUploadRecipeForm } from "../_lib/upload-recipe-form";
import { linkRecipeDraftKey, resumedLinkRecipe } from "../_lib/link-recipe-draft";
import { ModeTabs } from "./mode-tabs";
import { ProcessingTimeline } from "../../_shared/processing-timeline";
import { ClipStyleSettings } from "./clip-style-settings";
import { SourceSetupFlow } from "./source-setup-flow";
import { VideoPreview } from "./video-preview";
import { BrandTemplatePicker, type UploadBrandProfile } from "./brand-template-picker";
import { FrozenUploadSetup } from "./frozen-upload-setup";
import {
  focusUploadSessionStatusForPhase,
  UploadRefusalUpgrade,
  UploadSessionSecondaryActions,
  UploadSessionStatusPanel,
} from "./upload-session-status";
import { useIntake } from "../_lib/intake-context";
import { failureFromApiError } from "../_lib/intake-failure";
import { safelyGetUploadResumeStorage, savedUploadSetup } from "../_lib/upload-resume";
import { createUploadSessionBrowserAdapter } from "../_lib/upload-session-browser";
import type { DrivePick } from "../_lib/google-drive-picker";
import type { SourcePickerConfig } from "../_lib/source-pickers";
import { SourcePickers } from "./source-pickers";
import {
  LinkImportFlow,
  type LinkResumeData,
  type UploadUsageSummary,
} from "./link-import-flow";

type TabId = "file" | "link" | "rss";
type PasteOverride = "auto" | "link" | "rss";

const MAX_UPLOAD_BYTES = MAX_UPLOAD_SIZE_BYTES;
const RSS_EPISODE_PAGE_SIZE = 50;

const FILE_ACCEPT = [...uploadMimeTypes, ...Object.keys(uploadMimeTypeByExtension)].join(",");

/** The providers a pasted link can come from, joined for hints. */
const LINK_PROVIDER_LABELS_JOINED = LINK_PROVIDERS.filter((p) => p.hosts.length > 0)
  .map((p) => p.label)
  .join(" · ");

function linkProviderLabel(provider: LinkProviderId): string {
  return LINK_PROVIDERS.find((p) => p.id === provider)?.label ?? "Link";
}

function looksLikeUrl(value: string): boolean {
  return /^https?:\/\/\S+\.\S+/i.test(value.trim());
}

type RssEpisode = {
  id: string;
  title: string;
  enclosureUrl: string;
  publishedAt?: string | null;
  durationSeconds?: number | null;
  mimeType?: string | null;
};

/** Failure notice: Labeled danger panel with an icon — never muted small text. */
function ErrorNotice({ message }: { message: string }) {
  return (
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
  /** Pre-fills the smart paste field (dashboard links to /upload?url=…). */
  initialUrl?: string | null;
  initialSource?: PasteOverride;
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

export function UploadShell({
  recipes,
  brandTemplates,
  brandProfiles,
  initialUrl,
  initialSource = "auto",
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
  const uploadSnapshot = useSyncExternalStore(
    uploadAdapter.subscribe,
    uploadAdapter.snapshot,
    uploadAdapter.snapshot,
  );
  const confirmUploadUnload = uploadAdapter.shouldConfirmUnload();

  // A recognized ?url= commits straight to a chosen source; anything else pre-fills the paste field.
  const initialLinkProvider = initialUrl
    ? detectLinkProvider(initialUrl.trim())
    : null;
  const initialLinkUrl = initialLinkProvider ? initialUrl!.trim() : "";

  // Source state
  const [activeTab, setActiveTab] = useState<TabId>(
    resumeData || initialLinkUrl ? "link" : "file",
  );
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [linkUrl, setLinkUrl] = useState(initialLinkUrl);
  const [linkProvider, setLinkProvider] = useState<LinkProviderId | null>(
    initialLinkProvider,
  );
  // A Google Drive Picker choice, held only until Commit sends it to the server.
  const [driveFile, setDriveFile] = useState<DrivePick | null>(null);
  const [rssUrl, setRssUrl] = useState("");
  const [rssCommitted, setRssCommitted] = useState(false);
  const [rssEpisodes, setRssEpisodes] = useState<RssEpisode[]>([]);
  const [selectedEpisodeIds, setSelectedEpisodeIds] = useState<string[]>([]);
  const [rssEpisodeQuery, setRssEpisodeQuery] = useState("");
  const [rssEpisodeLimit, setRssEpisodeLimit] = useState(RSS_EPISODE_PAGE_SIZE);
  const [rssPreviewLoading, setRssPreviewLoading] = useState(false);
  const [rssNotice, setRssNotice] = useState<string | null>(null);
  const [rssError, setRssError] = useState<string | null>(null);

  function recoverRssRequest(
    failure: BrowserRequestFailure,
    setMessage: (message: string) => void,
    fallback: string,
  ) {
    const recovery = classifyAuthenticatedRequestFailure(failure, "/upload");
    const message = authenticatedRequestFailureMessage(
      failure,
      "/upload",
      fallback,
    );
    setMessage(message);
    if (recovery.kind === "sign_in") {
      router.push(
        authEntryHref("sign-in", recovery.returnDestination),
      );
    } else if (recovery.kind === "billing") {
      router.push("/settings/billing");
    } else if (recovery.kind === "missing") {
      setRssEpisodes([]);
      setSelectedEpisodeIds([]);
    }
    return message;
  }

  // Smart paste field
  const [pasteValue, setPasteValue] = useState(initialUrl?.trim() ?? "");
  const [pasteOverride, setPasteOverride] =
    useState<PasteOverride>(initialSource);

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
  const recipeLooks: RecipeLooks = {
    templates: [...brandTemplates.mine, ...brandTemplates.builtIns],
    brandProfiles: offeredProfiles,
    defaultTemplateId: brandTemplates.effectiveDefaultId,
    defaultBrandProfileId: brandProfiles.defaultId,
  };
  const [durationSec, setDurationSec] = useState<number | null>(null);
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(0);

  // Submit / progress
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Set when an RSS import was refused for credits or length and a plan would admit it.
  const [refusalUpgrade, setRefusalUpgrade] = useState<UpgradePrompt | null>(null);
  const rssCommitTokenRef = useRef<string | null>(null);
  const uploadStatusRef = useRef<HTMLDivElement | null>(null);

  const uploadBusy = ["preparing", "uploading", "verifying", "queued"].includes(
    uploadSnapshot.phase,
  );
  const uploadSourceLocked = uploadSnapshot.phase !== "idle";
  const busy = submitting || uploadBusy;

  // Drag & drop state
  const [dropzoneDragOver, setDropzoneDragOver] = useState(false);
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
    focusUploadSessionStatusForPhase(
      uploadSnapshot.phase,
      uploadStatusRef.current,
    );
  }, [uploadSnapshot.phase]);

  useEffect(() => {
    if (!confirmUploadUnload) return;
    const confirmInterruptedTransfer = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", confirmInterruptedTransfer);
    return () =>
      window.removeEventListener("beforeunload", confirmInterruptedTransfer);
  }, [confirmUploadUnload]);

  const selectedEpisodes = useMemo(
    () => rssEpisodes.filter((e) => selectedEpisodeIds.includes(e.id)),
    [rssEpisodes, selectedEpisodeIds],
  );
  const filteredRssEpisodes = useMemo(() => {
    const query = rssEpisodeQuery.trim().toLocaleLowerCase();
    if (!query) return rssEpisodes;
    return rssEpisodes.filter((episode) =>
      `${episode.title} ${episode.publishedAt ?? ""}`
        .toLocaleLowerCase()
        .includes(query),
    );
  }, [rssEpisodeQuery, rssEpisodes]);
  const visibleRssEpisodes = useMemo(
    () => filteredRssEpisodes.slice(0, rssEpisodeLimit),
    [filteredRssEpisodes, rssEpisodeLimit],
  );

  const previewSource = useMemo(() => {
    if (activeTab === "file" && file) {
      return { kind: "file" as const, file };
    }
    if (activeTab === "link" && linkUrl.trim() && linkProvider) {
      return {
        kind: "link" as const,
        url: linkUrl.trim(),
        provider: linkProvider,
      };
    }
    if (activeTab === "rss" && selectedEpisodes.length > 0) {
      return {
        kind: "rss" as const,
        thumbnailUrl: null,
        title: selectedEpisodes[0]?.title ?? null,
        durationSeconds: selectedEpisodes[0]?.durationSeconds ?? null,
      };
    }
    return null;
  }, [activeTab, file, linkUrl, linkProvider, selectedEpisodes]);

  // Reset detected duration whenever the source identity changes so a new file
  // / link URL / RSS episode triggers fresh detection.
  const sourceIdentity = useMemo(() => {
    if (!previewSource) return "";
    if (previewSource.kind === "file") {
      return `file:${previewSource.file.name}:${previewSource.file.size}:${previewSource.file.lastModified}`;
    }
    if (previewSource.kind === "link") return `link:${previewSource.url}`;
    return `rss:${selectedEpisodes[0]?.id ?? ""}`;
  }, [previewSource, selectedEpisodes]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: sourceIdentity is an explicit reset trigger for derived duration state.
  useEffect(() => {
    setDurationSec(null);
    setStartSec(0);
    setEndSec(0);
  }, [sourceIdentity]);

  function handleDurationKnown(seconds: number) {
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
    setDurationSec(null);
    setStartSec(0);
    setEndSec(0);
  }, []);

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
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      setPageDragActive(false);
      if (busy || uploadSourceLocked) return;
      const dropped = event.dataTransfer?.files?.[0];
      if (dropped) acceptFile(dropped);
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

  const hasSource =
    (activeTab === "file" && file) ||
    (activeTab === "link" && linkUrl.trim().length > 0) ||
    (activeTab === "rss" && selectedEpisodes.length > 0);

  const sourceChosen =
    Boolean(resumeData) ||
    (activeTab === "file" && Boolean(file)) ||
    (activeTab === "link" && linkUrl.trim().length > 0) ||
    (activeTab === "rss" && rssCommitted);

  // A feed's own length is a guess until the import measures the episode, so only a chosen part of it counts.
  const videoSec = processedSeconds(activeTab === "rss" ? null : durationSec, processingRange());
  // The length field says why. Submitting would spend credits on a run that can't make a clip.
  const tooShort = mode === "clip" && !frozenSetup && clipLengthsTooLong(clip.clipLengthRanges, videoSec);
  const submitDisabled = busy || !hasSource || !title.trim() || tooShort;

  // Smart paste detection — provider detection lives in @narriflow/validators (frozen contract).
  const trimmedPaste = pasteValue.trim();
  const pasteDetectedProvider = useMemo(
    () => detectLinkProvider(trimmedPaste),
    [trimmedPaste],
  );
  const detectedKind: "link" | "rss" | null =
    pasteOverride === "link"
      ? trimmedPaste
        ? "link"
        : null
      : pasteOverride === "rss"
        ? trimmedPaste
          ? "rss"
          : null
        : pasteDetectedProvider
          ? "link"
          : looksLikeUrl(trimmedPaste)
            ? "rss"
            : null;

  function commitPastedLink() {
    if (!detectedKind || busy) return;
    setErrorMessage(null);
    if (detectedKind === "link") {
      setActiveTab("link");
      setLinkUrl(trimmedPaste);
      setLinkProvider(
        pasteDetectedProvider ?? detectLinkProvider(trimmedPaste),
      );
      setDriveFile(null);
      return;
    }
    setActiveTab("rss");
    setRssUrl(trimmedPaste);
    setRssCommitted(true);
    void handleRssPreview(trimmedPaste);
  }

  function chooseDropboxLink(link: string) {
    setErrorMessage(null);
    setActiveTab("link");
    setLinkUrl(link);
    setLinkProvider("dropbox");
    setDriveFile(null);
  }

  function chooseDriveFile(picked: DrivePick) {
    setErrorMessage(null);
    setActiveTab("link");
    setLinkUrl(googleDriveFileViewUrl(picked.fileId));
    setLinkProvider("gdrive");
    setDriveFile(picked);
  }

  function handleChangeSource() {
    if (busy || uploadSourceLocked) return;
    setFile(null);
    setLinkUrl("");
    setLinkProvider(null);
    setDriveFile(null);
    setRssCommitted(false);
    setRssEpisodes([]);
    setSelectedEpisodeIds([]);
    setRssEpisodeQuery("");
    setRssEpisodeLimit(RSS_EPISODE_PAGE_SIZE);
    setRssNotice(null);
    setRssError(null);
    setErrorMessage(null);
    setActiveTab("file");
  }

  /** This source's processing range: null unless part of a known duration is chosen. */
  function processingRange() {
    const hasKnownDuration = typeof durationSec === "number" && durationSec > 0;
    const nextStartSec = Math.max(0, Math.floor(startSec));
    const nextEndSec = hasKnownDuration
      ? Math.min(durationSec, Math.max(nextStartSec + 1, Math.floor(endSec)))
      : null;
    const hasCustomWindow =
      hasKnownDuration &&
      nextEndSec !== null &&
      (nextStartSec > 0 || nextEndSec < durationSec);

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
    if (file.size > MAX_UPLOAD_BYTES) {
      setErrorMessage(
        "That file is over the 10 GiB limit. Trim it before uploading.",
      );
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

  async function handleRssPreview(url: string = rssUrl) {
    if (!url.trim()) {
      setRssError("Paste an RSS feed URL first.");
      return;
    }
    setRssPreviewLoading(true);
    setRssNotice(null);
    setRssError(null);
    try {
      const payload = await intake.actions.previewRss({ rssUrl: url.trim() });
      const episodes: RssEpisode[] = payload.episodes;
      setRssEpisodes(episodes);
      setSelectedEpisodeIds(episodes.slice(0, 1).map((e) => e.id));
      setRssEpisodeQuery("");
      setRssEpisodeLimit(RSS_EPISODE_PAGE_SIZE);
      rssCommitTokenRef.current = null;
      setRssNotice(`Found ${episodes.length} episodes.`);
    } catch (error) {
      const message = isApiError(error)
        ? recoverRssRequest(failureFromApiError(error), setRssError, "Could not load RSS episodes.")
        : error instanceof Error
          ? error.message
          : "Could not preview RSS feed.";
      if (!isApiError(error)) setRssError(message);
      toaster.error({ title: "RSS preview failed", description: message });
    } finally {
      setRssPreviewLoading(false);
    }
  }

  async function handleRssImportAndGenerate() {
    setRefusalUpgrade(null);
    if (!rssUrl.trim() || selectedEpisodes.length === 0) {
      setErrorMessage("Select at least one episode to import.");
      return;
    }
    setSubmitting(true);
    setErrorMessage(null);
    setStatusMessage("Importing episode and queueing generation…");

    try {
      rssCommitTokenRef.current ??= crypto.randomUUID();
      const { contentPack, languageCode } = importGenerationContext(recipeForm.state, processingRange());
      const imported = await intake.actions.importRss({
        rssUrl: rssUrl.trim(),
        titlePrefix: title.trim() || undefined,
        episodeIds: selectedEpisodeIds.slice(0, 1),
        commitToken: rssCommitTokenRef.current,
        brandProfileId,
        contentPack,
        languageCode,
        ...(recipeForm.submittedFinishing && { finishing: recipeForm.submittedFinishing }),
      });
      void intake.accepted();
      const projectId = imported.projects?.[0]?.project.id;
      router.push(projectId ? `/projects/${projectId}` : "/projects");
    } catch (error) {
      if (isApiError(error)) {
        const failure = failureFromApiError(error);
        const message = recoverRssRequest(failure, setErrorMessage, "RSS import failed.");
        // The feed, episode, and settings stay as they are; nothing is retried.
        setRefusalUpgrade(upgradePromptFromFailure(failure));
        toaster.error({ title: "RSS import failed", description: message });
      } else {
        const message = error instanceof Error ? error.message : "RSS import failed.";
        setErrorMessage(message);
        toaster.error({ title: "RSS import failed", description: message });
      }
    } finally {
      setSubmitting(false);
      setStatusMessage(null);
    }
  }

  function toggleEpisode(episodeId: string, checked: boolean) {
    setSelectedEpisodeIds((current) => {
      if (checked) return [episodeId]; // single-select for v1; clip generation per-episode
      return current.filter((id) => id !== episodeId);
    });
  }

  // Link path has its own Commit → Configure CTAs inside LinkImportFlow —
  // this shared submit zone now only serves the unchanged file/RSS flows.
  function handleSubmit() {
    if (activeTab === "file") return handleFileUploadAndGenerate();
    if (activeTab === "rss") return handleRssImportAndGenerate();
  }

  const submitLabel =
    mode === "caption_only"
      ? "Upload & create captions"
      : "Upload & get AI clips";

  const sourceKindLabel =
    activeTab === "file"
      ? "Local file"
      : activeTab === "link"
        ? linkProvider
          ? linkProviderLabel(linkProvider)
          : "Video link"
        : "RSS feed";

  return (
    <Box position="relative">
      {/* Full-page drop overlay — dropping anywhere on /upload works. */}
      {pageDragActive && (
        <Flex
          position="fixed"
          inset="0"
          zIndex="overlay"
          align="center"
          justify="center"
          bg="bg/85"
          backdropFilter="blur(2px)"
          pointerEvents="none"
        >
          <Flex
            direction="column"
            align="center"
            gap="3"
            px="12"
            py="10"
            borderWidth="1px"
            borderStyle="solid"
            borderColor="accent.solid"
            borderRadius="l3"
            bg="bg.panel"
          >
            <Box color="accent.fg">
              <Upload size={24} strokeWidth={1.75} />
            </Box>
            <Text textStyle="title" fontSize="18px" color="fg">
              Drop to upload
            </Text>
            <Text fontSize="13px" color="fg.muted">
              Anywhere on this page
            </Text>
          </Flex>
        </Flex>
      )}

      {!sourceChosen ? (
        <Stack gap="6" maxW="640px" mx="auto" animation="fade-up">
          <Stack
            gap="4"
            bg="bg.panel"
            borderRadius="l3"
            borderWidth="1px"
            borderColor="border.card"
            p={{ base: "4", md: "6" }}
          >
            <Stack gap="2">
              <chakra.label
                htmlFor="import-source-url"
                textStyle="eyebrow"
                color="fg.muted"
              >
                Import from a link
              </chakra.label>
              <Flex gap="2" align="center">
                <Box position="relative" flex="1" minW="0">
                  <Box
                    position="absolute"
                    insetStart="3"
                    top="50%"
                    transform="translateY(-50%)"
                    color="fg.muted"
                    pointerEvents="none"
                  >
                    <Link2 size={16} />
                  </Box>
                  <Input
                    id="import-source-url"
                    value={pasteValue}
                    onChange={(event) => setPasteValue(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        commitPastedLink();
                      }
                    }}
                    placeholder={
                      pasteOverride === "rss"
                        ? "Paste a podcast RSS feed"
                        : "Paste a video link or RSS feed"
                    }
                    type="url"
                    aria-label="Video link or RSS URL"
                    size="md"
                    ps="9"
                  />
                </Box>
                <Button
                  onClick={commitPastedLink}
                  disabled={!detectedKind || busy || pasteDetectedProvider === "youtube" && !youtubeImportAvailable}
                  type="button"
                  size="md"
                >
                  Continue <ArrowRight size={16} />
                </Button>
              </Flex>
              {pasteDetectedProvider === "youtube" && !youtubeImportAvailable && <ErrorNotice message={youtubeImportUnavailableMessage} />}
              {trimmedPaste && (
                <Text
                  fontSize="12px"
                  color={detectedKind ? "fg.muted" : "danger.fg"}
                  role="status"
                >
                  {detectedKind === "rss"
                    ? "Podcast RSS feed detected"
                    : detectedKind === "link"
                      ? `${pasteDetectedProvider ? linkProviderLabel(pasteDetectedProvider) : "Video"} link detected`
                      : "Enter a full URL starting with https://"}
                </Text>
              )}
            </Stack>
            <Flex align="center" gap="3" color="fg.subtle">
              <Box flex="1" h="1px" bg="border.subtle" />
              <Text fontSize="12px">or upload a file</Text>
              <Box flex="1" h="1px" bg="border.subtle" />
            </Flex>
            <Box
              position="relative"
              borderRadius="l3"
              borderWidth="2px"
              borderColor={dropzoneDragOver ? "accent.solid" : "transparent"}
              bg={dropzoneDragOver ? "accent.subtle" : "bg.soft"}
              transition="background 150ms ease, border-color 150ms ease"
              _hover={{ bg: dropzoneDragOver ? "accent.subtle" : "bg.softHover" }}
              css={{
                "&:has(input:focus-visible)": {
                  outline: "2px solid var(--chakra-colors-accent-solid)",
                  outlineOffset: "3px",
                },
              }}
              onDragEnter={(event) => {
                event.preventDefault();
                setDropzoneDragOver(true);
              }}
              onDragOver={(event) => {
                event.preventDefault();
                setDropzoneDragOver(true);
              }}
              onDragLeave={(event) => {
                if (
                  event.relatedTarget instanceof Node &&
                  event.currentTarget.contains(event.relatedTarget)
                )
                  return;
                setDropzoneDragOver(false);
              }}
              onDrop={(event) => {
                event.preventDefault();
                setDropzoneDragOver(false);
                if (busy) return;
                const dropped = event.dataTransfer?.files?.[0];
                if (dropped) acceptFile(dropped);
              }}
            >
              <Stack
                align="center"
                justify="center"
                minH={{ base: "200px", md: "240px" }}
                gap="4"
                pointerEvents="none"
                p="5"
              >
                <Box color="fg.subtle">
                  <Upload size={20} strokeWidth={1.75} />
                </Box>
                <Stack gap="1.5" align="center">
                  <Text fontSize="14px" fontWeight="500">
                    Drop your video here, or{" "}
                    <chakra.span color="accent.fg">browse files</chakra.span>
                  </Text>
                  <Text fontSize="13px" color="fg.muted">
                    Video or audio · Up to 10 GiB
                  </Text>
                </Stack>
              </Stack>
              <input
                type="file"
                accept={FILE_ACCEPT}
                aria-label="Choose a video or audio file"
                disabled={busy}
                onChange={(event) => {
                  const next = event.target.files?.[0];
                  if (next) acceptFile(next);
                }}
                style={{
                  position: "absolute",
                  inset: 0,
                  width: "100%",
                  height: "100%",
                  opacity: 0,
                  cursor: "pointer",
                }}
              />
            </Box>
            <SourcePickers
              config={sourcePickers}
              disabled={busy || uploadSourceLocked}
              onDriveFile={chooseDriveFile}
              onDropboxLink={chooseDropboxLink}
              onError={setErrorMessage}
            />
            <Flex align="center" justify="space-between" gap="3" wrap="wrap">
              <Flex align="center" gap="2" color="fg.muted">
                <AudioLines size={16} />
                <Text fontSize="13px">Have a podcast?</Text>
              </Flex>
              <Button
                variant="ghost"
                size="sm"
                color="accent.fg"
                onClick={() => {
                  setPasteOverride("rss");
                  document.getElementById("import-source-url")?.focus();
                }}
              >
                Import an RSS feed <ArrowRight size={13} />
              </Button>
            </Flex>
            <chakra.details fontSize="13px" color="fg.muted">
              <chakra.summary
                cursor="pointer"
                display="flex"
                alignItems="center"
                gap="1"
              >
                Link options <ChevronDown size={13} />
              </chakra.summary>
              <Stack gap="3" pt="3">
                <SegmentedControl
                  size="sm"
                  items={[
                    { label: "Auto-detect", value: "auto" },
                    { label: "Video link", value: "link" },
                    { label: "RSS feed", value: "rss" },
                  ]}
                  value={pasteOverride}
                  onValueChange={(next) =>
                    setPasteOverride(next as PasteOverride)
                  }
                />
                <Text fontSize="12px" color="fg.subtle">
                  Supported: {LINK_PROVIDER_LABELS_JOINED}
                </Text>
              </Stack>
            </chakra.details>
            {errorMessage && <ErrorNotice message={errorMessage} />}
          </Stack>
        </Stack>
      ) : activeTab === "link" && linkProvider === "youtube" && !youtubeImportAvailable && !resumeData ? (
        <Stack gap="3"><ErrorNotice message={youtubeImportUnavailableMessage} /><Button onClick={handleChangeSource}>Upload instead</Button></Stack>
      ) : activeTab === "link" ? (
        /* Link path: its own Commit → Configure state machine — see
           link-import-flow.tsx. File/RSS keep the unchanged single-step
           grid below. */
        <LinkImportFlow
          linkUrl={resumeData?.sourceMediaUrl ?? linkUrl}
          linkProvider={
            (resumeData?.sourceProvider as LinkProviderId | null) ??
            linkProvider ??
            "youtube"
          }
          recipeForm={recipeForm}
          recipeContext={recipeContext}
          recipeLooks={recipeLooks}
          brandTemplates={brandTemplates}
          brandProfiles={{ ...brandProfiles, items: offeredProfiles }}
          usageSummary={usageSummary}
          resumeData={resumeData}
          driveFile={driveFile}
          onCommitted={() => setDriveFile(null)}
        />
      ) : (
        <SourceSetupFlow
          title={title}
          onTitleChange={setTitle}
          sourceLabel={sourceKindLabel}
          mode={mode}
          canContinue={Boolean(hasSource) && Boolean(title.trim())}
          blockedReason={
            !hasSource
              ? activeTab === "rss"
                ? "Choose an episode to continue."
                : null
              : !title.trim()
                ? "Name the project to continue."
                : null
          }
          locked={busy || (uploadSourceLocked && !uploadsFresh)}
          sourceLocked={busy || uploadSourceLocked}
          onChangeSource={handleChangeSource}
          sourcePreview={
            <VideoPreview
              source={previewSource}
              onDurationKnown={handleDurationKnown}
              durationSec={durationSec}
            />
          }
          sourcePicker={
            activeTab === "rss" && (
              <Stack gap="2">
                {rssPreviewLoading && (
                  <Flex align="center" gap="2">
                    <Spinner size="xs" />
                    <Text fontSize="13px" color="fg.muted">
                      Checking the feed and loading episodes…
                    </Text>
                  </Flex>
                )}
                {rssError && <ErrorNotice message={rssError} />}
                {!rssPreviewLoading && rssNotice && (
                  <Text
                    fontSize="12px"
                    color="fg.subtle"
                    fontVariantNumeric="tabular-nums"
                  >
                    {rssNotice}
                  </Text>
                )}
                {rssEpisodes.length > 0 && (
                  <Stack gap="2.5">
                    <Input
                      aria-label="Search RSS episodes"
                      placeholder="Search episodes"
                      value={rssEpisodeQuery}
                      onChange={(event) => {
                        setRssEpisodeQuery(event.target.value);
                        setRssEpisodeLimit(RSS_EPISODE_PAGE_SIZE);
                      }}
                      size="sm"
                    />
                    <Flex align="center" justify="space-between" gap="2">
                      <Text
                        fontSize="12px"
                        color="fg.subtle"
                        fontVariantNumeric="tabular-nums"
                      >
                        Showing {visibleRssEpisodes.length} of{" "}
                        {filteredRssEpisodes.length}
                      </Text>
                      {rssEpisodeQuery &&
                        filteredRssEpisodes.length !== rssEpisodes.length && (
                          <chakra.button
                            type="button"
                            onClick={() => {
                              setRssEpisodeQuery("");
                              setRssEpisodeLimit(RSS_EPISODE_PAGE_SIZE);
                            }}
                            fontSize="12px"
                            color="fg.muted"
                            textDecoration="underline"
                            textUnderlineOffset="2px"
                          >
                            Clear search
                          </chakra.button>
                        )}
                    </Flex>
                    <RadioGroup
                      value={selectedEpisodeIds[0] ?? ""}
                      onValueChange={(next) => toggleEpisode(next, true)}
                    >
                      <Stack gap="0.5" maxH="60" overflowY="auto">
                        {visibleRssEpisodes.map((episode) => (
                          <Box
                            key={episode.id}
                            borderRadius="l2"
                            bg={
                              selectedEpisodeIds[0] === episode.id
                                ? "accent.subtle"
                                : undefined
                            }
                            transition="background 120ms ease"
                            _hover={{
                              bg:
                                selectedEpisodeIds[0] === episode.id
                                  ? "accent.subtle"
                                  : "bg.soft",
                            }}
                          >
                            <Radio value={episode.id} w="full" py="2.5" px="2.5">
                              <Box overflow="hidden" minW="0">
                                <Text
                                  fontSize="13px"
                                  fontWeight="500"
                                  color="fg"
                                  truncate
                                >
                                  {episode.title}
                                </Text>
                                <Text
                                  fontSize="12px"
                                  color="fg.subtle"
                                  mt="0.5"
                                  fontVariantNumeric="tabular-nums"
                                >
                                  {episode.publishedAt
                                    ? formatDate(episode.publishedAt) ||
                                      episode.publishedAt
                                    : "Unknown publish date"}
                                </Text>
                              </Box>
                            </Radio>
                          </Box>
                        ))}
                        {visibleRssEpisodes.length === 0 && (
                          <Text py="4" px="2.5" fontSize="13px" color="fg.muted">
                            No episodes match this search.
                          </Text>
                        )}
                      </Stack>
                    </RadioGroup>
                    {visibleRssEpisodes.length < filteredRssEpisodes.length && (
                      <Button
                        type="button"
                        variant="subtle"
                        size="sm"
                        onClick={() =>
                          setRssEpisodeLimit((current) =>
                            Math.min(
                              current + RSS_EPISODE_PAGE_SIZE,
                              filteredRssEpisodes.length,
                            ),
                          )
                        }
                      >
                        Show{" "}
                        {Math.min(
                          RSS_EPISODE_PAGE_SIZE,
                          filteredRssEpisodes.length -
                            visibleRssEpisodes.length,
                        )}{" "}
                        more
                      </Button>
                    )}
                  </Stack>
                )}
              </Stack>
            )
          }
          metadata={
            frozenSetup ? (
              <FrozenUploadSetup setup={frozenSetup} profiles={brandProfiles.items} />
            ) : (
            <Stack gap="4">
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
                    profileOnly={activeTab === "rss"}
                  />
                }
              />
              <Grid templateColumns={{ base: "1fr", sm: "1fr 1fr" }} gap="4">
                <Box>
                  <Text textStyle="eyebrow" color="fg.muted" mb="2">
                    Spoken language
                  </Text>
                  <LanguageSelect
                    value={languageCode}
                    onChange={recipeForm.setLanguage}
                  />
                </Box>
                <Box>
                  <Text textStyle="eyebrow" color="fg.muted" mb="2">
                    Mode
                  </Text>
                  <ModeTabs value={mode} onChange={(next) => recipeForm.setClip({ mode: next })} />
                </Box>
              </Grid>
              {durationSec ? (
                <chakra.details>
                  <chakra.summary
                    display="flex"
                    justifyContent="space-between"
                    alignItems="center"
                    cursor="pointer"
                    fontSize="13px"
                    color="fg.muted"
                  >
                    <Flex align="center" gap="2">
                      <Clock size={13} />
                      {formatTimecode(durationSec)} · Select a processing range
                    </Flex>
                    <ChevronDown size={14} />
                  </chakra.summary>
                  <Box pt="4">
                    <ProcessingTimeline
                      durationSec={durationSec}
                      startSec={startSec}
                      endSec={endSec}
                      disabled={!hasSource}
                      hasSource={Boolean(hasSource)}
                      onChange={(start, end) => {
                        setStartSec(start);
                        setEndSec(end);
                      }}
                    />
                  </Box>
                </chakra.details>
              ) : (
                <Text fontSize="12px" color="fg.subtle">
                  Duration and processing usage will be confirmed after upload.
                </Text>
              )}
            </Stack>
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
              removeSilences={clip.removeSilences}
              setRemoveSilences={(removeSilences) => recipeForm.setClip({ removeSilences })}
              removeFillerWords={clip.removeFillerWords}
              setRemoveFillerWords={(removeFillerWords) => recipeForm.setClip({ removeFillerWords })}
              addEmojis={clip.addEmojis}
              setAddEmojis={(addEmojis) => recipeForm.setClip({ addEmojis })}
              specificMoments={clip.specificMoments}
              setSpecificMoments={(specificMoments) => recipeForm.setClip({ specificMoments })}
              platformTargets={clip.platformTargets}
              setPlatformTargets={(platformTargets) => recipeForm.setClip({ platformTargets })}
              toneConstraints={clip.toneConstraints}
              setToneConstraints={(toneConstraints) => recipeForm.setClip({ toneConstraints })}
            />
            )
          }
          actions={
            <Stack gap="3" pt="1">
              {activeTab === "file" && (
                <UploadSessionStatusPanel
                  snapshot={uploadSnapshot}
                  statusRef={uploadStatusRef}
                />
              )}
              {activeTab === "rss" && submitting && statusMessage && (
                <Flex align="center" gap="2">
                  <Spinner size="xs" />
                  <Text fontSize="13px" color="fg.muted">
                    {statusMessage}
                  </Text>
                </Flex>
              )}
              {errorMessage && <ErrorNotice message={errorMessage} />}
              {errorMessage && refusalUpgrade && <UploadRefusalUpgrade prompt={refusalUpgrade} />}
              {uploadSnapshot.phase === "idle" && !submitting && !frozenSetup ? (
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
                <Button
                  disabled={submitDisabled}
                  onClick={() => void handleSubmit()}
                  type="button"
                  size="md"
                  flex="1"
                  h="46px"
                >
                  {activeTab === "file"
                    ? uploadSnapshot.phase === "paused" || (uploadSnapshot.phase === "idle" && frozenSetup)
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
                                : submitLabel
                    : submitting
                      ? "Working…"
                      : submitLabel}
                </Button>
                {activeTab === "file" && (
                  <UploadSessionSecondaryActions
                    snapshot={uploadSnapshot}
                    onPause={() => void uploadAdapter.pause()}
                    onDiscard={() => void uploadAdapter.discard()}
                  />
                )}
              </HStack>

            </Stack>
          }
        />
      )}
    </Box>
  );
}
