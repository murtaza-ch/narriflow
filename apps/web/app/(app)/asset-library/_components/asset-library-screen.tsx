"use client";

import { useMemo } from "react";
import { useApiRuntime, useWorkspaceScope } from "@/app/_components/api-provider";
import { AssetLibraryLoading } from "./asset-library-loading";
import { AssetLibraryView } from "./asset-library-view";

/** Waits for the admitted Workspace, then mounts the page for it; a Workspace switch mounts it afresh. */
export function AssetLibraryScreen() {
  const scope = useWorkspaceScope();
  const runtime = useApiRuntime();
  const api = useMemo(
    () => (scope ? { transport: runtime.transport, queryClient: runtime.queryClient, scope } : null),
    [runtime, scope],
  );
  if (!api) return <AssetLibraryLoading />;
  return <AssetLibraryView key={`${api.scope.userId}:${api.scope.workspaceId}`} api={api} />;
}
