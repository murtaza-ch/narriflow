"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { Box, Flex, Grid, Skeleton, Stack, Tabs, Text } from "@chakra-ui/react";
import { AlertTriangle, PenLine, Sparkles } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";
import { useConfirm } from "@narriflow/ui/components/confirm-dialog";
import { Spinner } from "@narriflow/ui/components/spinner";
import { Textarea } from "@narriflow/ui/components/textarea";
import {
  ALL_TEXT_OUTPUT_TYPES,
  CONTENT_REWRITE_NOTE_MAX,
  CONTENT_SET_CREDITS,
  TEXT_OUTPUT_TYPE_LABELS,
  contentCredits,
  contentVersions,
  type ContentAsset,
  type GenerateContentSuiteRequest,
  type TextOutputType,
} from "@narriflow/validators";
import { PanelHeader } from "./panel-header";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import { LockedButton, useUpgrade, type UpgradePrompt } from "../../_components/upgrade";
import { STALE_TIME, isApiError, scopedKey, type WorkspaceScope } from "@narriflow/api-client";
import { invalidateWorkspaceUsage } from "@narriflow/api-client/workspace";
import { useMutation, useQuery } from "@tanstack/react-query";
import { upgradePromptFromFailure } from "@/lib/authenticated-request-browser";
import { requireClipApi, useClipApi } from "@/lib/clip-media";
import { browserFailureFromApiError } from "@/lib/publishing-client";
import { clipActionErrorCopy, failureNeedsStateRefetch } from "./clip-action-error-copy";
import { ContentAssetView, CopyButton, assetClipboard } from "./content-asset-view";
import { FORMAT_COLUMNS, FormatCard, OUTPUT_DETAILS } from "./content-format-card";

const NO_ASSETS: ContentAsset[] = [];
const inCredits = (credits: number) => `${credits} ${credits === 1 ? "credit" : "credits"}`;
const SET_PRICE = inCredits(CONTENT_SET_CREDITS);
const ONE_PRICE = inCredits(contentCredits(1));

function contentSuiteKey(scope: WorkspaceScope, projectId: string) {
  return scopedKey(scope, "projects", "content-suite", projectId);
}

/** The pieces to show: a newly written one takes the place of the old one in its format. */
export function withWritten(current: readonly ContentAsset[], written: readonly ContentAsset[]): ContentAsset[] {
  return ALL_TEXT_OUTPUT_TYPES.flatMap((type) => {
    const piece = written.find((asset) => asset.type === type) ?? current.find((asset) => asset.type === type);
    return piece ? [piece] : [];
  });
}

/** Which formats a set is missing, and what it cost without them. */
function missingFormats(failed: readonly TextOutputType[], credits: number): string {
  const names = failed.map((type) => TEXT_OUTPUT_TYPE_LABELS[type]).join(", ");
  const charge = credits === 0 ? "You weren't charged." : `You were charged ${inCredits(credits)} instead of ${CONTENT_SET_CREDITS}.`;
  return `Could not write: ${names}. ${charge} Open ${failed.length === 1 ? "it" : "each one"} to try again for ${ONE_PRICE}.`;
}

