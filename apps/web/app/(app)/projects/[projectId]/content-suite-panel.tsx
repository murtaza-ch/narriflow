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
  TEXT_OUTPUT_TYPE_LABELS,
  type ContentAsset,
  type GenerateContentSuiteRequest,
  type TextOutputType,
} from "@narriflow/validators";
import { PanelHeader } from "./panel-header";
import { PlanLimitNotice } from "../../_components/plan-limit-notice";
import { LockedButton, useUpgrade, type UpgradePrompt } from "../../_components/upgrade";
import { STALE_TIME, isApiError, scopedKey, type WorkspaceScope } from "@narriflow/api-client";
import { useMutation, useQuery } from "@tanstack/react-query";
import { upgradePromptFromFailure } from "@/lib/authenticated-request-browser";
import { requireClipApi, useClipApi } from "@/lib/clip-media";
import { browserFailureFromApiError } from "@/lib/publishing-client";
import { clipActionErrorCopy, failureNeedsStateRefetch } from "./clip-action-error-copy";
import { ContentAssetView, CopyButton, assetClipboard } from "./content-asset-view";
import { FORMAT_COLUMNS, FormatCard, OUTPUT_DETAILS } from "./content-format-card";

const NO_ASSETS: ContentAsset[] = [];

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

/** Asks for one format again, with what to change about it. The typed note survives a failed try. */
function RewriteForm({
  type,
  writing,
  onSubmit,
  onCancel,
}: {
  type: TextOutputType;
  writing: boolean;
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
          disabled={writing}
          autoFocus
        />
        <Flex align="center" justify="space-between" gap="3" wrap="wrap">
          <Text fontSize="12px" color="fg.muted">
            Replaces this piece only. Counts as one of your monthly generations.
          </Text>
          <Flex gap="2" ms="auto">
            <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={writing}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={writing}>
              {writing ? <Spinner size="xs" /> : <PenLine size={14} />}
              {writing ? "Writing…" : "Rewrite"}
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
  /** Any format is being written now. */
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
            {writing ? "Writing…" : "Write it"}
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
        <RewriteForm type={type} writing={busy} onSubmit={onWrite} onCancel={() => onRewriteOpen(false)} />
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
  const [rewriting, setRewriting] = useState<TextOutputType | null>(null);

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
  const loadError = list.isError ? "Could not load repurposed content." : null;

  const generate = useMutation({
    mutationFn: async (request: GenerateContentSuiteRequest) => {
      const { projects, queryClient, scope } = requireClipApi(api);
      const response = await projects.projects[":id"]["content-suite"].$post({ param: { id: projectId }, json: request });
      const generated = await response.json();
      queryClient.setQueryData<ContentAsset[]>(contentSuiteKey(scope, projectId), (current) =>
        withWritten(current ?? NO_ASSETS, generated.assets as ContentAsset[]),
      );
      return generated.failed as TextOutputType[];
    },
    onMutate: () => setError(null),
    onSuccess: (failed) => {
      setRewriting(null);
      if (failed.length > 0) {
        setError(`Could not write: ${failed.map((type) => TEXT_OUTPUT_TYPE_LABELS[type]).join(", ")}. The other pieces are ready.`);
      }
    },
    onError: (failure) => {
      if (isApiError(failure) && failure.status === 402) {
        const prompt = upgradePromptFromFailure(browserFailureFromApiError(failure));
        if (prompt) openUpgrade(prompt);
      }
      setError(clipActionErrorCopy(failure, "Could not generate repurposed content."));
      // The pieces may have been written even though the answer was lost.
      if (failureNeedsStateRefetch(failure)) void list.refetch();
    },
  });
  const generating = generate.isPending;
  const writing: readonly TextOutputType[] = generating ? generate.variables.types : [];
  const writingAll = writing.length > 1;
  const shownError = error ?? loadError;
  const written = assets.length > 0;

  if (!transcriptReady) return null;

  async function generateAll() {
    if (written) {
      const agreed = await confirm({
        title: "Write every format again?",
        description: "This replaces all the pieces below. To change only one, open it and choose Rewrite.",
        confirmLabel: "Regenerate",
      });
      if (!agreed) return;
    }
    generate.mutate({ types: [...ALL_TEXT_OUTPUT_TYPES] });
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
              {written ? "Regenerate" : "Generate assets"}
            </LockedButton>
          ) : (
            <Button
              size="sm"
              variant={written ? "subtle" : "solid"}
              onClick={() => void generateAll()}
              disabled={generating || loading || planRequirement !== null}
            >
              {writingAll ? <Spinner size="xs" /> : <Sparkles size={14} />}
              {writingAll ? "Generating…" : written ? "Regenerate" : "Generate assets"}
            </Button>
          )
        }
      />

      {canEdit ? <PlanLimitNotice message={planRequirement} upgrade={upgrade} /> : null}

      {shownError ? (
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
          <Text fontSize="13px">{shownError}</Text>
        </Flex>
      ) : null}

      {loading ? (
        <Grid templateColumns={FORMAT_COLUMNS} gap="4">
          {ALL_TEXT_OUTPUT_TYPES.map((type) => (
            <Skeleton key={type} variant="pulse" bg="bg.subtle" h="64" borderRadius="l3" />
          ))}
        </Grid>
      ) : null}

      {!loading && !written ? (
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
          {ALL_TEXT_OUTPUT_TYPES.map((type) => (
            <Tabs.Content key={type} value={type} pt="4" pb="0">
              <FormatPane
                type={type}
                asset={assets.find((asset) => asset.type === type)}
                writing={writing.includes(type)}
                busy={generating}
                canWrite={canEdit && planRequirement === null}
                rewriteOpen={rewriting === type}
                onRewriteOpen={(next) => setRewriting(next ? type : null)}
                onWrite={(note) => generate.mutate({ types: [type], ...(note ? { note } : {}) })}
              />
            </Tabs.Content>
          ))}
        </Tabs.Root>
      ) : null}
      {dialog}
    </Stack>
  );
}
