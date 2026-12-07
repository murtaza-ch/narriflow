"use client";

/**
 * "My library" (plan §5.4): the Workspace's media in tabs, uploading through the app's upload engine, and per-file
 * actions that put a file on the clip. Uploading never adds to the clip; every action writes at once
 * (`bindLibraryActions`), so the panel stays open and nothing waits on a request.
 */

import { Box, Button, chakra, Flex, Grid, Stack, Text } from "@chakra-ui/react";
import type { WorkspaceScope } from "@narriflow/api-client";
import { assetLibraryQueries, invalidateAssetLibrary } from "@narriflow/api-client/asset-library";
import { ActionMenu, type ActionMenuItem } from "@narriflow/ui/components/menu";
import { PLAN_CATALOG } from "@narriflow/validators";
import { useInfiniteQuery } from "@tanstack/react-query";
import { AlertCircle, ExternalLink, Film, Image as ImageIcon, Music, Plus, Sparkles, SquarePlus } from "lucide-react";
import { type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { FeatureHero } from "@/app/(app)/_components/feature-hero";
import { CardScrollRoot } from "@/app/(app)/_shared/card-scroll-root";
import { IN_FLIGHT_PHASES, InFlightTile } from "@/app/(app)/asset-library/_components/library-grid";
import { useApiRuntime, useWorkspaceScope } from "@/app/_components/api-provider";
import { MediaTile, mediaTileLabel, TileFrame } from "@/lib/asset-library/media-tile";
import { useAssetUploads } from "@/lib/asset-upload/asset-upload-provider";
import { cancelLibraryDrag, pressLibraryTile, previewDrop } from "../library-drag";
import { LibraryDragChipLayer } from "../library-drag-layer";
import { useStudio } from "../studio-shell";
import { StudioLockGem } from "../studio-lock-gem";
import {
  LIBRARY_ACCEPT,
  LIBRARY_ACTION_LABEL,
  LIBRARY_PAGE_SIZE,
  LIBRARY_TABS,
  type LibraryAction,
  type LibraryActions,
  type LibraryEntitlements,
  type LibraryRow,
  type LibraryTab,
  libraryGate,
  libraryMenuActions,
  uploadSectionFor,
} from "./library-panel-model";
import { PANEL_PX, PanelTabs, softButtonProps } from "./panel-ui";
import { useLibraryActions } from "./use-library-actions";

/** How long a file that just arrived stays highlighted. */
const HIGHLIGHT_MS = 2_400;

const ACTION_ICON: Readonly<Record<LibraryAction, ReactNode>> = {
  timeline: <SquarePlus size={14} />,
  "main-track": <Film size={14} />,
  "sound-effect": <Sparkles size={14} />,
  manage: <ExternalLink size={14} />,
};

const VISUALLY_HIDDEN = {
  position: "absolute",
  width: 1,
  height: 1,
  margin: -1,
  padding: 0,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
  border: 0,
} as const;

export function LibraryPanel() {
  const scope = useWorkspaceScope();
  // The panel lives inside an admitted Workspace; until the scope is known there is nothing to list.
  if (!scope) return null;
  return <LibraryPanelBody scope={scope} />;
}

function LibraryPanelBody({ scope }: { scope: WorkspaceScope }) {
  const runtime = useApiRuntime();
  const { toolTarget, clearToolTarget, saveIssue } = useStudio("toolTarget", "clearToolTarget", "saveIssue");
  // Opened from another panel on a tab (Music → Audio): read once, on mount.
  const [opening] = useState(() => (toolTarget?.tool === "library" ? toolTarget : null));
  const [tab, setTab] = useState<LibraryTab>(opening?.tab ?? "all");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the target is read once, on mount.
  useEffect(() => {
    if (opening) clearToolTarget();
  }, []);

  const { actions, drop, readOnly, entitlements, openUpgrade } = useLibraryActions();
  const { uploads, addFiles, onReady } = useAssetUploads();

  const list = useInfiniteQuery({
    ...assetLibraryQueries({ transport: runtime.transport, scope }).media({ kind: tab, limit: LIBRARY_PAGE_SIZE }),
    // Files are added and deleted in other tabs too (the library page): read again on return.
    refetchOnWindowFocus: "always",
  });

  // A save refused because a file was deleted elsewhere: the list drops it too.
  const missingMedia = saveIssue?.kind === "missing-media";
  useEffect(() => {
    if (missingMedia) void invalidateAssetLibrary(runtime.queryClient, scope);
  }, [missingMedia, runtime.queryClient, scope]);

  // A file that just arrived (or was already there) is highlighted briefly.
  const [highlighted, setHighlighted] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onReady(
      (event) => {
        if (event.asset.kind !== "media") return;
        setHighlighted(event.asset.row.id);
        clearTimeout(timer);
        timer = setTimeout(() => setHighlighted(null), HIGHLIGHT_MS);
      },
      () => live,
    );
    return () => {
      live = false;
      clearTimeout(timer);
      stop();
    };
  }, [onReady]);

  const upload = (files: File[]) => {
    if (readOnly || files.length === 0) return;
    const gate = libraryGate("upload", null, entitlements);
    if (gate.kind === "upgrade") {
      openUpgrade(gate.prompt);
      return;
    }
    addFiles(files, { section: uploadSectionFor(tab) });
  };

  // Dragging a tile onto the timeline (ticket 23): read at the moment the press becomes a drag, and at the drop.
  const dragDeps = useRef({ readOnly, entitlements, openUpgrade, drop });
  dragDeps.current = { readOnly, entitlements, openUpgrade, drop };
  // The panel closing (another tool, another clip) ends a drag with nothing changed.
  useEffect(() => () => cancelLibraryDrag(), []);
  const pressTile = (event: ReactPointerEvent<HTMLElement>, row: LibraryRow) => {
    if (readOnly) return;
    pressLibraryTile(event.nativeEvent, event.currentTarget, {
      tile: row,
      begin: () => {
        const now = dragDeps.current;
        if (now.readOnly) return false;
        // Dragging is adding: without the upload entitlement it opens the prompt instead.
        const gate = libraryGate("timeline", row, now.entitlements);
        if (gate.kind === "upgrade") now.openUpgrade(gate.prompt);
        return gate.kind === "open";
      },
      preview: (target, document, clipBaseDurationSec) => previewDrop(target, row, document, { clipBaseDurationSec, entitlements: dragDeps.current.entitlements }),
      drop: (target) => dragDeps.current.drop(row, target),
    });
  };

  const [dragging, setDragging] = useState(false);
  const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
  const dropProps = {
    onDragOver: (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      // Always taken, so a file dropped here never opens in the tab; a read-only panel refuses it.
      event.preventDefault();
      event.dataTransfer.dropEffect = readOnly ? "none" : "copy";
      if (!readOnly) setDragging(true);
    },
    onDragLeave: (event: DragEvent) => {
      if (event.currentTarget === event.target) setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      setDragging(false);
      upload(Array.from(event.dataTransfer.files));
    },
  };

  const rows = list.data?.pages.flatMap((page) => page.items) ?? [];
  const inFlight = uploads.filter((item) => item.kind !== "font" && IN_FLIGHT_PHASES.has(item.phase) && (tab === "all" || item.kind === tab));
  const uploadLock = entitlements.uploads;
  const firstLoadFailed = list.isError && !list.data;
  const empty = !list.isPending && !firstLoadFailed && rows.length === 0 && inFlight.length === 0;

  return (
    <Flex direction="column" minH="100%" position="relative" data-library-panel="" {...dropProps}>
      <PanelTabs<LibraryTab> ariaLabel="Library files" items={LIBRARY_TABS} value={tab} onChange={setTab} />
      <Stack gap="4" px={PANEL_PX} pt="4" pb="5">
        {uploadLock?.tier && !readOnly ? (
          <Flex align="center" justify="space-between" gap="3" px="3" py="2.5" bg="studio.subtle" borderRadius="10px">
            <Text fontSize="12px" color="studio.fgMuted" lineHeight="1.45">
              Adding your own files needs {PLAN_CATALOG[uploadLock.tier].name}.
            </Text>
            <Button size="xs" {...softButtonProps} flexShrink={0} aria-haspopup="dialog" onClick={() => openUpgrade(uploadLock)}>
              Upgrade
              <StudioLockGem tier={uploadLock.tier} />
            </Button>
          </Flex>
        ) : null}

        {empty ? <FeatureHero compact title="Nothing here yet" points={["Upload images, videos and audio to use in this clip."]} visual={<EmptyLibraryVisual />} /> : null}

        {firstLoadFailed ? (
          <LoadFailure onRetry={() => void list.refetch()} />
        ) : (
          <Grid as="ul" listStyleType="none" m="0" p="0" templateColumns="repeat(2, minmax(0, 1fr))" columnGap="2.5" rowGap="3" minW="0" aria-busy={list.isPending}>
            {readOnly ? null : (
              <Cell>
                <UploadFilesTile accept={LIBRARY_ACCEPT[tab]} lock={uploadLock} onFiles={upload} onLocked={() => uploadLock && openUpgrade(uploadLock)} />
              </Cell>
            )}
            {inFlight.map((item) => (
              <Cell key={item.id}>
                <InFlightTile item={item} />
              </Cell>
            ))}
            {rows.map((row) => (
              <Cell key={row.id}>
                <LibraryTile row={row} highlighted={row.id === highlighted} readOnly={readOnly} actions={actions} entitlements={entitlements} onPress={pressTile} />
              </Cell>
            ))}
            {list.isPending ? <SkeletonTiles /> : null}
            {list.isFetchingNextPage ? <SkeletonTiles count={2} /> : null}
          </Grid>
        )}

        {list.isFetchNextPageError ? (
          <LoadFailure onRetry={() => void list.fetchNextPage()} />
        ) : list.hasNextPage && !list.isFetchingNextPage ? (
          <Sentinel onVisible={() => void list.fetchNextPage()} />
        ) : null}
      </Stack>

      <LibraryDragChipLayer />

      {dragging ? (
        <Flex
          position="absolute"
          inset="2"
          align="center"
          justify="center"
          bg="studio.accentSubtle"
          color="studio.accentFg"
          borderRadius="12px"
          fontSize="14px"
          fontWeight="500"
          pointerEvents="none"
          aria-hidden
        >
          Drop to upload
        </Flex>
      ) : null}
    </Flex>
  );
}