/** Asks for one format again, with what to change about it. The typed note survives a failed try. */
function RewriteForm({
  type,
  writing,
  busy,
  onSubmit,
  onCancel,
}: {
  type: TextOutputType;
  writing: boolean;
  busy: boolean;
  onSubmit: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    onSubmit(note.trim());
  }

  return (
    <Stack asChild gap="3" bg="bg.panel" borderRadius="l2" p="4">
      <form onSubmit={submit}>
        <Text asChild fontSize="13px" fontWeight="550" color="fg">
          <label htmlFor={`rewrite-note-${type}`}>What should change? (optional)</label>
        </Text>
        <Textarea
          id={`rewrite-note-${type}`}
          value={note}
          onChange={(event) => setNote(event.currentTarget.value)}
          maxLength={CONTENT_REWRITE_NOTE_MAX}
          placeholder="Shorter, or tell a different story from the video"
          rows={2}
          autoresize
          dir="auto"
          disabled={busy}
          autoFocus
        />
        <Flex align="center" justify="space-between" gap="3" wrap="wrap">
          <Text fontSize="12px" color="fg.muted">
            Replaces this piece only. If it can&apos;t be written, it&apos;s free.
          </Text>
          <Flex gap="2" ms="auto">
            <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={writing}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={busy}>
              {writing ? <Spinner size="xs" /> : <PenLine size={14} />}
              {writing ? "Writing…" : `Rewrite · ${ONE_PRICE}`}
            </Button>
          </Flex>
        </Flex>
      </form>
    </Stack>
  );
}

/** One format: its piece and what can be done with it, or the offer to write it. */
function FormatPane({
  type,
  asset,
  writing,
  busy,
  canWrite,
  rewriteOpen,
  onRewriteOpen,
  onWrite,
}: {
  type: TextOutputType;
  asset: ContentAsset | undefined;
  /** This format is being written now. */
  writing: boolean;
  /** Nothing new can be asked for now: a format is being written, or the pieces could not be read. */
  busy: boolean;
  canWrite: boolean;
  rewriteOpen: boolean;
  onRewriteOpen: (open: boolean) => void;
  onWrite: (note?: string) => void;
}) {
  if (!asset) {
    return (
      <Stack align="flex-start" gap="3" bg="bg.subtle" borderRadius="l3" p={{ base: "5", md: "7" }}>
        <Text fontSize="14px" color="fg.muted">
          {OUTPUT_DETAILS[type].description} Not written yet.
        </Text>
        {canWrite ? (
          <Button size="sm" onClick={() => onWrite()} disabled={busy}>
            {writing ? <Spinner size="xs" /> : <PenLine size={14} />}
            {writing ? "Writing…" : `Write it · ${ONE_PRICE}`}
          </Button>
        ) : null}
      </Stack>
    );
  }

  return (
    <Stack gap="5" bg="bg.subtle" borderRadius="l3" p={{ base: "4", md: "7" }}>
      <Flex align="center" justify="space-between" gap="3" wrap="wrap">
        <Text fontSize="13px" color="fg.muted" fontVariantNumeric="tabular-nums">
          {"body" in asset.content ? `${asset.content.body.split(/\s+/).filter(Boolean).length.toLocaleString()} words` : null}
        </Text>
        <Flex gap="2" ms="auto">
          {canWrite && !rewriteOpen ? (
            <Button size="sm" variant="ghost" onClick={() => onRewriteOpen(true)} disabled={busy}>
              <PenLine size={14} />
              Rewrite
            </Button>
          ) : null}
          <CopyButton copy={assetClipboard(asset)} label="Copy all" />
        </Flex>
      </Flex>
      {canWrite && rewriteOpen ? (
        <RewriteForm type={type} writing={writing} busy={busy} onSubmit={onWrite} onCancel={() => onRewriteOpen(false)} />
      ) : null}
      <Box maxW="68ch" w="full" mx="auto" opacity={writing ? 0.55 : 1} transition="opacity 160ms ease" aria-busy={writing}>
        <ContentAssetView asset={asset} />
      </Box>
    </Stack>
  );
}

