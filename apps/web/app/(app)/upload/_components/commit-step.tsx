"use client";

import { useEffect, useRef, useState } from "react";
import { linkMetadataQueryOptions } from "@narriflow/api-client/ingest";
import { isApiError } from "@narriflow/api-client/core";
import { useQuery } from "@tanstack/react-query";
import { Box, Flex, Text } from "@chakra-ui/react";
import { AlertTriangle, ArrowRight, Link2 } from "lucide-react";
import { socialLogoSrc } from "@/lib/social-logos";
import { Button } from "@narriflow/ui/components/button";
import { MediaWell } from "@narriflow/ui/components/media-well";
import { Spinner } from "@narriflow/ui/components/spinner";
import {
  type BrandTemplateSummary,
  LINK_PROVIDERS,
  type LinkProviderId,
  type VersionedGenerationDraft,
} from "@narriflow/validators";
import { formatDuration } from "@/lib/format";
import {
  extractYoutubeId,
  youtubeFrameUrls,
  youtubeThumbnailUrl,
} from "../../projects/_lib/youtube";
import { BrandTemplatePicker, type UploadBrandProfile } from "./brand-template-picker";
import { LanguageSelect } from "./language-select";
import { RecipeSetup, type RecipeLooks } from "./recipe-picker";
import { formDraftFinishing, importGenerationContext, type UploadRecipeContext, type UploadRecipeForm } from "../_lib/upload-recipe-form";
import { VideoPreview } from "./video-preview";
import { LENGTH_UNAVAILABLE_LABEL } from "../../_shared/processing-timeline";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import type { UpgradePrompt } from "../../_components/upgrade";
import { UploadRefusalUpgrade } from "./upload-session-status";
import type { DrivePick } from "../_lib/google-drive-picker";
import { useIntake } from "../_lib/intake-context";
import { failureFromApiError, intakeFailureMessage } from "../_lib/intake-failure";
import { upgradePromptFromFailure } from "@/lib/authenticated-request-browser";
import { LengthButton, planFit, SourceCard, SourceCardFooter, type SourceSummary } from "./source-card";

const PROVIDER_LOGOS: Record<LinkProviderId, string> = {
  youtube: socialLogoSrc("youtube", "light"),
  gdrive: "/images/sources/google-drive.svg",
  dropbox: "/images/sources/dropbox.svg",
};

/**
 * The link as a person reads it: host and path without the scheme or `www.`, and of the query only YouTube's video
 * id (playlist, index and tracking parameters are noise here).
 */
export function readableLink(url: string): string {
  try {
    const link = new URL(url);
    const host = link.hostname.replace(/^www\./, "");
    const path = link.pathname === "/" ? "" : decodeURIComponent(link.pathname);
    const video = link.searchParams.get("v");
    return `${host}${path}${video ? `?v=${video}` : ""}`;
  } catch {
    return url.replace(/^https?:\/\/(www\.)?/, "");
  }
}

function linkSource(provider: LinkProviderId, url: string, driveFile: DrivePick | null): SourceSummary {
  if (driveFile) return { name: driveFile.name, detail: "Google Drive", logo: PROVIDER_LOGOS.gdrive };
  const label = LINK_PROVIDERS.find((p) => p.id === provider)?.label;
  return { name: label ?? "Video link", detail: readableLink(url), logo: label ? PROVIDER_LOGOS[provider] : null, Icon: Link2 };
}

/** Failure notice: Labeled danger panel with an icon. */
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

interface UsageSummary {
  tier: string;
  usedCredits: number;
  reservedCredits: number;
  remainingCredits: number;
  limitCredits: number;
  maxUploadSeconds: number;
  /** When this month's credits renew. */
  renewsAt: Date | string;
}

export interface CommitStepResult {
  projectId: string;
  title: string;
  /** The draft the server holds for the Project: what this Commit wrote, or,
   * on a replayed one, what the first Commit wrote (and any save since). */
  draft: VersionedGenerationDraft;
  /** The brand the accepted Project froze; on a replayed Commit, the first Commit's. */
  brandProfileId: string | null;
  brandTemplateId: string | null;
  /** The video's length, when the preview read it. */
  sourceDurationSec: number | null;
}