function Cell({ children }: { children: ReactNode }) {
  return (
    <Box as="li" minW="0">
      {children}
    </Box>
  );
}

/** The first tile: opens the picker (or the upgrade when the plan can't upload). */
function UploadFilesTile({ accept, lock, onFiles, onLocked }: { accept: string; lock: LibraryEntitlements["uploads"]; onFiles: (files: File[]) => void; onLocked: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <Box minW="0">
      <chakra.button
        type="button"
        display="block"
        w="full"
        p="0"
        border="none"
        bg="transparent"
        borderRadius="10px"
        cursor="pointer"
        aria-label={lock?.tier ? "Upload files (plan upgrade needed)" : "Upload files"}
        aria-haspopup={lock?.tier ? "dialog" : undefined}
        onClick={() => (lock?.tier ? onLocked() : input.current?.click())}
        _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" }}
        css={{ "&:hover [data-upload-frame]": { background: "var(--chakra-colors-studio-surface)" } }}
      >
        <TileFrame data-upload-frame="" bg="studio.subtle" borderRadius="10px">
          <Stack position="absolute" inset="0" align="center" justify="center" gap="1.5" color="studio.fgMuted">
            <Flex boxSize="7" borderRadius="full" bg="studio.raised" color="studio.fg" align="center" justify="center">
              <Plus size={15} aria-hidden />
            </Flex>
          </Stack>
        </TileFrame>
      </chakra.button>
      {/* A plain input: the picker is opened through this ref. */}
      <input
        ref={input}
        type="file"
        multiple
        accept={accept}
        tabIndex={-1}
        aria-hidden="true"
        data-library-upload-input=""
        style={VISUALLY_HIDDEN}
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          onFiles(files);
        }}
      />
      <Flex align="center" gap="1.5" mt="2" minH="7" fontSize="13px" fontWeight="500" color="studio.fg">
        Upload files
        {lock?.tier ? <StudioLockGem tier={lock.tier} /> : null}
      </Flex>
    </Box>
  );
}

