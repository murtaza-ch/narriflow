"use client";

import { useEffect, useRef, useState } from "react";
import { Box, Flex, Input, Spinner, Stack, Text, chakra } from "@chakra-ui/react";
import { AlertCircle, Check, Music2, Plus, Search, Upload } from "lucide-react";
import type { AudioAssetKindInput } from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { Dialog, Portal } from "@narriflow/ui/components/dialog";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { toaster } from "@narriflow/ui/components/toaster";
import { AUDIO_UPLOAD_ACCEPT, AUDIO_UPLOAD_MAX_MB, type AudioUploadProgress } from "@/lib/audio-upload";
import { formatDuration } from "@/lib/format";
import { useBrandApi } from "./brand-api";
import { useAudioLibrary, useAudioUpload } from "./profile-audio-library";
import { useMembershipChange } from "./profile-membership";
import { PlayButton, useAudioPreview } from "./profile-audio-list";

const KINDS = [
  { label: "Music", value: "music" },
  { label: "Sound effects", value: "sfx" },
];

/** Opens the audio library (curated and the owner's own tracks) and attaches tracks to the profile.
 *  Uploading a file adds it to the library and attaches it in one step, so an empty library is never a dead end. */
export function ProfileAudioPicker({
  profileId,
  attachedIds,
  nextPosition,
  label = "Add audio",
}: {
  profileId: string;
  attachedIds: string[];
  nextPosition: number;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  // The dialog stays open while a file uploads, so its progress and result stay in view.
  const [uploading, setUploading] = useState(false);
  return (
    <>
      <Button size="sm" variant="subtle" onClick={() => setOpen(true)}>
        <Plus size={14} /> {label}
      </Button>
      <Dialog.Root
        open={open}
        onOpenChange={(details) => setOpen(details.open)}
        closeOnEscape={!uploading}
        closeOnInteractOutside={!uploading}
        placement="center"
        size="lg"
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content maxW="xl">
              <Dialog.Header>
                <Dialog.Title>Add audio</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                {open ? <AudioLibraryList profileId={profileId} attachedIds={attachedIds} nextPosition={nextPosition} onUploadingChange={setUploading} /> : null}
              </Dialog.Body>
              <Dialog.Footer>
                <Button variant="subtle" disabled={uploading} onClick={() => setOpen(false)}>
                  {uploading ? "Uploading…" : "Done"}
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </>
  );
}

function AudioLibraryList({
  profileId,
  attachedIds,
  nextPosition,
  onUploadingChange,
}: {
  profileId: string;
  attachedIds: string[];
  nextPosition: number;
  onUploadingChange: (uploading: boolean) => void;
}) {
  const [kind, setKind] = useState<AudioAssetKindInput>("music");
  const [search, setSearch] = useState("");
  const { assets, loading, error, retry, hasMore, loadingMore, loadMore } = useAudioLibrary(kind, search);
  const uploadAudioFile = useAudioUpload();
  const { invalidate } = useBrandApi();
  const { busy, run, put } = useMembershipChange("Could not add the audio");
  const preview = useAudioPreview();
  const libraryEmpty = !search.trim() && assets.length === 0;
  const fileInput = useRef<HTMLInputElement>(null);
  // One upload at a time, shown as a row at the top of the list from the moment the file is picked until it is added.
  const [upload, setUpload] = useState<UploadState | null>(null);
  const uploading = upload !== null && upload.error === null;
  useEffect(() => onUploadingChange(uploading), [uploading, onUploadingChange]);
  /** Attaches an uploaded asset to the brand; a failure keeps the asset so Try again only attaches it, never uploads twice. */
  const attach = async (file: File, assetId: string) => {
    setUpload({ file, assetId, progress: { stage: "saving" }, error: null });
    const added = await run(() => put(profileId, { kind: "audio", resourceId: assetId, position: nextPosition }));
    if (!added) {
      setUpload({ file, assetId, progress: null, error: "It is in your library, but could not be added to this brand. Try again, or add it from the list." });
      return;
    }
    setUpload(null);
    toaster.create({ type: "success", title: `Added ${titleOf(file)}` });
  };
  const start = async (file: File) => {
    setUpload({ file, assetId: null, progress: null, error: null });
    let assetId: string;
    try {
      assetId = (await uploadAudioFile(file, kind, (progress) => setUpload((current) => (current?.file === file ? { ...current, progress } : current)))).id;
    } catch (error) {
      setUpload({ file, assetId: null, progress: null, error: error instanceof Error ? error.message : "The upload failed." });
      return;
    }
    // The library now holds the file whatever happens next, so its list is read again.
    void invalidate();
    await attach(file, assetId);
  };
  return (
    <Stack gap="4">
      <Flex gap="3" align="center" justify="space-between" flexWrap="wrap">
        <SegmentedControl items={KINDS} value={kind} onValueChange={(value) => setKind(value as AudioAssetKindInput)} />
        <Button size="sm" variant="subtle" disabled={uploading || busy} onClick={() => fileInput.current?.click()}>
          {uploading ? <Spinner size="xs" /> : <Upload size={13} />} {uploading ? "Uploading…" : `Upload ${kind === "music" ? "music" : "a sound"}`}
        </Button>
        <chakra.input
          ref={fileInput}
          type="file"
          accept={AUDIO_UPLOAD_ACCEPT}
          srOnly
          tabIndex={-1}
          aria-hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void start(file);
          }}
        />
      </Flex>
      <Flex align="center" gap="2" px="3" bg="bg.soft" borderRadius="control" color="fg.muted" _focusWithin={{ boxShadow: "inset 0 0 0 1px var(--chakra-colors-border-focus)" }}>
        <Search size={14} />
        <Input
          size="sm"
          aria-label="Search audio"
          placeholder="Search by title or mood"
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
          bg="transparent"
          px="0"
          _hover={{ bg: "transparent" }}
          _focus={{ borderColor: "transparent" }}
          _focusVisible={{ borderColor: "transparent" }}
        />
      </Flex>
      <Stack gap="1" minH="240px" maxH="360px" overflowY="auto" mx="-2" px="2">
        {upload ? (
          <UploadRow
            upload={upload}
            onRetry={() => void (upload.assetId ? attach(upload.file, upload.assetId) : start(upload.file))}
            onDismiss={() => setUpload(null)}
          />
        ) : null}
        {error ? (
          <Flex align="center" gap="3"><Text fontSize="13px" color="fg.muted">{error}</Text><Button size="xs" variant="subtle" onClick={retry}>Retry</Button></Flex>
        ) : loading ? (
          <Text fontSize="13px" color="fg.muted">Loading the audio library…</Text>
        ) : assets.length === 0 && !upload ? (
          <Text fontSize="13px" color="fg.muted">
            {libraryEmpty
              ? `Your ${kind === "music" ? "music" : "sound effects"} library is empty. Upload an MP3, WAV or M4A up to ${AUDIO_UPLOAD_MAX_MB}MB.`
              : "No matching audio."}
          </Text>
        ) : (
          assets.map((asset) => {
            const attached = attachedIds.includes(asset.id);
            return (
              <Flex key={asset.id} align="center" gap="3" py="2" px="2" borderRadius="l2" _hover={{ bg: "bg.soft" }}>
                <PlayButton id={asset.id} title={asset.title} preview={preview} />
                <Stack gap="0" flex="1" minW="0">
                  <Text fontSize="13px" fontWeight="500" lineClamp={1}>{asset.title}</Text>
                  {asset.moodTags.length > 0 ? <Text fontSize="12px" color="fg.subtle" lineClamp={1}>{asset.moodTags.join(" · ")}</Text> : null}
                </Stack>
                <Text textStyle="data" fontSize="12px" color="fg.timecode">{formatDuration(asset.durationSec)}</Text>
                {attached ? (
                  <Flex align="center" gap="1" h="8" px="2.5" fontSize="12px" fontWeight="500" color="accent.fg">
                    <Check size={13} /> Added
                  </Flex>
                ) : (
                  <Button
                    size="xs"
                    variant="subtle"
                    aria-label={`Add ${asset.title}`}
                    disabled={busy}
                    onClick={() => void run(() => put(profileId, { kind: "audio", resourceId: asset.id, position: nextPosition }))}
                  >
                    Add
                  </Button>
                )}
              </Flex>
            );
          })
        )}
        {hasMore ? <Button size="sm" variant="subtle" alignSelf="flex-start" loading={loadingMore} onClick={loadMore}>Load more</Button> : null}
      </Stack>
    </Stack>
  );
}

