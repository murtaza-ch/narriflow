"use client";

import { useEffect, useRef, useState } from "react";
import { linkMetadataQueryOptions } from "@narriflow/api-client/ingest";
import { isApiError } from "@narriflow/api-client/core";
import { useQuery } from "@tanstack/react-query";
import {
  Box,
  chakra,
  Flex,
  Portal,
  Popover,
  Stack,
  Text,
} from "@chakra-ui/react";
import {
  AlertTriangle,
  Clock,
  Link2,
  ArrowRight,
  ChevronDown,
  Sparkles,
} from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import { Input } from "@narriflow/ui/components/input";
import { MediaWell } from "@narriflow/ui/components/media-well";
import { Spinner } from "@narriflow/ui/components/spinner";
import {
  creditsForSourceSeconds,
  resolvePricingTier,
  type BrandTemplateSummary,
  type LinkProviderId,
  type VersionedGenerationDraft,
} from "@narriflow/validators";
import { formatDuration, formatTimecode } from "@/lib/format";
import {
  extractYoutubeId,
  youtubeFrameUrls,
  youtubeThumbnailUrl,
} from "../../projects/_lib/youtube";
import { ProcessingTimeline } from "../../_shared/processing-timeline";
import { BrandTemplatePicker, type UploadBrandProfile } from "./brand-template-picker";
import { LanguageSelect } from "./language-select";
import { RecipeSetup, type RecipeLooks } from "./recipe-picker";
import { formDraftFinishing, importGenerationContext, type UploadRecipeContext, type UploadRecipeForm } from "../_lib/upload-recipe-form";
import { Switch } from "@narriflow/ui/components/switch";
import { VideoPreview } from "./video-preview";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import type { UpgradePrompt } from "../../_components/upgrade";
import { UploadRefusalUpgrade } from "./upload-session-status";
import type { DrivePick } from "../_lib/google-drive-picker";
import { useIntake } from "../_lib/intake-context";
import { failureFromApiError, intakeFailureMessage } from "../_lib/intake-failure";
import {
  creditsUpgradePrompt,
  upgradePromptFromFailure,
  uploadLengthUpgradePrompt,
} from "@/lib/authenticated-request-browser";