export function ContentSuitePanel({
  projectId,
  transcriptReady,
  planRequirement,
  upgrade,
  canEdit,
}: {
  projectId: string;
  transcriptReady: boolean;
  /** Why the plan can't generate, computed server-side; `null` when it can. */
  planRequirement: string | null;
  /** The plan that unlocks generation; `null` when the plan already allows it. */
  upgrade: UpgradePrompt | null;
  /** Role and workspace status allow generating; otherwise written assets are read-only. */
  canEdit: boolean;
}) {
  const { openUpgrade } = useUpgrade();
  const api = useClipApi();
  const { confirm, dialog } = useConfirm();
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<TextOutputType>("blog_post");
  /** The piece the open form is about. The form closes when that piece is replaced, so its note can't be spent on another. */
  const [rewriting, setRewriting] = useState<string | null>(null);

  const key = api ? contentSuiteKey(api.scope, projectId) : null;
  const list = useQuery({
    queryKey: key ?? ["nf", "content-suite", "no-workspace"],
    enabled: transcriptReady && api !== null,
    staleTime: STALE_TIME.default,
    queryFn: async ({ signal }) => {
      const { projects } = requireClipApi(api);
      const response = await projects.projects[":id"]["content-suite"].$get(
        { param: { id: projectId } },
        { init: { signal } },
      );
      return (await response.json()).assets as ContentAsset[];
    },
  });
  const assets = list.data ?? NO_ASSETS;
  const loading = transcriptReady && list.isPending;

  const generate = useMutation({
    mutationFn: async (request: GenerateContentSuiteRequest) => {
      const { projects, queryClient, scope } = requireClipApi(api);
      const response = await projects.projects[":id"]["content-suite"].$post({ param: { id: projectId }, json: request });
      const generated = await response.json();
      const queryKey = contentSuiteKey(scope, projectId);
      // A read that began before the pieces were saved must not put the old ones back.
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData<ContentAsset[]>(queryKey, (current) => withWritten(current ?? NO_ASSETS, generated.assets as ContentAsset[]));
      return generated;
    },
    onMutate: () => setError(null),
    onSuccess: ({ failed, credits }) => {
      setRewriting(null);
      if (failed.length > 0) setError(missingFormats(failed, credits));
    },
    onError: (failure) => {
      if (isApiError(failure) && failure.status === 402) {
        const prompt = upgradePromptFromFailure(browserFailureFromApiError(failure));
        if (prompt) openUpgrade(prompt);
      }
      setError(clipActionErrorCopy(failure, "The connection was lost while writing. Reload in a minute to see if it finished. You only pay for pieces that were saved."));
      if (failureNeedsStateRefetch(failure)) void list.refetch();
    },
    // After a refusal too: it says what is left, and the balance on the page has to agree.
    onSettled: () => {
      if (api) void invalidateWorkspaceUsage(api.queryClient, api.scope);
    },
  });
  const generating = generate.isPending;
  /** A request names the pieces it replaces, so none can be made until they have been read. */
  const busy = generating || !list.isSuccess;
  const writing: readonly TextOutputType[] = generating ? generate.variables.types : [];
  const writingAll = writing.length > 1;
  const written = assets.length > 0;

  if (!transcriptReady) return null;

  /** Writes from the pieces on the screen now: the server refuses, free, if they have changed. */
  function write(types: readonly TextOutputType[], note?: string) {
    generate.mutate({ types: [...types], replaces: contentVersions(assets), ...(note ? { note } : {}) });
  }

  async function generateAll() {
    if (written) {
      const agreed = await confirm({
        title: "Write every format again?",
        description: `This writes all six formats again for ${SET_PRICE} and replaces the pieces below. A format that fails keeps its old piece and costs 1 credit less. To change only one, open it and choose Rewrite for ${ONE_PRICE}.`,
        confirmLabel: `Regenerate · ${SET_PRICE}`,
      });
      if (!agreed) return;
    }
    write(ALL_TEXT_OUTPUT_TYPES);
  }

  return (
    <Stack gap="6">
      <PanelHeader
        icon={<Sparkles size={20} />}
        title="Repurpose"
        description="Six written formats from the transcript. Read each one through before you post it."
        actions={
          !canEdit ? null : planRequirement !== null && upgrade?.tier ? (
            <LockedButton size="sm" variant={written ? "subtle" : "solid"} prompt={upgrade}>
              <Sparkles size={14} />
              {written ? "Regenerate" : "Generate all six"}
            </LockedButton>
          ) : (
            <Button
              size="sm"
              variant={written ? "subtle" : "solid"}
              onClick={() => void generateAll()}
              disabled={busy || planRequirement !== null}
            >
              {writingAll ? <Spinner size="xs" /> : <Sparkles size={14} />}
              {writingAll ? "Generating…" : `${written ? "Regenerate" : "Generate all six"} · ${SET_PRICE}`}
            </Button>
          )
        }
      />

      {canEdit ? <PlanLimitNotice message={planRequirement} upgrade={upgrade} /> : null}

      {canEdit && planRequirement === null && !written && list.isSuccess ? (
        <Text mt="-3" fontSize="12px" color="fg.muted">
          If a format fails, you pay 1 credit less. If nothing is written, it&apos;s free.
        </Text>
      ) : null}

      {error || list.isError ? (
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
          <Stack gap="1" fontSize="13px">
            {error ? <Text>{error}</Text> : null}
            {list.isError ? <Text>Could not load repurposed content.</Text> : null}
          </Stack>
          {list.isError ? (
            <Button size="xs" variant="ghost" ms="auto" flexShrink={0} onClick={() => void list.refetch()} disabled={list.isFetching}>
              Load it again
            </Button>
          ) : null}
        </Flex>
      ) : null}

      {loading ? (
        <Grid templateColumns={FORMAT_COLUMNS} gap="4">
          {ALL_TEXT_OUTPUT_TYPES.map((type) => (
            <Skeleton key={type} variant="pulse" bg="bg.subtle" h="64" borderRadius="l3" />
          ))}
        </Grid>
      ) : null}

      {list.isSuccess && !written ? (
        <Grid templateColumns={FORMAT_COLUMNS} gap="4">
          {ALL_TEXT_OUTPUT_TYPES.map((type) => (
            <FormatCard key={type} type={type} writing={writing.includes(type)} />
          ))}
        </Grid>
      ) : null}

      {written ? (
        <Tabs.Root
          value={open}
          onValueChange={(details) => setOpen(details.value as TextOutputType)}
          variant="plain"
          minW="0"
        >
          <Tabs.List
            aria-label="Formats"
            gap="1"
            maxW="full"
            overflowX="auto"
            overflowY="hidden"
            css={{ scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" } }}
          >
            {ALL_TEXT_OUTPUT_TYPES.map((type) => (
              <Tabs.Trigger
                key={type}
                value={type}
                h="8"
                px="3"
                py="0"
                gap="1.5"
                borderRadius="full"
                fontSize="13px"
                flexShrink={0}
                whiteSpace="nowrap"
                transition="background-color 120ms ease, color 120ms ease"
                _hover={{ bg: "bg.soft", color: "fg" }}
                _selected={{ bg: "accent.subtle", color: "accent.fg", boxShadow: "none" }}
                _focusVisible={{ borderRadius: "full" }}
              >
                {writing.includes(type) ? <Spinner size="xs" /> : null}
                {TEXT_OUTPUT_TYPE_LABELS[type]}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          {ALL_TEXT_OUTPUT_TYPES.map((type) => {
            const asset = assets.find((candidate) => candidate.type === type);
            const version = asset ? `${type} ${asset.updatedAt}` : null;
            return (
              <Tabs.Content key={type} value={type} pt="4" pb="0">
                <FormatPane
                  type={type}
                  asset={asset}
                  writing={writing.includes(type)}
                  busy={busy}
                  canWrite={canEdit && planRequirement === null}
                  rewriteOpen={version !== null && rewriting === version}
                  onRewriteOpen={(next) => setRewriting(next ? version : null)}
                  onWrite={(note) => write([type], note)}
                />
              </Tabs.Content>
            );
          })}
        </Tabs.Root>
      ) : null}
      {dialog}
    </Stack>
  );
}
