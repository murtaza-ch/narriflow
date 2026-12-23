import {
	type PublishingDraft,
	type ProjectPageClip,
	type ClipExportSnapshot,
	type ClipRenderResolution,
	type PricingTier,
	type SocialPlatform,
	SOCIAL_PROVIDER_CAPABILITIES,
	hasFeature,
	socialProviderMediaIssue,
} from "@narriflow/validators";

// Access storage only when the client session opens, never during rendering.
export const browserPublishingStorage = {
	getItem: (key: string) => window.localStorage.getItem(key),
	setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
	removeItem: (key: string) => window.localStorage.removeItem(key),
};
export function publishingDraftKey(clipId: string, accountId: string) {
	return `${clipId}:${accountId}`;
}
export function blankPublishingDraft(
	clip: ProjectPageClip,
	platform: SocialPlatform,
): PublishingDraft {
	return {
		caption: "",
		title: clip.title ?? "",
		variantId: null,
		deliveryMode: "direct",
		settings:
			platform === "youtube_shorts"
				? { youtubePrivacyStatus: "public" }
				: platform === "instagram_reels"
					? { shareToFeed: true }
					: platform === "linkedin"
						? { linkedinVisibility: "PUBLIC" }
						: {},
		thumbnail: null,
		revision: clip.editorRevision,
		reviewedRevision: clip.editorRevision,
		edited: false,
		generated: false,
		editVersion: 0,
	};
}
export function applyGeneratedDescription(
	draft: PublishingDraft,
	version: number,
	generated: {
		id: string;
		caption: string;
		hashtags: string[];
		title: string | null;
	},
): PublishingDraft {
	if (draft.editVersion !== version) return draft;
	return {
		...draft,
		variantId: generated.id,
		caption: [generated.caption, generated.hashtags.join(" ")]
			.filter(Boolean)
			.join("\n\n"),
		title: generated.title ?? "",
		generated: true,
		edited: false,
	};
}
/** The exports this plan may post. The server refuses two kinds, so the composer
 * leaves them out and offers to prepare the video: a 4K export, because posts go
 * out in 1080p, and one made while Free, whose watermark a paid plan never posts. */
export function postableExports(
	exports: ClipExportSnapshot[],
	tier: PricingTier,
): ClipExportSnapshot[] {
	const clean = hasFeature(tier, "export.noWatermark");
	return exports.filter((item) => item.resolution !== "4k" && !(clean && item.watermark));
}
type PostableVariant = ClipExportSnapshot["variants"][number] & { resolution: ClipRenderResolution };
type PublicationMedia = { export: ClipExportSnapshot; variant: PostableVariant };

export function publicationMediaAccepted(platform: SocialPlatform, { variant }: PublicationMedia, maxDurationSec?: number) {
	return (
		variant.durationSec === null ||
		!socialProviderMediaIssue({ platform, durationSec: variant.durationSec, sizeBytes: variant.sizeBytes, maxDurationSec })
	);
}

/** The finished file a post goes out with: one the platform and the account accept, then the one the draft's frame
 * cover came from, then one of the preferred export, then the newest. With none accepted, the composer says why for this one. */
export function currentPublicationExport(
	clip: ProjectPageClip,
	platform: SocialPlatform,
	exports: ClipExportSnapshot[],
	preferredExportId?: string,
	draft: { maxDurationSec?: number; coverVariantId?: string | null } = {},
): PublicationMedia | null {
	const rank = (media: PublicationMedia) =>
		Number(publicationMediaAccepted(platform, media, draft.maxDurationSec)) * 4 +
		Number(media.variant.id === draft.coverVariantId) * 2 +
		Number(media.export.id === preferredExportId);
	return (
		exports
			.filter(
				(e) =>
					e.clipId === clip.id &&
					e.editorRevision === clip.editorRevision &&
					!e.isOlderVersion,
			)
			.flatMap((item) =>
				item.variants
					.filter(
						(v): v is PostableVariant =>
							v.hasAsset &&
							v.resolution !== "4k" &&
							SOCIAL_PROVIDER_CAPABILITIES[platform].aspectRatios.some(
								(r) => r === v.aspectRatio,
							),
					)
					.map((variant) => ({ export: item, variant })),
			)
			.sort((a, b) => rank(b) - rank(a))[0] ?? null
	);
}

/** The frame cover a draft carries, as the file it was taken from. */
export function draftCoverVariantId(draft: PublishingDraft | undefined) {
	return draft?.deliveryMode === "direct" && draft.thumbnail?.source === "extracted_frame" ? draft.thumbnailVariantId : null;
}
