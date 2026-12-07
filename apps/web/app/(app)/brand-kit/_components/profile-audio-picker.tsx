"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Flex, Input, Spinner, Stack, Text } from "@chakra-ui/react";
import { Check, Plus, Search, Upload } from "lucide-react";
import type { AudioAssetKindInput } from "@narriflow/validators";
import { Button } from "@narriflow/ui/components/button";
import { Dialog, Portal } from "@narriflow/ui/components/dialog";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { toaster } from "@narriflow/ui/components/toaster";
import { formatDuration } from "@/lib/format";
import { LockedButton } from "../../_components/upgrade";
import { LIBRARY_ACCEPT, LibraryUploadStatus, useLibraryUpload } from "./library-upload";
import { useAudioLibrary, useOwnAudio } from "./profile-audio-library";
import { useMembershipChange } from "./profile-membership";
import { PlayButton, useAudioPreview } from "./profile-audio-list";
import type { UploadLock } from "./upload-lock";

const KINDS = [
  { label: "Music", value: "music" },
  { label: "Sound effects", value: "sfx" },
];

/** Opens the audio library (the Workspace's own audio from the Asset Library, then the curated tracks) and attaches
 *  tracks to the profile. Uploading a file adds it to the Asset Library and, once it is ready, attaches it, so an empty
 *  library is never a dead end. `uploadLock` set: the plan can't upload, so Upload opens the upgrade instead. */