/**
 * One library file. A click (or Enter) opens its menu; the panel stays open after an action. A mouse or pen press
 * that moves more than 6 px drags the file onto the timeline instead (`pressLibraryTile`); the menu stays the
 * keyboard and touch path.
 */
function LibraryTile({
  row,
  highlighted,
  readOnly,
  actions,
  entitlements,
  onPress,
}: {
  row: LibraryRow;
  highlighted: boolean;
  readOnly: boolean;
  actions: LibraryActions;
  entitlements: LibraryEntitlements;
  onPress: (event: ReactPointerEvent<HTMLElement>, row: LibraryRow) => void;
}) {
  const items: ActionMenuItem[] = libraryMenuActions(row, readOnly).map((action) => {
    const gate = libraryGate(action, row, entitlements);
    return {
      value: action,
      label: LIBRARY_ACTION_LABEL[action],
      icon: ACTION_ICON[action],
      hint: gate.kind === "upgrade" && gate.prompt.tier ? <StudioLockGem tier={gate.prompt.tier} /> : undefined,
      onSelect: () => void actions.run(action, row),
    };
  });
  return (
    <ActionMenu
      ariaLabel={`Actions for ${row.title}`}
      positioning={{ placement: "bottom-start" }}
      items={items}
      trigger={
        <chakra.button
          type="button"
          display="block"
          w="full"
          p="0"
          border="none"
          bg="transparent"
          textAlign="start"
          borderRadius="10px"
          cursor="pointer"
          data-library-tile={row.id}
          aria-label={mediaTileLabel(row)}
          onPointerDown={(event) => onPress(event, row)}
          // The tile is dragged by pointer events; the browser's own image drag never starts.
          onDragStart={(event) => event.preventDefault()}
          _focusVisible={{ outline: "2px solid", outlineColor: "studio.ring", outlineOffset: "2px" }}
          transition="filter 120ms ease"
          _hover={{ filter: "brightness(1.18)" }}
        >
          <MediaTile file={row} highlighted={highlighted} />
        </chakra.button>
      }
    />
  );
}

