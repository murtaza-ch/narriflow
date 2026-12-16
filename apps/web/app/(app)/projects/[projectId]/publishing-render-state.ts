import { SOCIAL_PROVIDER_CAPABILITIES, type ClipExportSnapshot, type ProjectPageClip, type SocialPlatform } from "@narriflow/validators";
import { currentPublicationExport, publicationMediaAccepted } from "./publishing-draft";

/** What a clip's video is doing right now. Only `failed` carries an export, the one Retry video requeues. */
export type ClipRenderState =
	/** The first read has not answered, so nothing is known about this clip's video yet. */
	| { kind: "checking" }
	| { kind: "none" }
	| { kind: "queued" }
	| { kind: "rendering" }
	| { kind: "ready" }
	/** Every account has a finished file, and one refuses its own. The account's requirements say why. */
	| { kind: "refused" }
	| { kind: "failed"; exportId: string };

export const CLIP_RENDER_STATE_LABELS: Record<ClipRenderState["kind"], string> = {
	checking: "Checking video",
	none: "No video",
	queued: "Queued",
	rendering: "Rendering",
	ready: "Video ready",
	refused: "Can't be posted",
	failed: "Failed",
};

export function clipRenderInFlight(state: ClipRenderState) {
	return state.kind === "queued" || state.kind === "rendering";
}

/**
 * A clip's render state among the Project's exports for the chosen accounts.
 * A video the accounts accept outranks everything: nothing stops the post. Next comes a
 * render that will produce one, then a failure that can be retried. Exports in
 * a format no chosen account takes never count, so a 16:9 Studio export cannot
 * hold the button on Rendering or offer a retry that would not help. With no
 * account chosen, any format counts.
 *
 * `requested` marks a request the server has not answered yet, which reads as
 * queued. It never hides a video that already exists.
 */
export function clipRenderState(
	clip: ProjectPageClip,
	exports: ClipExportSnapshot[],
	accounts: Array<{ platform: SocialPlatform; maxDurationSec?: number }>,
	options: { requested?: boolean; preferredExportId?: string } = {},
): ClipRenderState {
	const current = exports
		.filter((item) => item.clipId === clip.id && item.editorRevision === clip.editorRevision && !item.isOlderVersion)
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	const media = accounts.map(({ platform, maxDurationSec }) => ({ platform, maxDurationSec, file: currentPublicationExport(clip, platform, current, options.preferredExportId, { maxDurationSec }) }));
	const waiting = media.filter(({ platform, maxDurationSec, file }) => !file || !publicationMediaAccepted(platform, file, maxDurationSec));
	const usable = accounts.length
		? !waiting.length
		: current.some((item) => item.variants.some((variant) => variant.hasAsset));
	if (usable) return { kind: "ready" };

	// Only an account still without its video can use another render.
	const fits = (aspectRatio: string) =>
		!accounts.length ||
		waiting.some(({ platform }) => SOCIAL_PROVIDER_CAPABILITIES[platform].aspectRatios.some((ratio) => ratio === aspectRatio));
	const has = (item: ClipExportSnapshot, failed: boolean) =>
		item.variants.some((variant) => !variant.hasAsset && (variant.status === "failed") === failed && fits(variant.aspectRatio));
	if (current.some((item) => item.status === "rendering" && has(item, false))) return { kind: "rendering" };
	if (options.requested || current.some((item) => item.status === "queued" && has(item, false))) return { kind: "queued" };
	const failed = current.find((item) => (item.status === "failed" && (has(item, true) || has(item, false))) || (item.status === "partial_ready" && has(item, true)));
	if (failed) return { kind: "failed", exportId: failed.id };
	// Another render would give the same file.
	return media.length && media.every(({ file }) => file) ? { kind: "refused" } : { kind: "none" };
}

/** One line for the whole selection, or null when one clip or nothing is worth saying. */
export function renderSummary(states: ClipRenderState[]): string | null {
	if (states.length < 2) return null;
	const count = (test: (state: ClipRenderState) => boolean) => states.filter(test).length;
	const failed = count((state) => state.kind === "failed");
	const rendering = count(clipRenderInFlight);
	const ready = count((state) => state.kind === "ready");
	const refused = count((state) => state.kind === "refused");
	const lead = ready
		? `${ready} of ${states.length} videos ready`
		: rendering
			? `${rendering} of ${states.length} videos rendering`
			: failed
				? `${failed} of ${states.length} videos failed`
				: refused
					? `${refused} of ${states.length} videos can't be posted`
					: null;
	if (!lead) return null;
	const rest = [ready && rendering ? `${rendering} rendering` : null, (ready || rendering) && failed ? `${failed} failed` : null, (ready || rendering || failed) && refused ? `${refused} can't be posted` : null];
	return [lead, ...rest.filter(Boolean)].join(" · ");
}
