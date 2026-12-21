"use client";

import { projectQueries, invalidateProject } from "@narriflow/api-client/projects";
import { liveRead, useWorkspaceProgress } from "@narriflow/api-client/progress";
import { useQuery } from "@tanstack/react-query";
import { skipToken } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { useApiRuntime } from "@/app/_components/api-provider";
import { useClipApi } from "@/lib/clip-media";
import type { ProjectFinishingView } from "./finishing-status";

/** A finishing run in these states still moves on its own. */
export const FINISHING_WORKING_STATES: ReadonlySet<string> = new Set(["waiting", "due", "running", "exporting"]);

/** What the page shows of a finishing run: when this changes, the page has fallen behind. */
export function finishingSignature(finishing: ProjectFinishingView): string {
  return [
    finishing.id,
    finishing.state,
    ...finishing.clips.map((clip) => `${clip.clipId}:${clip.exportId ?? ""}:${clip.exportStatus ?? ""}:${clip.copyWritten}`),
  ].join("|");
}

type FinishingAnswer = { finishing: ProjectFinishingView | null };

/**
 * Whether the live read still follows the run: the page's run until the
 * first answer, then the answer's. An answer with no run stops it.
 */
export function finishingInFlight(data: FinishingAnswer | undefined, shown: ProjectFinishingView): boolean {
  if (data === undefined) return FINISHING_WORKING_STATES.has(shown.state);
  return data.finishing !== null && FINISHING_WORKING_STATES.has(data.finishing.state);
}

/** What the answer shows, compared with the page's `finishingSignature`; `null` before the first answer. */
export function finishingAnswerSignature(data: FinishingAnswer | undefined): string | null {
  if (data === undefined) return null;
  return data.finishing ? finishingSignature(data.finishing) : "none";
}

/**
 * Finishing writes no Project events. Each step it saves sends a Workspace
 * `finishing` notice, which re-reads the Project while the page shows it
 * working. The small finishing read also repeats on the live-read cadence
 * while the run works, so a lost notice still shows within 90 s; only a
 * changed answer (including no run at all) refreshes the Project's reads, once.
 */
export function FinishingAutoRefresh({
  projectId,
  shown,
}: {
  projectId: string;
  /** The finishing state the page currently renders. */
  shown: ProjectFinishingView;
}) {
  const runtime = useApiRuntime();
  const api = useClipApi();
  const workspaceDown = useWorkspaceProgress(runtime, api?.scope ?? null);
  const options = api ? projectQueries.finishing(api.projects, api.scope, projectId) : null;
  const poll = useQuery({
    queryKey: options?.queryKey ?? ["nf", "projects", "finishing", "unavailable"],
    queryFn: options?.queryFn ?? skipToken,
    ...liveRead<FinishingAnswer>({
      inFlight: (data) => finishingInFlight(data, shown),
      down: workspaceDown,
    }),
  });

  const shownSignature = finishingSignature(shown);
  const answerSignature = finishingAnswerSignature(poll.data);
  const refreshedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!api || !answerSignature || answerSignature === shownSignature) return;
    if (refreshedFor.current === answerSignature) return;
    refreshedFor.current = answerSignature;
    void invalidateProject(api.queryClient, api.scope, projectId);
  }, [api, answerSignature, shownSignature, projectId]);
  return null;
}