/** The empty hero's picture: a picture, a clip and a sound, tilted like the library's tiles. Decorative. */
function EmptyLibraryVisual() {
  const tile = { position: "absolute", display: "flex", alignItems: "center", justifyContent: "center", w: "72px", h: "44px", borderRadius: "8px", bg: "studio.raised", color: "studio.fgMuted" } as const;
  return (
    <Box position="absolute" inset="0">
      <Box {...tile} left="calc(50% - 116px)" top="30px" transform="rotate(-7deg)">
        <ImageIcon size={18} strokeWidth={1.6} />
      </Box>
      <Box {...tile} left="calc(50% - 36px)" top="18px" transform="rotate(2deg)">
        <Film size={18} strokeWidth={1.6} />
        <Text position="absolute" left="1.5" top="1.5" fontSize="9px" fontWeight="600" px="1" borderRadius="3px" bg="studio.scrim" color="white">
          0:42
        </Text>
      </Box>
      <Box {...tile} left="calc(50% + 44px)" top="34px" transform="rotate(8deg)">
        <Music size={18} strokeWidth={1.6} />
      </Box>
    </Box>
  );
}

function SkeletonTiles({ count = 6 }: { count?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <Cell key={index}>
          <Box aria-hidden="true" data-skeleton-tile="">
            <Box w="full" aspectRatio="16 / 9" borderRadius="10px" bg="studio.subtle" />
            <Box h="3" w="70%" mt="2.5" borderRadius="4px" bg="studio.subtle" />
          </Box>
        </Cell>
      ))}
    </>
  );
}

function LoadFailure({ onRetry }: { onRetry: () => void }) {
  return (
    <Flex role="alert" align="center" justify="space-between" gap="3" px="3" py="2.5" bg="studio.subtle" borderRadius="10px">
      <Flex align="center" gap="2" fontSize="13px" color="studio.fg" minW="0">
        <Box color="studio.danger" flexShrink={0}>
          <AlertCircle size={15} aria-hidden />
        </Box>
        <Text>Couldn&apos;t load your files</Text>
      </Flex>
      <Button size="xs" {...softButtonProps} flexShrink={0} onClick={onRetry}>
        Try again
      </Button>
    </Flex>
  );
}

/** Asks for the next page as the end of the list nears the panel's bottom. A plain element: its ref must attach. */
function Sentinel({ onVisible }: { onVisible: () => void }) {
  const root = useContext(CardScrollRoot);
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(onVisible);
  latest.current = onVisible;
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) latest.current();
    }, { root, rootMargin: "400px 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  return <div ref={ref} data-library-sentinel="" style={{ height: 1 }} />;
}