interface UploadState {
  file: File;
  /** The library asset once the file is uploaded; set, a retry only attaches it. */
  assetId: string | null;
  progress: AudioUploadProgress | null;
  /** Set when the upload failed; the row then offers to try again. */
  error: string | null;
}

const titleOf = (file: File) => file.name.replace(/\.[^.]+$/, "") || "the audio";

/** The file being uploaded, at the top of the list: its stage and a progress bar, or what went wrong. */
function UploadRow({ upload, onRetry, onDismiss }: { upload: UploadState; onRetry: () => void; onDismiss: () => void }) {
  const { progress, error } = upload;
  const fraction = progress?.stage === "uploading" ? progress.fraction : progress?.stage === "saving" ? 1 : 0;
  const status = error
    ? error
    : !progress || progress.stage === "reading"
      ? "Reading the file…"
      : progress.stage === "uploading"
        ? `Uploading · ${Math.round(progress.fraction * 100)}%`
        : "Adding to this brand…";
  return (
    <Flex align="center" gap="3" py="2" px="2" borderRadius="l2" bg="bg.soft" role="status" aria-live="polite">
      <Flex boxSize="9" flexShrink={0} align="center" justify="center" borderRadius="full" bg={error ? "red.subtle" : "accent.subtle"} color={error ? "red.fg" : "accent.fg"}>
        {error ? <AlertCircle size={16} /> : progress?.stage === "saving" ? <Spinner size="sm" /> : <Music2 size={16} />}
      </Flex>
      <Stack gap="1.5" flex="1" minW="0">
        <Text fontSize="13px" fontWeight="500" lineClamp={1}>{titleOf(upload.file)}</Text>
        {error ? null : (
          <Box h="1" borderRadius="full" bg="bg.emphasized" overflow="hidden" aria-hidden>
            <Box h="full" borderRadius="full" bg="accent.solid" transition="width 160ms ease" style={{ width: `${Math.max(4, fraction * 100)}%` }} />
          </Box>
        )}
        <Text fontSize="12px" color={error ? "red.fg" : "fg.muted"} lineClamp={2}>{status}</Text>
      </Stack>
      {error ? (
        <Flex gap="1.5" flexShrink={0}>
          <Button size="xs" variant="subtle" onClick={onRetry}>Try again</Button>
          <Button size="xs" variant="ghost" onClick={onDismiss}>Dismiss</Button>
        </Flex>
      ) : null}
    </Flex>
  );
}
