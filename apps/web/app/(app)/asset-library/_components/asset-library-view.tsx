"use client";

/**
 * The `/asset-library` page body for one Workspace (plan 5.1): storage meter, Fonts, Media, uploads in flight, and
 * the delete dialog. Mounted per Workspace, so a switch starts over with that Workspace's lists, meter, pinned rows
 * and uploads.
 */
import { Box, Flex, Heading, Stack } from "@chakra-ui/react";
import { isApiError } from "@narriflow/api-client";
import { toaster } from "@narriflow/ui/components/toaster";
import { planUpgradeHighlight } from "@narriflow/validators";
import { type QueryClient, type QueryKey, useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useAssetUploads } from "@/lib/asset-upload/asset-upload-provider";
import { checkFile } from "@/lib/asset-upload/file-check";
import { MAX_FILES_PER_CALL } from "@/lib/asset-upload/upload-engine";
import { MESSAGES, type UploadSection } from "@/lib/asset-upload/upload-messages";
import { useUpgrade } from "../../_components/upgrade";
import { DeleteDialog, type DeleteTarget } from "./delete-dialog";
import { FontLicenseDialog } from "./font-license-dialog";
import { FontsSection } from "./fonts-section";
import {
  type FontRow,
  type LibraryApi,
  libraryCalls,
  type MediaRow,
  type MediaTab,
  rowInTab,
  startDownload,
  tabFromParam,
  tabParam,
} from "./library-api";
import { IN_FLIGHT_PHASES, ListFailure } from "./library-grid";
import { LockedBanner, LockedEmptyHero } from "./library-heroes";
import { AssetLibraryBodyLoading } from "./asset-library-loading";
import { MediaSection } from "./media-section";
import { StorageMeter } from "./storage-meter";
import { tileMenuId } from "./tile-menu";

/** How long a file that just arrived stays highlighted. */
export const HIGHLIGHT_MS = 2_400;

const without = <T,>(set: ReadonlySet<T>, value: T): ReadonlySet<T> => {
  if (!set.has(value)) return set;
  const next = new Set(set);
  next.delete(value);
  return next;
};

function useHighlights() {
  const [highlighted, setHighlighted] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, []);
  const flash = useCallback((id: string) => {
    setHighlighted((prior) => (prior.has(id) ? prior : new Set([...prior, id])));
    const prior = timers.current.get(id);
    if (prior) clearTimeout(prior);
    timers.current.set(
      id,
      setTimeout(() => {
        timers.current.delete(id);
        setHighlighted((current) => without(current, id));
      }, HIGHLIGHT_MS),
    );
  }, []);
  return { highlighted, flash };
}

/**
 * How many times a query's data has been read from the server. It moves on every successful read, even when the
 * answer is unchanged, so a pin can tell whether a list was read after the pin was made.
 */
function useReadCount(queryClient: QueryClient, queryKey: QueryKey): number {
  const subscribe = useCallback((onChange: () => void) => queryClient.getQueryCache().subscribe(onChange), [queryClient]);
  return useSyncExternalStore(
    subscribe,
    () => queryClient.getQueryState(queryKey)?.dataUpdateCount ?? 0,
    () => 0,
  );
}

const isNotFound = (error: unknown) => isApiError(error) && error.code === "asset_library_asset_not_found";

/** A font that arrived here, and how many times the font list had been read when it did. */
interface FontPin {
  row: FontRow;
  readsBefore: number;
}

