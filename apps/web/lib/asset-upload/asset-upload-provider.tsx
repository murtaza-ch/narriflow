"use client";

/**
 * The app-wide upload engine (plan 5.3). Mounted once in the app shell, above
 * every page, so uploads keep going while the person moves around the app and
 * into or out of the Studio. Screens add files with `addFiles` and learn about
 * finished ones through `onReady`; the tray lists them.
 */
import { useAuth } from "@clerk/nextjs";
import type { ApiRuntime, WorkspaceScope } from "@narriflow/api-client";
import { assetLibraryMutations, assetLibraryQueries, invalidateAssetLibrary } from "@narriflow/api-client/asset-library";
import { brandQueries } from "@narriflow/api-client/brand";
import { toaster } from "@narriflow/ui/components/toaster";
import { planUpgradeHighlight, type PricingTier } from "@narriflow/validators";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useUpgrade } from "@/app/(app)/_components/upgrade";
import { useApiRuntime, useWorkspaceScope } from "@/app/_components/api-provider";
import { createCancelUpload } from "./cancel-upload";
import {
  type AddFilesOptions,
  type LibraryFontRow,
  type ReadyListener,
  type UploadApi,
  UploadEngine,
  type UploadItem,
} from "./upload-engine";

export interface AssetUploadContextValue {
  /** Files of the current Workspace, oldest first. */
  uploads: readonly UploadItem[];
  /** Checks and queues files for the current Workspace. Answers the new task ids (refused files get a toast and no id). */
  addFiles(files: Iterable<File>, options: AddFilesOptions): string[];
  cancel(id: string): void;
  retry(id: string): void;
  checkAgain(id: string): void;
  dismiss(id: string): void;
  /**
   * Runs `listener` for each file of the current Workspace that becomes ready or turns out to be in the library
   * already, while `isCurrent()` holds (pass one tied to the slot or dialog the file is for).
   */
  onReady(listener: ReadyListener, isCurrent?: () => boolean): () => void;
  /** Opens the upgrade prompt for a refusal that names a plan. */
  openUpgrade(tier: PricingTier): void;
}

const NO_UPLOADS: readonly UploadItem[] = [];
const noop = () => {};
const readNothing = () => NO_UPLOADS;

export const AssetUploadContext = createContext<AssetUploadContextValue>({
  uploads: NO_UPLOADS,
  addFiles: () => [],
  cancel: noop,
  retry: noop,
  checkAgain: noop,
  dismiss: noop,
  onReady: () => noop,
  openUpgrade: noop,
});

export function useAssetUploads(): AssetUploadContextValue {
  return useContext(AssetUploadContext);
}

interface Latest {
  getToken: ReturnType<typeof useAuth>["getToken"];
  upgrade: ReturnType<typeof useUpgrade>;
  scope: WorkspaceScope | null;
}

export function AssetUploadProvider({ children }: { children: ReactNode }) {
  const runtime = useApiRuntime();
  const scope = useWorkspaceScope();
  const { getToken } = useAuth();
  const upgrade = useUpgrade();

  // Latest-value ref: the engine lives for the shell's lifetime and must see the current values.
  const latest = useRef<Latest>({ getToken, upgrade, scope });
  latest.current = { getToken, upgrade, scope };

  // One engine for the shell's lifetime. `stop` on unmount (sign-out) aborts everything and silences it; a remount
  // (Strict Mode) starts it again. Listeners register on it at any time, even before its effect has run.
  const [engine] = useState(() => createEngine(runtime, latest));

  useEffect(() => {
    engine.start();
    const unsubscribe = runtime.scope.subscribe((snapshot) => engine.setScope(snapshot));
    return () => {
      unsubscribe();
      engine.stop();
    };
  }, [engine, runtime]);

  const all = useSyncExternalStore(engine.subscribe, engine.getSnapshot, readNothing);
  const uploads = useMemo(
    () =>
      scope ? all.filter((item) => item.scope.userId === scope.userId && item.scope.workspaceId === scope.workspaceId) : NO_UPLOADS,
    [all, scope],
  );

  const addFiles = useCallback(
    (files: Iterable<File>, options: AddFilesOptions) => {
      const current = latest.current.scope;
      return current ? engine.addFiles(files, options, current) : [];
    },
    [engine],
  );

  const onReady = useCallback(
    (listener: ReadyListener, isCurrent?: () => boolean) => {
      const current = latest.current.scope;
      return current ? engine.onReady(listener, current, isCurrent) : noop;
    },
    [engine],
  );

  const value = useMemo<AssetUploadContextValue>(
    () => ({
      uploads,
      addFiles,
      cancel: (id) => engine.cancel(id),
      retry: (id) => engine.retry(id),
      checkAgain: (id) => engine.checkAgain(id),
      dismiss: (id) => engine.dismiss(id),
      onReady,
      openUpgrade: (tier) => openUpgradeFor(latest.current.upgrade.openUpgrade, tier),
    }),
    [uploads, addFiles, engine, onReady],
  );

  return <AssetUploadContext.Provider value={value}>{children}</AssetUploadContext.Provider>;
}

function createEngine(runtime: ApiRuntime, latest: { readonly current: Latest }): UploadEngine {
  const { queryClient, transport } = runtime;
  const mutationsFor = (bound: WorkspaceScope) => assetLibraryMutations({ transport, scope: bound, queryClient });
  const apiFor = (bound: WorkspaceScope): UploadApi => {
    const api = { transport, scope: bound };
    const mutations = mutationsFor(bound);
    return {
      offer: mutations.offerUpload,
      complete: mutations.completeUpload,
      job: (jobId) => queryClient.fetchQuery(brandQueries(api).validationJob(jobId)),
      media: (ref) => queryClient.fetchQuery(assetLibraryQueries(api).mediaItem(ref)),
      font: async (id) => {
        const { fonts } = await queryClient.fetchQuery({ ...brandQueries(api).fonts(), staleTime: 0 });
        const font = (fonts as LibraryFontRow[]).find((entry) => entry.id === id);
        if (!font) throw new Error("The new font is not in the font list");
        return font;
      },
      invalidate: (options) => invalidateAssetLibrary(queryClient, bound, options),
    };
  };

  return new UploadEngine({
    api: apiFor,
    currentScope: () => runtime.scope.snapshot(),
    cancelUpload: createCancelUpload({
      scope: runtime.scope,
      baseUrl: transport.baseUrl,
      cancelCurrent: (bound, uploadId) => mutationsFor(bound).cancelUpload(uploadId),
      getToken: () => latest.current.getToken(),
    }),
    notify: (toast) => toaster.create(toast),
    onUpgrade: (tier) => openUpgradeFor(latest.current.upgrade.openUpgrade, tier),
    currentTier: () => latest.current.upgrade.currentTier,
    leaveTarget: typeof window === "undefined" ? null : window,
    createId: () => crypto.randomUUID(),
  });
}

function openUpgradeFor(openUpgrade: ReturnType<typeof useUpgrade>["openUpgrade"], tier: PricingTier): void {
  openUpgrade({
    tier,
    headline: "Upgrade to add more to your Asset library",
    highlight: planUpgradeHighlight(tier, "brand.customFonts"),
  });
}