interface CommitStepProps {
  linkUrl: string;
  linkProvider: LinkProviderId;
  /** The upload form: Commit edits its language, mode and brand; Configure starts from its clip settings. */
  recipeForm: UploadRecipeForm;
  recipeContext: UploadRecipeContext;
  recipeLooks: RecipeLooks;
  brandTemplates: {
    builtIns: BrandTemplateSummary[];
    mine: BrandTemplateSummary[];
    effectiveDefaultId: string | null;
  };
  brandProfiles: { items: UploadBrandProfile[]; defaultId: string | null };
  usageSummary: UsageSummary;
  /** A Google Drive Picker file; imported through its token instead of `linkUrl`. */
  driveFile: DrivePick | null;
  commitToken: string;
  onCommitted: (result: CommitStepResult) => void;
  /** Back to the composer for another link or a file. */
  onChangeSource?: () => void;
}

/** A picked Drive file's name, without its extension, as the project title. */
function driveTitle(driveFile: DrivePick | null) {
  return driveFile?.name.replace(/\.[^/.]+$/, "").trim() ?? "";
}

export function CommitStep({
  linkUrl,
  linkProvider,
  recipeForm,
  recipeContext,
  recipeLooks,
  brandTemplates,
  brandProfiles,
  usageSummary,
  driveFile,
  commitToken,
  onCommitted,
  onChangeSource,
}: CommitStepProps) {
  const intake = useIntake();
  const [title, setTitle] = useState(() => driveTitle(driveFile));
  const titleTouchedRef = useRef(false);

  // A different picked file replaces a title the person hasn't edited.
  useEffect(() => {
    if (driveFile && !titleTouchedRef.current) setTitle(driveTitle(driveFile));
  }, [driveFile]);
  const { settings, brandTemplateId } = recipeForm.state;
  const { languageCode, brandProfileId } = settings;
  const { mode } = settings.clip;

  const [durationSec, setDurationSec] = useState<number | null>(null);
  // The length probe gave up; the import itself still reads the length.
  const [durationUnavailable, setDurationUnavailable] = useState(false);
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(0);

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Set when the server refused this source for credits or length and a plan would admit it.
  const [refusalUpgrade, setRefusalUpgrade] = useState<UpgradePrompt | null>(null);

  const youtubeId =
    linkProvider === "youtube" ? extractYoutubeId(linkUrl) : null;

  // YouTube title prefill (server-side oEmbed, silent fallback): a title the person has not edited yet.
  const { data: metadata } = useQuery({
    ...linkMetadataQueryOptions({ transport: intake.transport, scope: intake.scope, url: linkUrl }),
    enabled: linkProvider === "youtube",
  });
  useEffect(() => {
    if (metadata?.title && !titleTouchedRef.current) setTitle(metadata.title);
  }, [metadata?.title]);

  function handleDurationKnown(seconds: number) {
    setDurationSec((prev) => {
      if (prev === seconds) return prev;
      setStartSec(0);
      setEndSec(seconds);
      return seconds;
    });
  }

  const hasKnownDuration = typeof durationSec === "number" && durationSec > 0;
  const hasCustomWindow =
    hasKnownDuration && (startSec > 0 || endSec < (durationSec as number));

  const fit = planFit(usageSummary, durationSec, "Credits confirmed after import");

  async function handleCommit() {
    setSubmitting(true);
    setErrorMessage(null);
    setRefusalUpgrade(null);
    const processingStartSec = hasCustomWindow ? Math.floor(startSec) : null;
    const processingEndSec = hasCustomWindow ? Math.floor(endSec) : null;
    // The form's full settings and Finishing switch are the first draft,
    // written with the Project.
    const finishing = formDraftFinishing(recipeForm.state);
    const settings = {
      title: title.trim() || undefined,
      brandTemplateId,
      brandProfileId,
      commitToken,
      draft: { ...importGenerationContext(recipeForm.state, { processingStartSec, processingEndSec }), finishing },
    };
    let accepted: Awaited<ReturnType<typeof intake.actions.commitLink>>;
    try {
      accepted = driveFile
        ? await intake.actions.commitDrive({
            ...settings,
            fileId: driveFile.fileId,
            accessToken: driveFile.accessToken,
          })
        : await intake.actions.commitLink({ ...settings, url: linkUrl });
    } catch (error) {
      setErrorMessage(intakeFailureMessage(error, "Could not start this import. Please try again."));
      // The link, Drive pick, and settings stay as they are; the owner can open the plan dialog.
      setRefusalUpgrade(isApiError(error) ? upgradePromptFromFailure(failureFromApiError(error)) : null);
      setSubmitting(false);
      return;
    }
    // Browser Commit always answers with its draft.
    if (!accepted.draft) {
      setErrorMessage("Could not open this import's settings. Please try again.");
      setSubmitting(false);
      return;
    }
    void intake.accepted();
    onCommitted({
      projectId: accepted.project.id,
      title: accepted.project.title,
      draft: accepted.draft,
      brandProfileId: accepted.project.brandProfileId,
      brandTemplateId: accepted.project.brandTemplateId,
      // Drive states a file's length; a pasted link's is the one the preview read.
      sourceDurationSec: accepted.project.sourceEdgeSec ?? durationSec,
    });
  }

  return (
    <SourceCard
      source={linkSource(linkProvider, linkUrl, driveFile)}
      onChangeSource={onChangeSource}
      changeDisabled={submitting}
      mode={mode}
      onModeChange={(next) => recipeForm.setClip({ mode: next })}
      modeDisabled={submitting}
      media={
        <>
          {/* The YouTube player reads the length off-screen; the well below draws the thumbnail. */}
          {youtubeId && (
            <Box position="absolute" w="1px" h="1px" overflow="hidden" opacity="0" pointerEvents="none" aria-hidden>
              <VideoPreview
                source={{ kind: "link", url: linkUrl, provider: "youtube" }}
                onDurationKnown={handleDurationKnown}
                onDurationUnavailable={() => setDurationUnavailable(true)}
                durationSec={durationSec}
              />
            </Box>
          )}
          <MediaWell ratio={16 / 9} timecode={hasKnownDuration ? formatDuration(durationSec as number) : undefined}>
            {youtubeId ? (
              <img
                src={youtubeThumbnailUrl(youtubeId, "hq")}
                alt=""
                style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
              />
            ) : (
              <Flex align="center" justify="center" position="absolute" inset="0" color="studio.fgMuted">
                <Link2 size={20} strokeWidth={1.75} />
              </Flex>
            )}
          </MediaWell>
        </>
      }
      title={title}
      onTitleChange={(next) => {
        titleTouchedRef.current = true;
        setTitle(next);
      }}
      length={
        youtubeId ? (
          <LengthButton
            durationSec={durationSec}
            startSec={startSec}
            endSec={endSec}
            frames={youtubeFrameUrls(youtubeId)}
            unknown={durationUnavailable ? LENGTH_UNAVAILABLE_LABEL : undefined}
            onChange={(start, end) => {
              setStartSec(start);
              setEndSec(end);
            }}
          />
        ) : (
          <Text fontSize="12px" color="fg.muted" lineHeight="1.5">
            Length is detected during import.
          </Text>
        )
      }
      footer={
        <SourceCardFooter
          notices={
            <>
              {fit.limitMessage && <PlanLimitNotice message={fit.limitMessage} upgrade={fit.upgrade} />}
              {errorMessage && <ErrorNotice message={errorMessage} />}
              {errorMessage && refusalUpgrade && <UploadRefusalUpgrade prompt={refusalUpgrade} />}
            </>
          }
          button={
            <Button onClick={handleCommit} disabled={submitting || fit.blocked} type="button" size="md" h="46px">
              {submitting ? (
                <>
                  <Spinner size="xs" borderTopColor="brand.contrast" />
                  <Text ms="1.5">Working…</Text>
                </>
              ) : (
                <>
                  Import & continue <ArrowRight size={16} />
                </>
              )}
            </Button>
          }
          line={fit.creditLine}
        />
      }
    >
      <RecipeSetup
        form={recipeForm}
        context={recipeContext}
        looks={recipeLooks}
        brand={
          <BrandTemplatePicker
            builtIns={brandTemplates.builtIns}
            mine={brandTemplates.mine}
            profiles={brandProfiles.items}
            profileValue={brandProfileId}
            value={brandTemplateId}
            onProfileChange={recipeForm.setBrand}
            onChange={recipeForm.setBrandTemplateId}
            noBrandTemplateId={brandTemplates.effectiveDefaultId}
          />
        }
      />
      <LanguageSelect value={languageCode} onChange={recipeForm.setLanguage} inlineLabel />
    </SourceCard>
  );
}
