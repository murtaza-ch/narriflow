"use client";

import { type FormEvent, useRef, useState } from "react";
import { type Intent, isApiError } from "@narriflow/api-client";
import { clipCommands } from "@narriflow/api-client/clips";
import { invalidateAfterGeneration, projectCommands } from "@narriflow/api-client/projects";
import { useMutation } from "@tanstack/react-query";
import { type GenerationContentStart, sourceLanguageCodeSchema } from "@narriflow/validators";
import { upgradePromptFromFailure } from "@/lib/authenticated-request-browser";
import { intentIn, requireClipApi, useClipApi } from "@/lib/clip-media";
import { apiFailureMessage, browserFailureFromApiError } from "@/lib/publishing-client";
import { CLIP_LENGTHS_TOO_LONG_FIELD } from "../../_shared/clip-limit-and-lengths";
import { readContentPackFromForm, readLanguageCodeFromForm } from "../../upload/_lib/content-pack-form";
import { useUpgrade } from "../../_components/upgrade";

/** Which stage a settings form starts: speech-to-text for a new source, or clip detection. */
export type GenerationKind = "transcription" | "detection";

/** What Start transcription sends: a committed pack's own settings, else the form's. */
export function transcriptionStartInput(form: FormData, committed: GenerationContentStart | null) {
	// A stored code the request can't name is sent as detection, which the server refuses as different.
	if (committed) return { contentPack: committed.contentPack, forceRegenerate: false, languageCode: sourceLanguageCodeSchema.safeParse(committed.languageCode).data ?? null };
	return { contentPack: readContentPackFromForm(form), forceRegenerate: false, languageCode: readLanguageCodeFromForm(form) };
}

/**
 * Submits a Project's processing settings form (the `AdvancedClipSettings`
 * hidden fields) to the generation command for `kind`. One Idempotency-Key per
 * submit: it is minted before the first attempt, kept through a lost response
 * or token refresh so the retry replays the same command, and dropped once the
 * API accepted it. Credit and plan refusals open the existing upgrade dialog
 * and show their message in place, instead of the old redirect to the page.
 * `committed` is a committed pack's settings, which transcription starts with
 * in place of the form.
 */
export function useProjectGeneration(projectId: string, kind: GenerationKind, committed: GenerationContentStart | null = null) {
	const api = useClipApi();
	const { openUpgrade } = useUpgrade();
	const intent = useRef<Intent<unknown> | null>(null);
	const [error, setError] = useState<string | null>(null);

	const start = useMutation({
		retry: false,
		mutationFn: async (form: FormData) => {
			const { runtime, scope, queryClient, projects, clips } = requireClipApi(api);
			const current = intentIn(intent, runtime);
			if (kind === "transcription") {
				const input = transcriptionStartInput(form, committed);
				await projectCommands.generate(projects, projectId, input, current.keyFor(input));
			} else {
				const input = { contentPack: readContentPackFromForm(form) };
				await clipCommands.regenerate(clips, projectId, input, current.keyFor(input));
			}
			current.complete();
			await invalidateAfterGeneration(queryClient, scope, projectId);
		},
		onMutate: () => setError(null),
		onError: (failure) => {
			const fallback = "Could not start processing. Please try again.";
			if (!isApiError(failure)) {
				// The settings did not form a valid content pack; nothing was sent.
				setError(fallback);
				return;
			}
			const prompt = upgradePromptFromFailure(browserFailureFromApiError(failure));
			if (prompt) openUpgrade(prompt);
			setError(apiFailureMessage(failure, fallback));
		},
	});

	return {
		pending: start.isPending,
		error,
		onSubmit(event: FormEvent<HTMLFormElement>) {
			event.preventDefault();
			if (start.isPending) return;
			const form = new FormData(event.currentTarget);
			// The run would end without a clip, as the length field already says.
			if (!committed && form.has(CLIP_LENGTHS_TOO_LONG_FIELD)) {
				setError("Choose a shorter clip length or Auto.");
				return;
			}
			start.mutate(form);
		},
	};
}