export function ProfileAudioPicker({
  profileId,
  attachedIds,
  nextPosition,
  label = "Add audio",
  uploadLock = null,
}: {
  profileId: string;
  attachedIds: string[];
  nextPosition: number;
  label?: string;
  uploadLock?: UploadLock | null;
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
                {open ? <AudioLibraryList profileId={profileId} attachedIds={attachedIds} nextPosition={nextPosition} uploadLock={uploadLock} onUploadingChange={setUploading} /> : null}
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
  uploadLock,
  onUploadingChange,
}: {
  profileId: string;
  attachedIds: string[];
  nextPosition: number;
  uploadLock: UploadLock | null;
  onUploadingChange: (uploading: boolean) => void;
}) {
  const [kind, setKind] = useState<AudioAssetKindInput>("music");
  const [search, setSearch] = useState("");
  const curated = useAudioLibrary(kind, search);
  const own = useOwnAudio(curated.query);
  const { busy, run, put } = useMembershipChange("Could not add the audio");
  const preview = useAudioPreview();
  const fileInput = useRef<HTMLInputElement>(null);
  const add = (id: string) => run(() => put(profileId, { kind: "audio", resourceId: id, position: nextPosition }));
  // The file lands in the Asset Library whatever happens; it joins this brand only while this picker is open for it.
  const upload = useLibraryUpload(`${profileId}:audio`, (asset) => {
    if (asset.kind !== "media" || asset.row.kind !== "audio") return;
    const title = asset.row.title;
    void add(asset.row.id).then((added) => {
      if (added) toaster.create({ type: "success", title: `Added ${title}` });
    });
  });
  const uploading = upload.busy;
  useEffect(() => onUploadingChange(uploading), [uploading, onUploadingChange]);
  const nothing = !curated.query && curated.assets.length === 0 && own.assets.length === 0;

  const row = (asset: { id: string; title: string; durationSec: number | null }, detail: ReactNode) => {
    const attached = attachedIds.includes(asset.id);
    return (
      <Flex key={asset.id} align="center" gap="3" py="2" px="2" borderRadius="l2" _hover={{ bg: "bg.soft" }}>
        <PlayButton id={asset.id} title={asset.title} preview={preview} />
        <Stack gap="0" flex="1" minW="0">
          <Text fontSize="13px" fontWeight="500" lineClamp={1}>{asset.title}</Text>
          {detail}
        </Stack>
        <Text textStyle="data" fontSize="12px" color="fg.timecode">{formatDuration(asset.durationSec ?? 0)}</Text>
        {attached ? (
          <Flex align="center" gap="1" h="8" px="2.5" fontSize="12px" fontWeight="500" color="accent.fg">
            <Check size={13} /> Added
          </Flex>
        ) : (
          <Button size="xs" variant="subtle" aria-label={`Add ${asset.title}`} disabled={busy} onClick={() => void add(asset.id)}>
            Add
          </Button>
        )}
      </Flex>
    );
  };

  const uploadLabel = `Upload ${kind === "music" ? "music" : "a sound"}`;
  return (
    <Stack gap="4">
      <Flex gap="3" align="center" justify="space-between" flexWrap="wrap">
        <SegmentedControl items={KINDS} value={kind} onValueChange={(value) => setKind(value as AudioAssetKindInput)} />
        {uploadLock ? (
          uploadLock.upgrade ? (
            <LockedButton size="sm" variant="subtle" prompt={uploadLock.upgrade}>
              <Upload size={13} /> {uploadLabel}
            </LockedButton>
          ) : null
        ) : (
          <>
            <Button size="sm" variant="subtle" disabled={uploading || busy} onClick={() => fileInput.current?.click()}>
              {uploading ? <Spinner size="xs" /> : <Upload size={13} />} {uploading ? "Uploading…" : uploadLabel}
            </Button>
            {/* A plain input: its file goes to the upload engine, tagged with the tab's kind. */}
            <input
              ref={fileInput}
              type="file"
              accept={LIBRARY_ACCEPT.audio}
              hidden
              tabIndex={-1}
              aria-hidden
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) upload.start([file], { section: "audio", audioKind: kind });
              }}
            />
          </>
        )}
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
        {upload.item ? (
          <Flex px="2" py="1">
            <LibraryUploadStatus upload={upload} />
          </Flex>
        ) : null}
        {/* Search narrows only the loaded pages of your audio, so its next page stays reachable whatever matched. */}
        {own.assets.length > 0 || own.hasMore ? (
          <>
            <GroupLabel>Your audio</GroupLabel>
            {own.assets.map((asset) => row(asset, null))}
            {own.hasMore ? (
              <Flex align="center" gap="3" px="2" flexWrap="wrap">
                <Button size="sm" variant="subtle" loading={own.loadingMore} onClick={own.loadMore}>Load more of yours</Button>
                {own.loadMoreError ? (
                  <Text fontSize="13px" color="fg.muted" role="alert">{own.loadMoreError}</Text>
                ) : curated.query && own.assets.length === 0 ? (
                  <Text fontSize="13px" color="fg.muted">Nothing matches in the audio loaded so far.</Text>
                ) : null}
              </Flex>
            ) : null}
          </>
        ) : own.error ? (
          <Flex align="center" gap="3"><Text fontSize="13px" color="fg.muted">{own.error}</Text><Button size="xs" variant="subtle" onClick={own.retry}>Retry</Button></Flex>
        ) : null}
        {curated.error ? (
          <Flex align="center" gap="3"><Text fontSize="13px" color="fg.muted">{curated.error}</Text><Button size="xs" variant="subtle" onClick={curated.retry}>Retry</Button></Flex>
        ) : curated.loading || own.loading ? (
          <Text fontSize="13px" color="fg.muted">Loading the audio library…</Text>
        ) : curated.assets.length === 0 ? (
          own.assets.length === 0 && !own.hasMore && !upload.item ? (
            <Text fontSize="13px" color="fg.muted">
              {nothing ? `Your ${kind === "music" ? "music" : "sound effects"} library is empty. Upload an MP3, WAV or M4A.` : "No matching audio."}
            </Text>
          ) : null
        ) : (
          <>
            {own.assets.length > 0 || own.hasMore ? <GroupLabel>{kind === "music" ? "Music library" : "Sound effects library"}</GroupLabel> : null}
            {curated.assets.map((asset) =>
              row(asset, asset.moodTags.length > 0 ? <Text fontSize="12px" color="fg.subtle" lineClamp={1}>{asset.moodTags.join(" · ")}</Text> : null),
            )}
          </>
        )}
        {curated.hasMore ? <Button size="sm" variant="subtle" alignSelf="flex-start" loading={curated.loadingMore} onClick={curated.loadMore}>Load more</Button> : null}
      </Stack>
    </Stack>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <Text px="2" pt="2" pb="1" fontSize="12px" fontWeight="500" color="fg.muted">
      {children}
    </Text>
  );
}