/** Credits renew at midnight UTC, so the date is read in UTC. */
const RENEWAL_DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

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

  // The whole source is charged, whatever window is selected.
  const estimatedCredits = hasKnownDuration
    ? creditsForSourceSeconds(durationSec)
    : null;
  const creditsLeft = usageSummary.remainingCredits;
  // An explicit locale so the server render and the browser agree.
  const credits = (value: number) => value.toLocaleString("en-US");
  const overUploadCap =
    hasKnownDuration && (durationSec as number) > usageSummary.maxUploadSeconds;
  // Guidance only; Processing Usage decides at admission and settlement.
  const wouldExceedMonthly =
    hasKnownDuration && estimatedCredits !== null && estimatedCredits > creditsLeft;
  // The plan that would admit this video; null when none does (explanation only).
  const tier = resolvePricingTier(usageSummary.tier);
  const planLimitUpgrade = overUploadCap
    ? // A plan that admits the length must also have room for its credits.
      uploadLengthUpgradePrompt(tier, durationSec as number, {
        spentCredits: usageSummary.usedCredits + usageSummary.reservedCredits,
        requestedCredits: estimatedCredits as number,
      })
    : wouldExceedMonthly
      ? creditsUpgradePrompt(
          tier,
          usageSummary.usedCredits + usageSummary.reservedCredits,
          estimatedCredits as number,
        )
      : null;
  const planLimitMessage = overUploadCap
    ? // The per-upload cap is enforced against the full source duration
      // (sourceDurationSeconds), not the trimmed processing window — trimming
      // here cannot bring this under the cap, so the copy must not suggest it.
      `This video is about ${Math.round((durationSec as number) / 60)} min, over the ${Math.round(
        usageSummary.maxUploadSeconds / 60,
      )}-min per-upload limit on your plan.${planLimitUpgrade ? "" : " Choose a shorter video."}`
    : wouldExceedMonthly
      ? `This video needs ${estimatedCredits} credits, but your workspace has ${creditsLeft} of ${usageSummary.limitCredits} left this month.${
          // No plan holds more: the next step is the renewal date.
          planLimitUpgrade ? "" : ` Credits renew ${RENEWAL_DATE.format(new Date(usageSummary.renewsAt))}.`
        }`
      : null;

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
    <Stack gap="5" maxW="480px" mx="auto" animation="fade-up">
      <Stack
        gap="5"
        bg="bg.panel"
        borderRadius="l3"
        borderWidth="1px"
        borderColor="border.card"
        p={{ base: "4", md: "6" }}
      >
        {/* Hidden YouTube IFrame duration probe — existing probe from
          video-preview.tsx, mounted off-screen so it never affects layout;
          the visible metadata row below draws its own thumbnail/title. */}
        {youtubeId && (
          <Box
            position="absolute"
            w="1px"
            h="1px"
            overflow="hidden"
            opacity="0"
            pointerEvents="none"
            aria-hidden
          >
            <VideoPreview
              source={{ kind: "link", url: linkUrl, provider: "youtube" }}
              onDurationKnown={handleDurationKnown}
              durationSec={durationSec}
            />
          </Box>
        )}

        {/* Metadata row */}
        <Box>
          <Flex gap="4" align="center">
            <MediaWell
              ratio={16 / 9}
              w={{ base: "96px", sm: "136px" }}
              flexShrink={0}
              timecode={hasKnownDuration ? formatDuration(durationSec as number) : undefined}
            >
              {youtubeId ? (
                <img
                  src={youtubeThumbnailUrl(youtubeId, "hq")}
                  alt=""
                  style={{
                    position: "absolute",
                    inset: 0,
                    width: "100%",
                    height: "100%",
                    objectFit: "cover",
                  }}
                />
              ) : (
                <Flex
                  align="center"
                  justify="center"
                  position="absolute"
                  inset="0"
                  color="studio.fgMuted"
                >
                  <Link2 size={20} strokeWidth={1.75} />
                </Flex>
              )}
            </MediaWell>
            <Stack flex="1" minW="0" gap="1.5" align="flex-start">
              {/* Reads as the title; editable in place. */}
              <Input
                value={title}
                onChange={(event) => {
                  titleTouchedRef.current = true;
                  setTitle(event.target.value);
                }}
                placeholder="Give your project a name"
                aria-label="Project title"
                size="sm"
                w="full"
                px="2"
                ms="-2"
                fontSize="15px"
                fontWeight="500"
                bg="transparent"
                _hover={{ bg: "bg.soft" }}
                _focus={{ bg: "bg.soft" }}
              />
              {youtubeId ? (
                <Popover.Root positioning={{ placement: "bottom-start" }}>
                  <Popover.Trigger asChild>
                    <chakra.button
                      type="button"
                      display="inline-flex"
                      alignItems="center"
                      gap="1.5"
                      flexShrink={0}
                      px="2.5"
                      py="1.5"
                      borderRadius="l1"
                      bg="bg.soft"
                      cursor="pointer"
                      transition="background 120ms ease"
                      _hover={{ bg: "bg.softHover" }}
                    >
                      <Clock size={12} strokeWidth={1.75} />
                      <Text fontSize="12px" color="fg">
                        {!hasKnownDuration
                          ? "Detecting length…"
                          : hasCustomWindow
                            ? "Part of the video"
                            : "Whole video"}
                      </Text>
                      {hasKnownDuration ? (
                        <Text textStyle="data" fontSize="12px" color="fg.muted">
                          {hasCustomWindow
                            ? `${formatTimecode(startSec)}–${formatTimecode(endSec)}`
                            : formatTimecode(durationSec as number)}
                        </Text>
                      ) : null}
                      <ChevronDown size={12} />
                    </chakra.button>
                  </Popover.Trigger>
                  <Portal>
                    <Popover.Positioner>
                      <Popover.Content w="min(400px, calc(100vw - 24px))" p="4">
                        <ProcessingTimeline
                          frames={youtubeFrameUrls(youtubeId)}
                          durationSec={durationSec}
                          startSec={startSec}
                          endSec={endSec}
                          disabled={!hasKnownDuration}
                          hasSource={true}
                          onChange={(s, e) => {
                            setStartSec(s);
                            setEndSec(e);
                          }}
                        />
                      </Popover.Content>
                    </Popover.Positioner>
                  </Portal>
                </Popover.Root>
              ) : (
                <Text fontSize="12px" color="fg.muted" lineHeight="1.5">
                  Length is detected during import.
                </Text>
              )}
            </Stack>
          </Flex>
        </Box>

        <Stack gap="3">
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
          <Switch
            checked={mode === "clip"}
            onCheckedChange={(checked) => recipeForm.setClip({ mode: checked ? "clip" : "caption_only" })}
            inputProps={{ "aria-label": "Get AI clips" }}
            display="flex"
            flexDirection="row-reverse"
            justifyContent="space-between"
            w="full"
            minH="52px"
            px="3"
            py="2"
            borderRadius="l2"
            bg="bg.soft"
          >
            <Flex align="center" gap="2.5">
              <Sparkles size={16} strokeWidth={1.75} aria-hidden="true" />
              <Stack gap="0">
                <Text as="span" fontSize="14px">Get AI clips</Text>
                <Text as="span" fontSize="12px" color="fg.muted">
                  {mode === "clip" ? "Find the best moments as short clips" : "Caption the whole video, no clips"}
                </Text>
              </Stack>
            </Flex>
          </Switch>
        </Stack>

        <Stack gap="2.5">
          {planLimitMessage && (
            <PlanLimitNotice message={planLimitMessage} upgrade={planLimitUpgrade} />
          )}
          {errorMessage && <ErrorNotice message={errorMessage} />}
          {errorMessage && refusalUpgrade && <UploadRefusalUpgrade prompt={refusalUpgrade} />}
          <Button
            onClick={handleCommit}
            disabled={submitting || overUploadCap || wouldExceedMonthly}
            type="button"
            size="md"
            h="46px"
          >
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
          <Text
            fontSize="12px"
            color="fg.subtle"
            textAlign="center"
            fontVariantNumeric="tabular-nums"
          >
            {hasKnownDuration
              ? `Uses ${credits(estimatedCredits ?? 0)} ${estimatedCredits === 1 ? "credit" : "credits"} · ${credits(creditsLeft)} of ${credits(usageSummary.limitCredits)} left`
              : `Credits confirmed after import · ${credits(creditsLeft)} of ${credits(usageSummary.limitCredits)} left`}
          </Text>
        </Stack>
      </Stack>
    </Stack>
  );
}
