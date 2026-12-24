"use client";

import { useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { Box, Flex, Grid, Stack, Text } from "@chakra-ui/react";
import { AlertTriangle, ArrowRight, Download, Languages, Mic2, Play, RotateCw } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import { Select } from "@narriflow/ui/components/select";
import { Spinner } from "@narriflow/ui/components/spinner";
import { StatusBadge } from "@narriflow/ui/components/status-badge";
import { PanelHeader } from "./panel-header";
import type {
  ClipAspectRatio,
  ClipDubQuote,
  ClipDubSnapshot,
  DubTargetLanguage,
  DubVoice,
  ProjectPageClip,
} from "@narriflow/validators";
import { clipAspectRatioOptions, DUB_CREDITS_PER_MINUTE, DUB_LANGUAGES, DUB_VOICES, quotedDubCredits, userErrorMessage } from "@narriflow/validators";
import { IDEMPOTENCY_KEY_HEADER, isApiError, isApiErrorCode, type Intent } from "@narriflow/api-client";
import { invalidateProject, projectCommands, projectQueries } from "@narriflow/api-client/projects";
import { invalidateWorkspaceUsage } from "@narriflow/api-client/workspace";
import { useMutation, useQueries } from "@tanstack/react-query";
import { formatDuration } from "@/lib/format";
import { intentIn, playableMediaUrl, requireClipApi, useClipApi, type ClipApi } from "@/lib/clip-media";
import { browserFailureFromApiError } from "@/lib/publishing-client";
import { clipActionErrorCopy, failureNeedsStateRefetch } from "./clip-action-error-copy";
import { StudioEditsPendingError, checkStudioEditsElsewhere } from "./clips/[clipId]/studio/_components/studio-pending-elsewhere";
import { DeleteIconButton, useConfirmedDelete } from "../../_components/confirmed-delete";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import { LockedButton, useUpgrade, type UpgradePrompt } from "../../_components/upgrade";
import { upgradePromptFromFailure } from "@/lib/authenticated-request-browser";

interface DubChoice {
  clipId: string;
  aspectRatio: ClipAspectRatio;
  targetLanguageCode: DubTargetLanguage;
  voice: DubVoice;
}

/** A choice with the price its button showed; the API refuses to charge more. */
interface DubRequest extends DubChoice {
  quotedCredits: number;
}

/** What a dub of one clip costs, as the panel has it. */
type DubPrice =
  | { state: "loading" }
  | { state: "failed"; retry: () => void }
  | { state: "refused"; message: string }
  | { state: "priced"; credits: number };

type QuoteRead = { data?: ClipDubQuote; isError: boolean; refetch: () => unknown };

function dubPrice(read: QuoteRead | undefined, choice: Pick<DubChoice, "targetLanguageCode" | "voice">): DubPrice {
  const quote = read?.data;
  if (quote) {
    return quote.kind === "refused"
      ? { state: "refused", message: quote.message }
      : { state: "priced", credits: quotedDubCredits(quote, choice) };
  }
  return read?.isError ? { state: "failed", retry: () => void read.refetch() } : { state: "loading" };
}

const priceLabel = (credits: number) => (credits === 0 ? "free" : `${credits} credits`);

/** The quotes of these clips, by clip. Empty without a signed-in Workspace. */
function useDubQuotes(api: ClipApi | null, projectId: string, clipIds: string[]): Map<string, QuoteRead> {
  const reads = useQueries({
    queries: api ? clipIds.map((clipId) => projectQueries.dubQuote(api.projects, api.scope, projectId, clipId)) : [],
  });
  return new Map(reads.map((read, index) => [clipIds[index]!, read]));
}

const languageOptions = DUB_LANGUAGES.map(({ code, label }) => ({ value: code, label }));
const voiceOptions = DUB_VOICES.map(({ id, label, gender }) => ({
  value: id,
  label: `${label} · ${gender === "female" ? "Female" : "Male"}`,
}));

/** Any clip can be dubbed in any format; the dub's video is rendered after the narration. */
const aspectRatioItems = clipAspectRatioOptions.map((option) => ({ value: option.value, label: option.value }));

const dubBadgeStatus: Record<
  ClipDubSnapshot["status"],
  "completed" | "failed" | "processing" | "pending"
> = {
  completed: "completed",
  failed: "failed",
  processing: "processing",
  queued: "pending",
};

const dubStatusLabel: Record<ClipDubSnapshot["status"], string> = {
  completed: "Completed",
  failed: "Failed",
  processing: "Processing",
  queued: "Queued",
};

/** The clip-tile gradients; a clip keeps the same one everywhere it appears. */
const CLIP_GRADIENTS = [
  "linear-gradient(140deg,#c1d2f2,#5c6c96)",
  "linear-gradient(135deg,#8cace0,#31486f)",
  "linear-gradient(140deg,#c9bcf0,#74619e)",
];

function languageLabel(code: DubTargetLanguage) {
  return DUB_LANGUAGES.find((language) => language.code === code)?.label ?? code.toUpperCase();
}

function voiceLabel(id: DubVoice) {
  return DUB_VOICES.find((voice) => voice.id === id)?.label ?? id;
}

/** "05 · Big screen, big drain"; a clip without a title is just "Clip 05". */
function clipLabel(clip: ProjectPageClip) {
  const number = String(clip.index + 1).padStart(2, "0");
  return clip.title ? `${number} · ${clip.title}` : `Clip ${number}`;
}

function FieldLabel({ children }: { children: string }) {
  return (
    <Text fontSize="12px" fontWeight="500" color="fg.muted" mb="1.5">
      {children}
    </Text>
  );
}

/** A clip drawn in its own shape, 44px on its longest side, centered in a square slot. */
function ClipTile({
  ratio,
  gradientIndex,
  children,
}: {
  ratio: ClipAspectRatio;
  gradientIndex: number;
  children?: ReactNode;
}) {
  const option = clipAspectRatioOptions.find((candidate) => candidate.value === ratio);
  const longest = option ? Math.max(option.iconW, option.iconH) : 16;
  const width = option ? (option.iconW / longest) * 44 : 25;
  const height = option ? (option.iconH / longest) * 44 : 44;
  return (
    <Flex boxSize="44px" flexShrink={0} align="center" justify="center" aria-hidden="true">
      <Flex
        w={`${width}px`}
        h={`${height}px`}
        align="center"
        justify="center"
        borderRadius="l1"
        background={CLIP_GRADIENTS[gradientIndex % CLIP_GRADIENTS.length]}
        color="white"
      >
        {children}
      </Flex>
    </Flex>
  );
}

const WAVEFORM = [5, 10, 7, 13, 8, 11, 6];

/** A small waveform glyph that marks a voice. */
function Waveform() {
  return (
    <Flex align="center" gap="1.5px" h="14px" flexShrink={0} aria-hidden="true">
      {WAVEFORM.map((height, index) => (
        <Box key={index} w="2px" h={`${height}px`} borderRadius="full" bg="accent.solid" />
      ))}
    </Flex>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return (
    <Flex align="center" gap="2" px="3" h="8" borderRadius="full" bg="bg.soft" fontSize="13px" color="fg" flexShrink={0}>
      {children}
    </Flex>
  );
}

/** The line under the composer: what the price covers, or why there is none. */
function PriceNote({ price }: { price: DubPrice }) {
  if (price.state === "failed") {
    return (
      <Flex align="center" gap="2" mt="-2" fontSize="12px" color="fg.muted">
        We couldn&apos;t load the price of this dub.
        <Button size="xs" variant="ghost" onClick={price.retry}>
          Try again
        </Button>
      </Flex>
    );
  }
  return (
    <Text mt="-2" fontSize="12px" color={price.state === "refused" ? "warning.fg" : "fg.muted"}>
      {price.state === "refused"
        ? price.message
        : price.state === "priced" && price.credits === 0
          ? "This clip already has this voice saying the same words, so this dub is free."
          : `Dubbing costs ${DUB_CREDITS_PER_MINUTE} credits for each started minute of the clip. You only pay when the dub is ready.`}
    </Text>
  );
}

/** What a dub produces, drawn: a narration-only audio file and a dubbed video. */
function DubsEmpty({ canEdit }: { canEdit: boolean }) {
  return (
    <Flex align="center" gap="5" bg="bg.subtle" borderRadius="l3" px={{ base: "5", md: "6" }} py="5" wrap="wrap">
      <Flex align="center" gap="3" aria-hidden="true">
        <ClipTile ratio="9:16" gradientIndex={0}>
          <Play size={12} fill="currentColor" strokeWidth={0} />
        </ClipTile>
        <Flex align="center" h="10" px="3.5" borderRadius="full" bg="bg.soft">
          <Waveform />
        </Flex>
      </Flex>
      <Box minW="0" flex="1">
        <Text fontSize="14px" fontWeight="550" color="fg">
          No dubs yet
        </Text>
        <Text fontSize="13px" color="fg.muted">
          {canEdit
            ? "Each dub comes with a narration-only audio file and a dubbed video."
            : "Voiceover dubs made from this project's clips show up here."}
        </Text>
      </Box>
    </Flex>
  );
}

export function DubbingPanel({
  projectId,
  clips,
  dubs,
  planRequirement,
  upgrade,
  canEdit,
}: {
  projectId: string;
  clips: ProjectPageClip[];
  dubs: ClipDubSnapshot[];
  /** Why the plan can't dub, computed server-side; `null` when it can. */
  planRequirement: string | null;
  /** What an upgrade would add; `null` when the plan dubs. */
  upgrade: UpgradePrompt | null;
  /** Role and workspace status allow new dubs and deleting them; otherwise only finished dubs show. */
  canEdit: boolean;
}) {
  const { openUpgrade } = useUpgrade();
  const api = useClipApi();
  // One key per deliberate request; a retry of the same dub replays it.
  const dubIntent = useRef<Intent<DubRequest> | null>(null);
  const [clipId, setClipId] = useState(clips[0]?.id ?? "");
  const selectedClip = clips.find((clip) => clip.id === clipId) ?? null;
  const [aspectRatio, setAspectRatio] = useState<ClipAspectRatio>("9:16");
  const [targetLanguageCode, setTargetLanguageCode] = useState<DubTargetLanguage>("es");
  const [voice, setVoice] = useState<DubVoice>("marin");
  const [message, setMessage] = useState<string | null>(null);
  const [downloadingAsset, setDownloadingAsset] = useState<string | null>(null);

  const clipItems = useMemo(
    () =>
      clips.length === 0
        ? [{ value: "", label: "No clips yet", disabled: true }]
        : clips.map((clip) => ({
            value: clip.id,
            label: clipLabel(clip),
          })),
    [clips],
  );

  // One price per clip on screen: the chosen one, and each clip with a failed dub to make again.
  const quotes = useDubQuotes(
    api,
    projectId,
    canEdit && !planRequirement
      ? [...new Set([...(selectedClip ? [selectedClip.id] : []), ...dubs.filter((dub) => dub.status === "failed").map((dub) => dub.clipId)])]
      : [],
  );

  const createDub = useMutation({
    retry: false,
    mutationFn: async (request: DubRequest) => {
      const { runtime, scope, queryClient, projects } = requireClipApi(api);
      const studioEdits = await checkStudioEditsElsewhere({
        userId: scope.userId,
        projectId,
        clipId: request.clipId,
      });
      if (!studioEdits.ok) throw new StudioEditsPendingError(studioEdits.message);
      const intent = intentIn(dubIntent, runtime);
      await projects.projects[":id"].dubs.$post(
        { param: { id: projectId }, json: request },
        { headers: { [IDEMPOTENCY_KEY_HEADER]: intent.keyFor(request) } },
      );
      intent.complete();
      // The new dub shows in the list, and the month's credits move.
      await Promise.all([
        invalidateProject(queryClient, scope, projectId),
        invalidateWorkspaceUsage(queryClient, scope),
      ]);
    },
    onError: (failure) => {
      if (failure instanceof StudioEditsPendingError) {
        setMessage(failure.message);
        return;
      }
      if (isApiError(failure) && failure.status === 402) {
        const prompt = upgradePromptFromFailure(browserFailureFromApiError(failure));
        if (prompt) openUpgrade(prompt);
      }
      // A lost response may still have queued the dub, and a conflict may be a new price: show the real ones.
      if (api && failureNeedsStateRefetch(failure)) void invalidateProject(api.queryClient, api.scope, projectId);
      // The server refused this request, so the next click is a new one. Without an answer the key stays, to replay it.
      if (isApiError(failure) && failure.status >= 400 && failure.status < 500) dubIntent.current?.complete();
      setMessage(clipActionErrorCopy(failure, "Could not queue dub. Please try again."));
    },
  });

  const renderVideo = useMutation({
    retry: false,
    mutationFn: async (dubId: string) => {
      const { queryClient, scope, projects } = requireClipApi(api);
      await projectCommands.renderDubVideo(projects, projectId, dubId);
      // The dub row now reads "rendering"; the progress stream settles it when the render ends.
      await invalidateProject(queryClient, scope, projectId);
    },
    onError: (failure) => {
      if (api && failureNeedsStateRefetch(failure)) void invalidateProject(api.queryClient, api.scope, projectId);
      setMessage(clipActionErrorCopy(failure, "Could not start the video. Please try again."));
    },
  });

  const deletion = useConfirmedDelete<ClipDubSnapshot>({
    question: (dub) => {
      const clip = clips.find((candidate) => candidate.id === dub.clipId);
      return {
        title: `Delete the ${languageLabel(dub.targetLanguageCode)} dub?`,
        detail: `${clip ? clipLabel(clip) : "Clip"} · ${dub.aspectRatio} · ${voiceLabel(dub.voice)}`,
        description:
          dub.status === "failed"
            ? "This removes the failed dub from the list. It cost no credits."
            : "This permanently deletes its audio and video. The credits it used aren't returned. This can't be undone.",
        confirmLabel: "Delete dub",
      };
    },
    remove: async (dub) => {
      try {
        await projectCommands.deleteDub(requireClipApi(api).projects, projectId, dub.id);
      } catch (failure) {
        if (!isApiErrorCode(failure, "dub_not_found")) throw failure;
      }
    },
    // The price moves with it: a voice nothing plays any more is no longer free.
    refresh: async () => {
      if (api) await invalidateProject(api.queryClient, api.scope, projectId);
    },
    deletedMessage: "Dub deleted",
    failedMessage: "The dub could not be deleted. Please try again.",
  });

  /** Makes a new dub, or a failed one again with the same clip, format, language and voice. */
  function requestDub({ clipId, aspectRatio, targetLanguageCode, voice }: DubChoice, quotedCredits: number) {
    if (createDub.isPending) return;
    setMessage(null);
    createDub.mutate({ clipId, aspectRatio, targetLanguageCode, voice, quotedCredits });
  }

  function renderAgain(dub: ClipDubSnapshot) {
    if (renderVideo.isPending) return;
    setMessage(null);
    renderVideo.mutate(dub.id);
  }

  async function downloadDub(dub: ClipDubSnapshot, asset: "video" | "audio") {
    if (downloadingAsset || !api) return;

    const downloadKey = `${dub.id}:${asset}`;
    setDownloadingAsset(downloadKey);
    setMessage(null);
    try {
      const response = await api.projects.projects[":id"].dubs[":dubId"].download.$get({
        param: { id: projectId, dubId: dub.id },
        query: { asset },
      });
      const grant = (await response.json()) as { downloadUrl?: unknown };
      const downloadUrl = playableMediaUrl(grant.downloadUrl);
      if (!downloadUrl) throw new Error("The download link is missing");
      // The short-lived storage URL carries no session credential.
      window.location.assign(downloadUrl);
    } catch (failure) {
      console.warn(JSON.stringify({ level: "error", message: "dub_download_failed", status: isApiError(failure) ? failure.status : 0 }));
      setMessage(clipActionErrorCopy(failure, "Could not prepare this download. Please try again."));
    } finally {
      setDownloadingAsset((current) => (current === downloadKey ? null : current));
    }
  }

  const busy = createDub.isPending;
  const choice: DubChoice = { clipId, aspectRatio, targetLanguageCode, voice };
  const price = dubPrice(quotes.get(clipId), choice);

  return (
    <Stack gap="6">
      <PanelHeader
        icon={<Languages size={20} />}
        title="Voiceover dubs"
        description="Narrate a clip in another language with an AI voice."
      />

      {/* Composer */}
      {canEdit ? (
        <Stack gap="5" bg="bg.subtle" borderRadius="l3" p={{ base: "5", md: "6" }}>
          <Grid
            templateColumns={{
              base: "1fr",
              sm: "repeat(2, minmax(0, 1fr))",
              lg: "minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1.3fr) minmax(0, 1.3fr)",
            }}
            gap="4"
          >
            <Box>
              <FieldLabel>Clip</FieldLabel>
              <Select
                items={clipItems}
                value={clipId}
                onValueChange={setClipId}
                size="sm"
                placeholder="No clips yet"
                disabled={clips.length === 0}
                aria-label="Clip to dub"
              />
            </Box>

            <Box>
              <FieldLabel>Format</FieldLabel>
              <Select
                items={aspectRatioItems}
                value={aspectRatio}
                onValueChange={(value) => setAspectRatio(value as ClipAspectRatio)}
                size="sm"
                placeholder="Format"
                aria-label="Video format"
              />
            </Box>

            <Box>
              <FieldLabel>Language</FieldLabel>
              <Select
                items={languageOptions}
                value={targetLanguageCode}
                onValueChange={(value) => setTargetLanguageCode(value as DubTargetLanguage)}
                size="sm"
                aria-label="Target language"
              />
            </Box>

            <Box>
              <FieldLabel>Voice</FieldLabel>
              <Select
                items={voiceOptions}
                value={voice}
                onValueChange={(value) => setVoice(value as DubVoice)}
                size="sm"
                aria-label="Voice"
              />
            </Box>
          </Grid>

          <Flex align="center" justify="space-between" gap="4" wrap="wrap">
            {selectedClip ? (
              <Flex
                align="center"
                gap="3"
                wrap="wrap"
                flex="1 1 380px"
                minW="0"
                bg="bg.panel"
                borderRadius="l2"
                px="3"
                py="2.5"
              >
                <Flex align="center" gap="2.5" minW="0">
                  <ClipTile ratio={aspectRatio} gradientIndex={selectedClip.index}>
                    <Play size={12} fill="currentColor" strokeWidth={0} />
                  </ClipTile>
                  <Box minW="0">
                    <Text fontSize="13px" fontWeight="550" color="fg" truncate maxW="240px">
                      {clipLabel(selectedClip)}
                    </Text>
                    <Text textStyle="data" fontSize="11px" color="fg.subtle">
                      {`${aspectRatio} · ${formatDuration(selectedClip.durationSec)}`}
                    </Text>
                  </Box>
                </Flex>
                <Box color="fg.subtle" aria-hidden="true">
                  <ArrowRight size={14} />
                </Box>
                <Chip>
                  <Text as="span" textStyle="data" fontSize="10px" color="accent.fg">
                    {targetLanguageCode.toUpperCase()}
                  </Text>
                  {languageLabel(targetLanguageCode)}
                </Chip>
                <Box color="fg.subtle" aria-hidden="true">
                  <ArrowRight size={14} />
                </Box>
                <Chip>
                  <Waveform />
                  {voiceLabel(voice)}
                </Chip>
              </Flex>
            ) : (
              <Text fontSize="13px" color="fg.muted">
                Generate clips first, then dub any of them.{" "}
                <Link href={`/projects/${projectId}`} style={{ textDecoration: "underline", textUnderlineOffset: "3px" }}>
                  Go to clips
                </Link>
              </Text>
            )}
            <Flex align="center" gap="4" ms="auto">
              {planRequirement && upgrade?.tier ? (
                // A plan lock stays clickable and explains the upgrade, like every other locked action.
                <LockedButton size="sm" prompt={upgrade}>
                  <Mic2 size={14} />
                  Generate dub
                </LockedButton>
              ) : (
                <Button
                  size="sm"
                  disabled={busy || !selectedClip || price.state !== "priced"}
                  onClick={() => (price.state === "priced" ? requestDub(choice, price.credits) : undefined)}
                >
                  {busy ? <Spinner size="xs" /> : <Mic2 size={14} />}
                  {busy ? "Queueing" : price.state === "priced" ? `Generate dub · ${priceLabel(price.credits)}` : "Generate dub"}
                </Button>
              )}
            </Flex>
          </Flex>
          {planRequirement ? (
            <Box mt="-2">
              <PlanLimitNotice message={planRequirement} upgrade={upgrade} />
            </Box>
          ) : selectedClip ? (
            <PriceNote price={price} />
          ) : null}
        </Stack>
      ) : null}

      {message ? (
        <Flex
          role="alert"
          align="center"
          gap="2.5"
          bg="danger.subtle"
          color="danger.fg"
          borderRadius="l2"
          px="4"
          py="3"
        >
          <AlertTriangle size={15} aria-hidden />
          <Text fontSize="13px">{message}</Text>
        </Flex>
      ) : null}

      {dubs.length > 0 ? (
        <Stack gap="2">
          {dubs.map((dub) => {
            const clip = clips.find((candidate) => candidate.id === dub.clipId);
            // A refused or failed video start leaves `none` with a code: the same failure as `failed`.
            const videoFailure =
              dub.status === "completed" && (dub.video.status === "failed" || (dub.video.status === "none" && dub.video.errorCode !== null));
            const retryPrice = dubPrice(quotes.get(dub.clipId), dub);
            const videoFailureCopy = userErrorMessage(dub.video.errorCode) ?? "Render again to retry.";
            return (
              <Flex
                key={dub.id}
                align="center"
                gap="4"
                px="4"
                py="3"
                bg="bg.subtle"
                borderRadius="l3"
                flexWrap="wrap"
                transition="background 120ms ease"
                _hover={{ bg: "bg.muted" }}
              >
                <ClipTile ratio={dub.aspectRatio} gradientIndex={clip?.index ?? 0}>
                  <Text fontSize="10px" fontWeight="600" lineHeight="1">
                    {dub.targetLanguageCode.toUpperCase()}
                  </Text>
                </ClipTile>
                <Box minW="0" flex="1">
                  <Flex align="center" gap="2.5" minW="0">
                    <Text fontSize="14px" fontWeight="550" color="fg" truncate>
                      {languageLabel(dub.targetLanguageCode)}
                    </Text>
                    <Flex align="center" gap="1.5" fontSize="13px" color="fg.muted" flexShrink={0}>
                      <Waveform />
                      {voiceLabel(dub.voice)}
                    </Flex>
                  </Flex>
                  <Text fontSize="12px" color="fg.subtle" truncate>
                    {clip ? clipLabel(clip) : "Clip"} ·{" "}
                    <Text as="span" fontVariantNumeric="tabular-nums">
                      {dub.aspectRatio}
                    </Text>
                    {dub.status === "completed" && dub.durationSec !== null ? (
                      <Text as="span" textStyle="data">
                        {" "}
                        · {formatDuration(dub.durationSec)}
                      </Text>
                    ) : null}
                  </Text>
                  {dub.errorCode ? (
                    <Text fontSize="12px" color="danger.fg">
                      {userErrorMessage(dub.errorCode)}
                    </Text>
                  ) : null}
                  {dub.status === "failed" && retryPrice.state === "refused" ? (
                    <Text fontSize="12px" color="fg.muted">
                      {`It can't be dubbed again now. ${retryPrice.message}`}
                    </Text>
                  ) : null}
                  {videoFailure ? (
                    <Text fontSize="12px" color="danger.fg">
                      {`The video didn't render. ${videoFailureCopy}`}
                    </Text>
                  ) : null}
                </Box>
                {dub.status !== "completed" ? (
                  <StatusBadge status={dubBadgeStatus[dub.status]} label={dubStatusLabel[dub.status]} />
                ) : null}
                {dub.status === "failed" && canEdit ? (
                  planRequirement && upgrade?.tier ? (
                    <LockedButton size="sm" variant="subtle" prompt={upgrade}>
                      <RotateCw size={13} />
                      Dub again
                    </LockedButton>
                  ) : retryPrice.state !== "refused" ? (
                    <Button
                      size="sm"
                      variant="subtle"
                      disabled={createDub.isPending || retryPrice.state === "loading"}
                      onClick={() => (retryPrice.state === "priced" ? requestDub(dub, retryPrice.credits) : retryPrice.state === "failed" ? retryPrice.retry() : undefined)}
                    >
                      <RotateCw size={13} />
                      {retryPrice.state === "priced" ? `Dub again · ${priceLabel(retryPrice.credits)}` : retryPrice.state === "failed" ? "Load the price again" : "Dub again"}
                    </Button>
                  ) : null
                ) : null}
                {dub.status === "completed" ? (
                  <Flex gap="1.5" align="center" flexShrink={0}>
                    <Button
                      size="sm"
                      variant="subtle"
                      disabled={downloadingAsset !== null}
                      onClick={() => downloadDub(dub, "audio")}
                    >
                      {downloadingAsset === `${dub.id}:audio` ? (
                        <Spinner size="xs" />
                      ) : (
                        <Download size={13} />
                      )}
                      {downloadingAsset === `${dub.id}:audio` ? "Preparing…" : "Audio"}
                    </Button>
                    {dub.video.status === "ready" ? (
                      <Button
                        size="sm"
                        variant="subtle"
                        disabled={downloadingAsset !== null}
                        onClick={() => downloadDub(dub, "video")}
                      >
                        {downloadingAsset === `${dub.id}:video` ? (
                          <Spinner size="xs" />
                        ) : (
                          <Download size={13} />
                        )}
                        {downloadingAsset === `${dub.id}:video` ? "Preparing…" : "Video"}
                      </Button>
                    ) : null}
                    {dub.video.status === "rendering" ? (
                      <StatusBadge status="processing" label="Rendering video" />
                    ) : null}
                    {dub.video.status !== "ready" && dub.video.status !== "rendering" ? (
                      canEdit ? (
                        <Button
                          size="sm"
                          variant="subtle"
                          disabled={renderVideo.isPending}
                          onClick={() => renderAgain(dub)}
                        >
                          {renderVideo.isPending && renderVideo.variables === dub.id ? (
                            <Spinner size="xs" />
                          ) : (
                            <RotateCw size={13} />
                          )}
                          {videoFailure ? "Render again" : "Render video"}
                        </Button>
                      ) : (
                        <Text fontSize="12px" color="fg.subtle">
                          No video yet
                        </Text>
                      )
                    ) : null}
                  </Flex>
                ) : null}
                {/* A dub that is still being made has nothing to delete yet. */}
                {canEdit && (dub.status === "failed" || (dub.status === "completed" && dub.video.status !== "rendering")) ? (
                  <DeleteIconButton label={`Delete ${languageLabel(dub.targetLanguageCode)} dub`} onClick={() => deletion.ask(dub)} />
                ) : null}
              </Flex>
            );
          })}
        </Stack>
      ) : (
        <DubsEmpty canEdit={canEdit} />
      )}
      {deletion.dialog}
    </Stack>
  );
}