/** Rows shown in order: pinned first, then the loaded pages, each id once, minus files deleted here. */
function visibleRows<T extends { id: string }>(pinned: readonly T[], listed: readonly T[], removed: ReadonlySet<string>): T[] {
  const seen = new Set<string>();
  const rows: T[] = [];
  for (const row of [...pinned, ...listed]) {
    if (seen.has(row.id) || removed.has(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
  }
  return rows;
}

export function AssetLibraryView({ api }: { api: LibraryApi }) {
  const calls = useMemo(() => libraryCalls(api), [api]);
  const { uploads, addFiles, onReady } = useAssetUploads();
  const { openUpgrade } = useUpgrade();
  // The URL owns the tab: a click writes it, and back, forward or a link moves the tab with it.
  const urlTab = tabFromParam(useSearchParams()?.get("tab"));
  const [tab, setTab] = useState<MediaTab>(urlTab);
  const [seenUrlTab, setSeenUrlTab] = useState<MediaTab>(urlTab);
  if (urlTab !== seenUrlTab) {
    setSeenUrlTab(urlTab);
    setTab(urlTab);
  }

  const summary = useQuery(calls.summary());
  const fonts = useQuery(calls.fonts());
  const fontsQueryKey = useMemo(() => calls.fonts().queryKey, [calls]);
  const fontReads = useReadCount(api.queryClient, fontsQueryKey);
  const media = useInfiniteQuery(calls.media(tab));

  // Pins keep the order files arrived in; their rows come from the server whenever it has them.
  const [pinnedMedia, setPinnedMedia] = useState<MediaRow[]>([]);
  const [pinnedFonts, setPinnedFonts] = useState<FontPin[]>([]);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const { highlighted, flash } = useHighlights();
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  const [licenseFiles, setLicenseFiles] = useState<File[] | null>(null);

  // A finished upload or a duplicate: its row goes to the front of its grid and lights up, without loading pages to find it.
  useEffect(() => {
    let live = true;
    const stop = onReady(
      ({ asset }) => {
        if (asset.kind === "media") {
          setPinnedMedia((prior) => [asset.row, ...prior.filter((row) => row.id !== asset.row.id)]);
        } else {
          const readsBefore = api.queryClient.getQueryState(fontsQueryKey)?.dataUpdateCount ?? 0;
          setPinnedFonts((prior) => [{ row: asset.row, readsBefore }, ...prior.filter((pin) => pin.row.id !== asset.row.id)]);
        }
        setRemoved((prior) => without(prior, asset.row.id));
        flash(asset.row.id);
      },
      () => live,
    );
    return () => {
      live = false;
      stop();
    };
  }, [onReady, flash, api.queryClient, fontsQueryKey]);

  // Pinned media on a loaded page take that page's row (fresh thumbnail). Pins outside the loaded pages are read
  // one by one, and again whenever the library is read again; a file the server no longer has drops out.
  const listedMedia = useMemo(() => media.data?.pages.flatMap((page) => page.items) ?? [], [media.data]);
  const listedMediaById = new Map(listedMedia.map((row) => [row.id, row]));
  const unlistedPins = media.data ? pinnedMedia.filter((row) => rowInTab(row, tab) && !listedMediaById.has(row.id)) : [];
  const pinChecks = useQueries({
    queries: unlistedPins.map((row) => ({ ...calls.mediaItem(row), refetchOnMount: "always" as const, retry: false })),
  });
  const gone = new Set<string>();
  const checkedMedia = new Map<string, MediaRow>();
  unlistedPins.forEach((row, index) => {
    const check = pinChecks[index];
    if (check?.isError && isNotFound(check.error)) gone.add(row.id);
    else if (check?.data) checkedMedia.set(row.id, check.data);
  });
  const mediaPins = pinnedMedia
    .filter((row) => rowInTab(row, tab) && !gone.has(row.id))
    .map((row) => listedMediaById.get(row.id) ?? checkedMedia.get(row.id) ?? row);

  // The font list is complete: a pinned font missing from a list read after the pin was deleted elsewhere.
  const listedFonts = fonts.data?.fonts;
  const fontPins = pinnedFonts.flatMap(({ row, readsBefore }) => {
    const listed = listedFonts?.find((font) => font.id === row.id);
    if (listed) return [listed];
    if (listedFonts && fontReads > readsBefore) {
      gone.add(row.id);
      return [];
    }
    return [row];
  });

  const goneKey = [...gone].sort().join(",");
  useEffect(() => {
    if (!goneKey) return;
    const ids = new Set(goneKey.split(","));
    setPinnedMedia((prior) => prior.filter((row) => !ids.has(row.id)));
    setPinnedFonts((prior) => prior.filter((pin) => !ids.has(pin.row.id)));
  }, [goneKey]);

  // A file dropped outside the two sections does nothing; the browser must not open it in place of the page.
  useEffect(() => {
    const guard = (event: DragEvent) => {
      if (Array.from(event.dataTransfer?.types ?? []).includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);

  const chooseTab = (next: MediaTab) => {
    setTab(next);
    setSeenUrlTab(next);
    const url = new URL(window.location.href);
    const param = tabParam(next);
    if (param) url.searchParams.set("tab", param);
    else url.searchParams.delete("tab");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  };

  if (summary.isPending) return <AssetLibraryBodyLoading />;

  const header = (meter: ReactNode) => (
    <Flex
      as="header"
      direction={{ base: "column", sm: "row" }}
      align={{ base: "flex-start", sm: "center" }}
      justify="space-between"
      gap={{ base: "3", sm: "4" }}
      minW="0"
    >
      <Heading as="h1" textStyle="title" fontSize={{ base: "24px", md: "30px" }}>
        Asset library
      </Heading>
      {meter}
    </Flex>
  );

  const retryAll = () => {
    void summary.refetch();
    void fonts.refetch();
    void media.refetch();
  };

  // Without the summary nothing says what this person may do: show the lists' failure, never a blank page or a 0 meter.
  if (summary.isError) {
    return (
      <Stack gap="8" minW="0">
        {header(null)}
        <Section title="Fonts">
          <ListFailure onRetry={retryAll} />
        </Section>
        <Section title="Media">
          <ListFailure onRetry={retryAll} />
        </Section>
      </Stack>
    );
  }

  const { storage, requirement, canManage } = summary.data;
  const locked = requirement !== null;
  const canUpload = canManage && !locked;
  const requiredTier = requirement?.requiredTier ?? null;

  if (locked && summary.data.fonts.used === 0 && storage.usedBytes === 0) {
    return (
      <Stack gap="8" minW="0">
        {header(null)}
        <LockedEmptyHero tier={requiredTier} />
      </Stack>
    );
  }

  const handleFiles = (section: UploadSection, files: File[]) => {
    if (!canManage) {
      toaster.create({ type: "error", title: MESSAGES.noPermission.title, description: MESSAGES.noPermission.description });
      return;
    }
    if (locked) {
      if (requiredTier) {
        openUpgrade({ tier: requiredTier, headline: "Upgrade to add to your Asset library", highlight: planUpgradeHighlight(requiredTier, "brand.customFonts") });
      } else {
        toaster.create({ type: "error", title: "Uploads aren't available", description: requirement.message });
      }
      return;
    }
    if (section !== "font") {
      addFiles(files, { section });
      return;
    }
    // The engine's limit applies to the whole drop, before it is split around the licence question: the first 20
    // files, one notice. Then fonts ask for the licence first; anything that isn't a font goes straight to the engine,
    // which refuses it with the Fonts section's message.
    const batch = files.slice(0, MAX_FILES_PER_CALL);
    if (files.length > MAX_FILES_PER_CALL) toaster.create({ type: "info", ...MESSAGES.tooMany });
    const accepted = batch.filter((file) => checkFile(file, { section: "font" }).ok);
    const refused = batch.filter((file) => !accepted.includes(file));
    if (refused.length > 0) addFiles(refused, { section: "font" });
    if (accepted.length > 0) setLicenseFiles(accepted);
  };

  const download = async (url: () => Promise<{ url: string }>) => {
    try {
      startDownload((await url()).url);
    } catch {
      toaster.create({ type: "error", title: "Couldn't start the download", description: "Try again." });
    }
  };

  const deleted = (id: string) => {
    setRemoved((prior) => new Set([...prior, id]));
    setPinnedMedia((prior) => prior.filter((row) => row.id !== id));
    setPinnedFonts((prior) => prior.filter((pin) => pin.row.id !== id));
    setDeleting(null);
  };

  const fontRows = visibleRows(fontPins, listedFonts ?? [], removed);
  const mediaRows = visibleRows(mediaPins, listedMedia, removed);
  // Newest first, at the front of their grid.
  const inFlight = uploads.filter((item) => IN_FLIGHT_PHASES.has(item.phase)).reverse();
  const fontsInFlight = inFlight.filter((item) => item.kind === "font");
  // This page has no upload tray: progress and failures show on the cards, so an upload stays visible whatever tab is open.
  const mediaInFlight = inFlight.filter((item) => item.kind !== "font");
  const firstPageFailed = media.isError && !media.data;

  return (
    <Stack gap={{ base: "6", sm: "8" }} minW="0">
      {header(storage.limitBytes > 0 ? <StorageMeter usedBytes={storage.usedBytes} limitBytes={storage.limitBytes} fonts={summary.data.fonts} /> : null)}
      {locked ? <LockedBanner tier={requiredTier} /> : null}
      <FontsSection
        fonts={fontRows}
        status={fonts.isError && !fonts.data ? "error" : fonts.data ? "success" : "pending"}
        count={summary.data.fonts}
        inFlight={fontsInFlight}
        highlighted={highlighted}
        canUpload={canUpload}
        canDelete={canManage}
        fontAccess={calls.fontAccess}
        onFiles={(files) => handleFiles("font", files)}
        onRetry={() => void fonts.refetch()}
        onDownload={(font) => void download(() => calls.fontAccess(font.id))}
        onDelete={(font) => setDeleting({ kind: "font", font, triggerId: tileMenuId(font.id) })}
      />
      <MediaSection
        tab={tab}
        onTab={chooseTab}
        rows={mediaRows}
        status={firstPageFailed ? "error" : media.data ? "success" : "pending"}
        pageFailed={media.isFetchNextPageError}
        loadingMore={media.isFetchingNextPage}
        hasMore={media.hasNextPage}
        inFlight={mediaInFlight}
        highlighted={highlighted}
        canUpload={canUpload}
        canDelete={canManage}
        onFiles={(files) => handleFiles(tab === "all" ? "media" : tab, files)}
        onRetry={() => void media.refetch()}
        onLoadMore={() => void media.fetchNextPage()}
        onDownload={(row) => void download(() => calls.mediaDownload(row))}
        onDelete={(row) => setDeleting({ kind: "media", row, triggerId: tileMenuId(row.id) })}
      />
      {deleting ? (
        <DeleteDialog
          key={deleting.kind === "font" ? deleting.font.id : deleting.row.id}
          target={deleting}
          calls={calls}
          onClose={() => setDeleting(null)}
          onDeleted={deleted}
        />
      ) : null}
      {licenseFiles ? (
        <FontLicenseDialog
          files={licenseFiles}
          onCancel={() => setLicenseFiles(null)}
          onConfirm={() => {
            addFiles(licenseFiles, { section: "font", licenseConfirmed: true });
            setLicenseFiles(null);
          }}
        />
      ) : null}
    </Stack>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box as="section" aria-label={title}>
      <Heading as="h2" fontSize="17px" fontWeight="550" letterSpacing="-0.01em" color="fg" mb="4">
        {title}
      </Heading>
      {children}
    </Box>
  );
}
