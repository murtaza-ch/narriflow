"use client";

import { Box, chakra, Flex, Stack, Text } from "@chakra-ui/react";
import { useEffect, useRef, useState } from "react";
import { MediaTile } from "@/lib/asset-library/media-tile";
import { ASSET_LIBRARY_GIF_MAX_BYTES, ASSET_LIBRARY_MEDIA_MAX_BYTES, ASSET_LIBRARY_SVG_MAX_BYTES } from "@narriflow/validators";
import type { UploadItem } from "@/lib/asset-upload/upload-engine";
import { formatBytes } from "@/lib/asset-upload/upload-messages";
import { DropSection } from "./drop-section";
import { MEDIA_TABS, type MediaRow, type MediaTab } from "./library-api";
import { Cell, InFlightTile, LibraryGrid, ListFailure, SkeletonTiles, type UploadHelp, UploadTile } from "./library-grid";
import { EMPTY_COPY, EmptyHero } from "./library-heroes";
import { TileMenu } from "./tile-menu";

const IMAGE_ACCEPT = ".png,.jpg,.jpeg,.webp,.svg,.gif,image/png,image/jpeg,image/webp,image/svg+xml,image/gif";
const VIDEO_ACCEPT = ".mp4,.mov,video/mp4,video/quicktime";
const AUDIO_ACCEPT = ".mp3,.wav,.m4a,audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a";

/** The picker's `accept` for each tab; Images takes SVG and GIF too. */
export const MEDIA_ACCEPT: Readonly<Record<MediaTab, string>> = {
  all: `${IMAGE_ACCEPT},${VIDEO_ACCEPT},${AUDIO_ACCEPT}`,
  image: IMAGE_ACCEPT,
  video: VIDEO_ACCEPT,
  audio: AUDIO_ACCEPT,
};

export const MEDIA_UPLOAD_LABEL: Readonly<Record<MediaTab, string>> = {
  all: "Upload media",
  image: "Upload image",
  video: "Upload video",
  audio: "Upload audio",
};

export const MEDIA_HELP = "PNG, JPG, WebP, SVG, GIF, MP4, MOV, MP3, WAV or M4A. Up to 2 GB each (GIF 50 MB, SVG 10 MB).";

const IMAGE_ROW = { kind: "image", formats: ["PNG", "JPG", "WebP", "SVG", "GIF"] } as const;
const VIDEO_ROW = { kind: "video", formats: ["MP4", "MOV"] } as const;
const AUDIO_ROW = { kind: "audio", formats: ["MP3", "WAV", "M4A"] } as const;
const EACH = { before: "Up to", value: formatBytes(ASSET_LIBRARY_MEDIA_MAX_BYTES), after: "each" };
const IMAGE_LIMITS = [EACH, { before: "GIF", value: formatBytes(ASSET_LIBRARY_GIF_MAX_BYTES) }, { before: "SVG", value: formatBytes(ASSET_LIBRARY_SVG_MAX_BYTES) }];

/** The upload card's tooltip on each tab: only the kinds that tab takes. */
export const MEDIA_HELP_DETAILS: Readonly<Record<MediaTab, UploadHelp>> = {
  all: { rows: [IMAGE_ROW, VIDEO_ROW, AUDIO_ROW], limits: IMAGE_LIMITS },
  image: { rows: [IMAGE_ROW], limits: IMAGE_LIMITS },
  video: { rows: [VIDEO_ROW], limits: [EACH] },
  audio: { rows: [AUDIO_ROW], limits: [EACH] },
};

/** How far below the viewport the next page starts loading. */
const SENTINEL_MARGIN = "800px";

