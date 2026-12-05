"use client";

import { useEffect, useRef } from "react";
import { useProgressStream } from "@narriflow/api-client/progress";
import { useApiRuntime, useWorkspaceScope } from "@/app/_components/api-provider";
import { useDocumentVisible } from "@/lib/use-document-visible";
import { settlesLayoutEvidence } from "./layout-evidence-settle";

/**
 * Calls `refresh` once per burst of settled renders, on the Project's shared progress stream (no transport of its
 * own). A replayed history arrives as one burst, so opening the Studio costs at most one extra read. A hidden tab
 * keeps no socket; coming back replays the history, which catches up on renders that settled meanwhile.
 */
export function useLayoutEvidenceRefresh(projectId: string, refresh: () => void): void {
  const runtime = useApiRuntime();
  const scope = useWorkspaceScope();
  const visible = useDocumentVisible();
  const latest = useRef(refresh);
  latest.current = refresh;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  useProgressStream(runtime, scope, projectId, {
    enabled: visible,
    onEvent: (event) => {
      if (!settlesLayoutEvidence(event) || timer.current !== null) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        latest.current();
      }, 0);
    },
  });
}
