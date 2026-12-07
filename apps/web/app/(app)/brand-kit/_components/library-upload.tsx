"use client";

import { Flex, Stack, Text, chakra } from "@chakra-ui/react";
import type { AudioAssetKindInput } from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { Spinner } from "@narriflow/ui/components/spinner";
import { Gem } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAssetUploads } from "@/lib/asset-upload/asset-upload-provider";
import type { ReadyEvent, UploadedAsset, UploadItem, UploadPhase } from "@/lib/asset-upload/upload-engine";
import type { UploadMessage, UploadSection } from "@/lib/asset-upload/upload-messages";
import { uploadStateText } from "@/lib/asset-upload/upload-tray";

/** What each brand kit picker accepts; the engine checks every file again before anything is sent. */
export const LIBRARY_ACCEPT = {
  font: ".ttf,.otf,.woff2,font/ttf,font/otf,font/woff2",
  image: ".png,.jpg,.jpeg,.webp,.svg,.gif,image/png,image/jpeg,image/webp,image/svg+xml,image/gif",
  video: ".mp4,.mov,video/mp4,video/quicktime",
  audio: ".mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a",
} as const;

const ACTIVE: ReadonlySet<UploadPhase> = new Set(["preparing", "uploading", "checking"]);

export interface LibraryUpload {
  /** The file this slot or dialog started, as the engine and the tray see it; null when there is none (or it left the tray). */
  item: UploadItem | null;
  /** True while the file is preparing, uploading or being checked. */
  busy: boolean;
  /** Hands files to the upload engine for this slot and answers their task ids; empty when the engine refused them all (each refusal is toasted). */
  start(files: Iterable<File>, options: { section: UploadSection; audioKind?: AudioAssetKindInput; licenseConfirmed?: boolean }): readonly string[];
  retry(): void;
  /** Forgets the slot's file here and in the tray. */
  dismiss(): void;
}

/**
 * One brand kit slot or dialog's upload through the Asset Library engine (plan 5.3). Every file lands in the library
 * whatever happens here. `onReady` runs once the file is ready (or was already in the library), only while this
 * component is still mounted and still shows the `target` the file was picked for, without having left it since: a
 * file that finishes after its dialog closed, after the screen moved to another kit or Workspace, or after the slot
 * went to another target and back (Image, Video, Image), is never applied anywhere. Its `isCurrent` answers the same
 * question later, for a handler that awaits before it applies the file.
 */
export function useLibraryUpload(
  target: string,
  onReady: (asset: UploadedAsset, event: ReadyEvent, isCurrent: () => boolean) => void,
): LibraryUpload {
  const uploads = useAssetUploads();
  // The task is tied to the target generation it started in, so a slot that moved to another target shows no file.
  const [task, setTask] = useState<{ id: string; generation: number } | null>(null);
  const live = useRef({ mounted: false, target, generation: 0, onReady, pending: new Map<string, number>() });
  // Every change of target starts a new generation, so a round trip back to an earlier target is not the same one.
  if (live.current.target !== target) {
    live.current.target = target;
    live.current.generation += 1;
  }
  live.current.onReady = onReady;
  const subscribe = uploads.onReady;

  useEffect(() => {
    const state = live.current;
    state.mounted = true;
    const stop = subscribe(
      (event) => {
        const startedIn = state.pending.get(event.taskId);
        if (startedIn === undefined) return;
        state.pending.delete(event.taskId);
        const isCurrent = () => state.mounted && state.generation === startedIn;
        if (isCurrent()) state.onReady(event.asset, event, isCurrent);
      },
      () => state.mounted,
    );
    return () => {
      state.mounted = false;
      stop();
    };
  }, [subscribe]);

  const taskId = task && task.generation === live.current.generation ? task.id : null;
  const item = taskId ? (uploads.uploads.find((entry) => entry.id === taskId) ?? null) : null;
  const { addFiles, retry, dismiss } = uploads;
  const start = useCallback<LibraryUpload["start"]>(
    (files, options) => {
      const ids = addFiles(files, options);
      for (const id of ids) live.current.pending.set(id, live.current.generation);
      setTask(ids[0] ? { id: ids[0], generation: live.current.generation } : null);
      return ids;
    },
    [addFiles],
  );
  return {
    item,
    busy: item !== null && ACTIVE.has(item.phase),
    start,
    retry: () => {
      if (!item) return;
      live.current.pending.set(item.id, live.current.generation);
      retry(item.id);
    },
    dismiss: () => {
      if (item) dismiss(item.id);
      setTask(null);
    },
  };
}