function MediaTabs({ tab, onTab }: { tab: MediaTab; onTab: (tab: MediaTab) => void }) {
  return (
    <Flex
      role="tablist"
      aria-label="Media type"
      gap={{ base: "4", sm: "6" }}
      overflowX="auto"
      css={{ scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" } }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        const index = MEDIA_TABS.findIndex((entry) => entry.value === tab);
        const next = MEDIA_TABS[(index + (event.key === "ArrowRight" ? 1 : MEDIA_TABS.length - 1)) % MEDIA_TABS.length]!;
        event.preventDefault();
        onTab(next.value);
        (event.currentTarget.querySelector(`[data-tab="${next.value}"]`) as HTMLElement | null)?.focus();
      }}
    >
      {MEDIA_TABS.map((entry) => {
        const selected = entry.value === tab;
        return (
          <chakra.button
            key={entry.value}
            type="button"
            role="tab"
            data-tab={entry.value}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            position="relative"
            py="2"
            fontSize="14px"
            fontWeight="500"
            whiteSpace="nowrap"
            cursor="pointer"
            color={selected ? "accent.fg" : "fg.muted"}
            transition="color 120ms ease"
            _hover={{ color: selected ? "accent.fg" : "fg" }}
            _focusVisible={{ outline: "2px solid", outlineColor: "accent.focusRing", outlineOffset: "2px", borderRadius: "4px" }}
            onClick={() => onTab(entry.value)}
          >
            {entry.label}
            {selected ? <Box position="absolute" left="0" right="0" bottom="0" h="2px" borderRadius="full" bg="accent.solid" /> : null}
          </chakra.button>
        );
      })}
    </Flex>
  );
}

export function MediaSection({
  tab,
  onTab,
  rows,
  status,
  pageFailed,
  loadingMore,
  hasMore,
  inFlight,
  highlighted,
  canUpload,
  canDelete,
  onFiles,
  onRetry,
  onLoadMore,
  onDownload,
  onDelete,
}: {
  tab: MediaTab;
  onTab: (tab: MediaTab) => void;
  rows: readonly MediaRow[];
  /** The first page. */
  status: "pending" | "error" | "success";
  /** A later page failed. */
  pageFailed: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  inFlight: readonly UploadItem[];
  highlighted: ReadonlySet<string>;
  canUpload: boolean;
  canDelete: boolean;
  onFiles: (files: File[]) => void;
  onRetry: () => void;
  onLoadMore: () => void;
  onDownload: (row: MediaRow) => void;
  onDelete: (row: MediaRow) => void;
}) {
  // A callback ref: the observer starts once the sentinel exists and the list wants more.
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null);
  const loadMore = useRef(onLoadMore);
  loadMore.current = onLoadMore;
  const watching = status === "success" && hasMore && !loadingMore && !pageFailed;

  useEffect(() => {
    const node = sentinel;
    if (!watching || !node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMore.current();
    }, { rootMargin: `0px 0px ${SENTINEL_MARGIN} 0px` });
    observer.observe(node);
    return () => observer.disconnect();
  }, [watching, sentinel]);

  const empty = status === "success" && rows.length === 0 && inFlight.length === 0;
  const failed = status === "error" || pageFailed;
  return (
    <DropSection label="Media" tint={canUpload} onFiles={onFiles}>
      <Stack gap="3">
        <Text as="h2" fontSize="17px" fontWeight="550" letterSpacing="-0.01em" color="fg">
          Media
        </Text>
        <MediaTabs tab={tab} onTab={onTab} />
        <Stack gap="4" role="tabpanel" aria-label={MEDIA_TABS.find((entry) => entry.value === tab)?.label} pt="1">
          {empty ? <EmptyHero copy={EMPTY_COPY[tab]} /> : null}
          <LibraryGrid aria-label="Media">
            {canUpload ? (
              <Cell>
                <UploadTile label={MEDIA_UPLOAD_LABEL[tab]} help={MEDIA_HELP} details={MEDIA_HELP_DETAILS[tab]} accept={MEDIA_ACCEPT[tab]} onFiles={onFiles} />
              </Cell>
            ) : null}
            {inFlight.map((item) => (
              <Cell key={item.id}>
                <InFlightTile item={item} />
              </Cell>
            ))}
            {rows.map((row) => (
              <Cell key={row.id}>
                <MediaTile
                  file={row}
                  highlighted={highlighted.has(row.id)}
                  menu={<TileMenu id={row.id} name={row.title} canDelete={canDelete} onDownload={() => onDownload(row)} onDelete={() => onDelete(row)} />}
                />
              </Cell>
            ))}
            {!failed && (status === "pending" || loadingMore) ? <SkeletonTiles /> : null}
          </LibraryGrid>
          {failed ? <ListFailure onRetry={status === "error" ? onRetry : onLoadMore} /> : null}
          <div ref={setSentinel} style={{ height: 1 }} aria-hidden="true" />
        </Stack>
      </Stack>
    </DropSection>
  );
}
