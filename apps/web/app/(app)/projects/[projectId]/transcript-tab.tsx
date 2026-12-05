"use client";

import type { ReactNode } from "react";
import { describeApiFailure } from "@narriflow/api-client";
import type { WorkspaceScope } from "@narriflow/api-client/core";
import { type ProjectsClient, projectQueries } from "@narriflow/api-client/projects";
import { Button } from "@narriflow/ui/components/button";
import { EmptyState } from "@narriflow/ui/components/empty-state";
import type { TranscriptSnapshot } from "@narriflow/validators";
import { useQuery } from "@tanstack/react-query";
import { TranscriptPanel } from "./transcript-panel";

/** What the Project detail reports about its transcript; it changes whenever the words do. */
export interface TranscriptRevision {
	status: string;
	completedAt: string | null;
}

/**
 * The transcript tab reads the full transcript on its own, keyed by the
 * revision the Project detail reports. Progress refetches of the detail carry
 * only the status, so the words are fetched once per transcription.
 */
export function TranscriptTab({
	api,
	projectId,
	status,
	fallback,
}: {
	api: { projects: ProjectsClient; scope: WorkspaceScope };
	projectId: string;
	status: TranscriptRevision | null;
	fallback: ReactNode;
}) {
	const query = useQuery({
		...projectQueries.transcript(api.projects, api.scope, projectId, status ?? { status: "none", completedAt: null }),
		enabled: status !== null,
	});

	if (!status) return <TranscriptPanel projectId={projectId} transcript={null} />;
	if (query.data) return <TranscriptPanel projectId={projectId} transcript={query.data as TranscriptSnapshot} />;
	if (query.isError) {
		// Gone between the detail and this read: the same as no transcript.
		if (describeApiFailure(query.error).kind === "missing") {
			return <TranscriptPanel projectId={projectId} transcript={null} />;
		}
		return (
			<EmptyState
				title="Couldn't load the transcript"
				description="Check your connection and try again."
				action={
					<Button size="sm" variant="subtle" onClick={() => void query.refetch()}>
						Try again
					</Button>
				}
			/>
		);
	}
	return fallback;
}