/**
 * The slot's file in words under the slot: progress while it moves, the engine's own message when it failed or was
 * refused (with Upgrade when a bigger plan takes it), nothing once it is ready or gone.
 */
export function LibraryUploadStatus({ upload }: { upload: LibraryUpload }) {
  const { item } = upload;
  if (!item || item.phase === "ready" || item.phase === "duplicate") return null;
  if (item.phase === "failed" && item.message) {
    return <UploadMessageNotice message={item.message} onDismiss={upload.dismiss} onRetry={item.canRetry ? upload.retry : undefined} />;
  }
  return (
    <Flex align="center" gap="2" fontSize="12.5px" color="fg.muted" role="status" aria-live="polite" minW="0">
      {item.phase === "stalled" ? null : <Spinner size="xs" />}
      <Text as="span" truncate>
        {item.name}
      </Text>
      <Text as="span" flexShrink={0} fontVariantNumeric="tabular-nums">
        · {uploadStateText(item)}
      </Text>
    </Flex>
  );
}

const linkAction = {
  fontWeight: "600",
  textDecoration: "underline",
  textDecorationColor: "transparent",
  textUnderlineOffset: "3px",
  transition: "text-decoration-color 120ms ease",
  _hover: { textDecorationColor: "currentColor" },
} as const;

/** One upload message (plan 5.2) on a soft fill: its title, what to do, and Upgrade when a bigger plan is the way. */
export function UploadMessageNotice({
  message,
  onUpgrade,
  onRetry,
  onDismiss,
}: {
  message: UploadMessage;
  onUpgrade?: () => void;
  onRetry?: () => void;
  onDismiss?: () => void;
}) {
  const { openUpgrade } = useAssetUploads();
  const upgradeTier = message.upgradeTier;
  const upgrade = onUpgrade ?? (upgradeTier ? () => openUpgrade(upgradeTier) : undefined);
  return (
    <Flex align="flex-start" columnGap="3" rowGap="1.5" flexWrap="wrap" px="3" py="2.5" borderRadius="l2" bg="bg.soft" role="alert" minW="0">
      {/* In a narrow slot the actions wrap under the words rather than squeezing them. */}
      <Stack gap="0.5" flex="1 1 12rem" minW="0">
        <Text fontSize="13px" fontWeight="500">
          {message.title}
        </Text>
        <Text fontSize="12.5px" color="fg.muted">
          {message.description}
        </Text>
      </Stack>
      <Flex gap="3" flexShrink={0} align="center" fontSize="12.5px" mt="0.5">
        {upgrade && upgradeTier ? (
          <chakra.button type="button" aria-haspopup="dialog" color="upgrade.fg" display="inline-flex" alignItems="center" gap="1" onClick={upgrade} {...linkAction}>
            <Gem size={12} aria-hidden />
            Upgrade
          </chakra.button>
        ) : null}
        {onRetry ? (
          <Button size="xs" variant="subtle" onClick={onRetry}>
            Try again
          </Button>
        ) : null}
        {onDismiss ? (
          <chakra.button type="button" color="fg.muted" onClick={onDismiss} {...linkAction}>
            Dismiss
          </chakra.button>
        ) : null}
      </Flex>
    </Flex>
  );
}
