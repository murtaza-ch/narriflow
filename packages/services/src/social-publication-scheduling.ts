import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { socialProviderMediaIssue, workspaceAllowsCapability, type ClipAspectRatio, type ClipRenderResolution, type SocialPlatform, type SocialDeliveryMode, type SocialPostStatus } from "@narriflow/validators";
import type { BrandActorScope } from "./brand-ownership";
import { ThumbnailPreparationError, validateThumbnailSelection, validateProviderThumbnailAsset, type ThumbnailSelection } from "./thumbnail-frame-preparation";
import type { ReviewApprovalPrincipal, ReviewApprovalResult } from "./review-approval-gate";
import { ExpectedDomainFailureError, type ExpectedDomainFailureCatalog } from "./expected-domain-failure";
import { hasFeature, requirePlanFeature } from "./plan-features";
import { PUBLICATION_WEBHOOK_CAPABILITY_VERSION } from "./publication-budget";

export type FrozenPublicationState = {
	deliveryMode?: import("@narriflow/validators").SocialDeliveryMode;
	clipExportId: string;
	clipExportVariantId: string;
	editorRevision: number;
	exportFingerprint: string;
	storageKey: string | null;
	sizeBytes: number | null;
	durationSec: number | null;
	aspectRatio: ClipAspectRatio;
	caption: string;
	providerSettings: Prisma.JsonObject;
	socialAccountId: string | null;
	platform: SocialPlatform;
	capabilityVersion: string;
	scheduledFor: Date;
};

export type PublicationIntentStatus = SocialPostStatus;
export type PublicationSchedulingActor = BrandActorScope;

export type PublicationIntent = {
	id: string;
	createdByUserId: string;
	workspaceId: string;
	projectId: string;
	clipId: string;
	clientIdempotencyKey: string;
	immutableRequestHash: string;
	status: PublicationIntentStatus;
	submissionEligible: boolean;
	reviewApprovalOverrideId: string | null;
	frozen: FrozenPublicationState;
	createdAt: Date;
	updatedAt: Date;
};

/** Queue admission: the Social Account's posting schedule picks the slot, under
 * the account's lock and in the transaction that writes the post, so two
 * admissions for one account never take the same slot. */
export type PublicationSlotQueue = {
	accountId: string;
	/** The first slot after `after` that none of the account's active posts occupies, or null when none is left. */
	pick(occupied: ReadonlySet<number>, after: Date): Date | null;
	/** A Standing Grant accepting this post unattended. The store runs `admit` in the
	 * admission transaction, right after the account lock: it checks the grant and its
	 * caps and returns the revision it ran under, which the post records as its approval
	 * evidence. A refusal throws, and the post stays a proposal. */
	grant?: { id: string; admit(tx: Prisma.TransactionClient): Promise<{ revision: number }> };
};

export type SchedulePublicationInput = {
	actorUserId: string;
	workspaceId: string;
	projectId: string;
	clientIdempotencyKey: string;
	clipId: string;
	expectedEditorRevision: number;
	clipExportId?: string;
	clipExportVariantId?: string;
	accountId: string | null;
	platform: SocialPlatform;
	caption: string;
	aspectRatio: ClipAspectRatio;
	resolution: ClipRenderResolution;
	scheduledFor: Date;
	immediate?: boolean;
	providerSettings: Prisma.JsonObject;
	deliveryMode?: SocialDeliveryMode;
	assistedCopyVariantId?: string | null;
	thumbnail?: ThumbnailSelection | null;
	reviewOverrideReason?: string | null;
	/** When set, `scheduledFor` is only a placeholder: the queue picks the real slot. */
	slotQueue?: PublicationSlotQueue;
	/** The proposal this admission accepts. Its draft Social Post is converted in place, in the transaction that writes the frozen state. */
	proposalId?: string;
 expectedProposalRevision?:number;
	beforeAccept?: () => Promise<void>;
	/** One credential check per account for a batch of admissions: the bulk service passes the same map to every item. Not part of the intent hash. */
	reconnectChecks?: Map<string, Promise<boolean>>;
};

export type PublicationFreezeResult =
	| { kind: "ready"; state: FrozenPublicationState }
	| { kind: "preparing"; state: FrozenPublicationState };

export type PublicationExportFacts = {
	id: string;
	workspaceId: string | null;
	projectId: string;
	clipId: string;
	editorRevision: number;
	resolution: string;
	/** Frozen when the export was made: a Free-plan export carries the mark. */
	watermark: boolean;
	fingerprint: string;
	variants: Array<{
		id: string;
		aspectRatio: ClipAspectRatio;
		resolution: string;
		status: string;
		storageKey: string | null;
		sizeBytes: number | null;
		durationSec: number | null;
	}>;
};

export interface PublicationFreezePorts {
	/** The catalog's `publishingEnabled`; see `SOCIAL_PROVIDER_CAPABILITIES`. */
	providerEnabled(platform: SocialPlatform): boolean;
	capabilityVersion(platform: SocialPlatform): string;
	projectExists(input: { workspaceId: string; projectId: string }): Promise<boolean>;
	readClip(input: { workspaceId: string; projectId: string; clipId: string }): Promise<{ editorRevision: number } | null>;
	readAccount(accountId: string): Promise<{
		workspaceId: string | null;
		platform: SocialPlatform;
		status: string;
		expiresAt: Date | null;
		canRefresh: boolean;
	} | null>;
	/** Whether the account's stored connection is known to be dead, so the person must reconnect. A refresh in progress or a provider failure is not a verdict (false). May call the provider; never run it inside a transaction. */
	accountNeedsReconnect(accountId: string): Promise<boolean>;
	/** Refuses an account the Workspace's plan does not let publish; see `requirePublishableSocialAccount`. */
	requirePublishableAccount(input: { workspaceId: string; accountId: string; tier: string }): Promise<void>;
	readExport(exportId: string): Promise<PublicationExportFacts | null>;
	createExport(input: SchedulePublicationInput): Promise<string>;
	tiktokOptions(input: { workspaceId: string; accountId: string }): Promise<{
		inboxEnabled: boolean;
		directEnabled: boolean;
		privacyOptions: string[];
		commentDisabled: boolean;
		duetDisabled: boolean;
		stitchDisabled: boolean;
		maximumDurationSec: number;
	}>;
	requireCopyProvenance(input: {
		workspaceId: string; projectId: string; clipId: string;
		platform: SocialPlatform; variantId: string;
	}): Promise<void>;
	readThumbnailAsset(input: { actor: PublicationSchedulingActor; selection: ThumbnailSelection }): Promise<{
		id: string; contentType: string; sizeBytes: bigint;
	} | null>;
	thumbnailFrameMatches(input: {
		workspaceId: string; projectId: string; clipId: string; assetId: string;
		sourceTimeMs: number; exportVariantId: string; aspectRatio: ClipAspectRatio; editorRevision: number;
	}): Promise<boolean>;
}

export interface PublicationSchedulingStore {
	open(input: {
		workspaceId: string;
		clientIdempotencyKey: string;
		immutableRequestHash: string;
		slotQueue?: PublicationSlotQueue;
		proposalId?: string;
 expectedProposalRevision?:number;
		create(): Promise<PublicationIntent>;
	}): Promise<PublicationIntent>;
	readByKey(
		workspaceId: string,
		clientIdempotencyKey: string,
	): Promise<PublicationIntent | null>;
	read(workspaceId: string, postId: string): Promise<PublicationIntent | null>;
	cancel(input: {
		workspaceId: string;
		postId: string;
		now: Date;
	}): Promise<PublicationIntent>;
	recordExportReady(input: {
		clipExportVariantId: string;
		storageKey: string;
		sizeBytes: number;
		durationSec: number;
		now: Date;
	}): Promise<void>;
}

/** Shared by every place that refuses to post a 4K export. */
export const EXPORT_4K_POSTING_MESSAGE = "Posts go out in 1080p and this export is 4K. Export the clip in 1080p and post that one.";

const publicationIntentFailureCatalog = {
	clip_not_found: "missing",
	editor_revision_conflict: "conflict",
	project_not_found: "missing",
	publication_already_started: "conflict",
	publication_export_mismatch: "conflict",
	publication_export_variant_missing: "missing",
	publication_intent_conflict: "conflict",
	publication_intent_incomplete: "unprocessable",
	publication_media_preparation_failed: "unavailable",
	posting_schedule_exhausted: "unprocessable",
	publication_schedule_in_past: "invalid",
	review_approval_result_incomplete: "unavailable",
	social_account_reconnect_required: "conflict",
	social_account_unavailable: "missing",
	social_post_not_found: "missing",
	social_proposal_changed: "conflict",
	social_proposal_unavailable: "conflict",
	social_provider_publishing_disabled: "unavailable",
	social_account_scope_missing: "conflict",
	tiktok_creator_settings_changed: "invalid",
	publication_video_not_accepted: "invalid",
} as const satisfies ExpectedDomainFailureCatalog<string>;

export class PublicationIntentConflictError extends ExpectedDomainFailureError<"publication_intent_conflict"> {
	constructor() {
		super({
			code: "publication_intent_conflict",
			kind: publicationIntentFailureCatalog.publication_intent_conflict,
			message:
				"The idempotency key is already bound to a different publication intent",
		});
		this.name = "PublicationIntentConflictError";
	}
}

type PublicationIntentStateErrorCode = Exclude<
	keyof typeof publicationIntentFailureCatalog,
	"publication_intent_conflict"
>;

export class PublicationIntentStateError extends ExpectedDomainFailureError<PublicationIntentStateErrorCode> {
	constructor(code: PublicationIntentStateErrorCode, message: string) {
		super({ code, kind: publicationIntentFailureCatalog[code], message });
		this.name = "PublicationIntentStateError";
	}
}

export function socialAccountCanPublishAt(
	account: { expiresAt: Date | null; canRefresh: boolean },
	now: Date,
): boolean {
	return (
		!account.expiresAt ||
		account.expiresAt > now ||
		account.canRefresh
	);
}

function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) {
		return `[${value.map(canonicalJson).join(",")}]`;
	}
	if (value !== null && typeof value === "object") {
		return `{${Object.entries(value as Record<string, unknown>)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
			.join(",")}}`;
	}
	return JSON.stringify(value);
}

export function publicationIntentHash(input: SchedulePublicationInput): string {
	return createHash("sha256")
		.update(
			canonicalJson({
				contract: "social-publication-intent-v1",
				immediate: input.immediate === true,
				workspaceId: input.workspaceId,
				projectId: input.projectId,
				clipId: input.clipId,
				expectedEditorRevision: input.expectedEditorRevision,
				clipExportId: input.clipExportId ?? null,
				clipExportVariantId: input.clipExportVariantId ?? null,
				accountId: input.accountId,
				platform: input.platform,
				caption: input.caption,
				aspectRatio: input.aspectRatio,
				resolution: input.resolution,
				// A queued post has no time yet; a retry is the same request however the queue has moved.
				scheduledFor: input.slotQueue ? "next_free_slot" : input.scheduledFor.toISOString(),
				providerSettings: input.providerSettings,
				deliveryMode: input.deliveryMode ?? "direct",
				assistedCopyVariantId: input.assistedCopyVariantId ?? null,
				thumbnail: input.thumbnail ?? null,
				reviewOverrideReason: input.reviewOverrideReason?.trim() || null,
				...(input.proposalId ? { proposalId: input.proposalId } : {}),
			}),
		)
		.digest("hex");
}

async function freezePublication(
	input: SchedulePublicationInput,
	actor: PublicationSchedulingActor,
	ports: PublicationFreezePorts,
	now: Date,
): Promise<PublicationFreezeResult> {
	if (!ports.providerEnabled(input.platform)) {
		throw new PublicationIntentStateError("social_provider_publishing_disabled", "Publishing for this provider is not enabled yet");
	}
	if (!await ports.projectExists(input)) {
		throw new PublicationIntentStateError("project_not_found", "Project not found");
	}
	const clip = await ports.readClip(input);
	if (!clip) throw new PublicationIntentStateError("clip_not_found", "Clip not found");
	if (clip.editorRevision !== input.expectedEditorRevision) {
		throw new PublicationIntentStateError("editor_revision_conflict", "The clip changed before the publication intent was frozen");
	}
	if (input.accountId) {
		const account = await ports.readAccount(input.accountId);
		if (!account || account.workspaceId !== input.workspaceId || account.platform !== input.platform) {
			throw new PublicationIntentStateError("social_account_unavailable", "The selected social account is unavailable for this platform");
		}
		// An account of this workspace that is expired or revoked, or whose token cannot be used, needs
		// reconnecting. One answer for the whole batch: a credential check that flips the status
		// mid-batch must not change what the later items are told.
		if (account.status !== "active" || !socialAccountCanPublishAt(account, now)) {
			throw new PublicationIntentStateError("social_account_reconnect_required", "Reconnect the selected social account before creating a new scheduled post.");
		}
		await ports.requirePublishableAccount({ workspaceId: input.workspaceId, accountId: input.accountId, tier: actor.pricingTier });
		// Only new admissions reach here: `store.open` returns an accepted replay before it calls `create`,
		// so a replay is never relabelled by a connection that died after it was accepted.
		const accountId = input.accountId;
		const checks = input.reconnectChecks;
		let needsReconnect = checks?.get(accountId);
		if (!needsReconnect) {
			// A check that throws is no verdict; it must not poison the memo for the rest of the batch.
			needsReconnect = (async () => ports.accountNeedsReconnect(accountId))().catch(() => false);
			checks?.set(accountId, needsReconnect);
		}
		if (await needsReconnect) {
			throw new PublicationIntentStateError("social_account_reconnect_required", "Reconnect the selected social account before creating a new scheduled post.");
		}
	}
	const deliveryMode = input.deliveryMode ?? "direct";
	const providerSettings: Prisma.JsonObject = {
		...input.providerSettings,
		deliveryMode,
		confirmedBy: input.actorUserId,
	};
	if (input.assistedCopyVariantId) {
		await ports.requireCopyProvenance({
			workspaceId: input.workspaceId, projectId: input.projectId, clipId: input.clipId,
			platform: input.platform, variantId: input.assistedCopyVariantId,
		});
		providerSettings.assistedCopyVariantId = input.assistedCopyVariantId;
	}
	let thumbnailAssetId: string | null = null;
	if (input.thumbnail) {
		// Every thumbnail a post carries, uploaded, generated or a chosen frame, is a custom thumbnail.
		requirePlanFeature(actor.pricingTier, "publishing.customThumbnails");
		const normalized = validateThumbnailSelection({ platform: input.platform, selection: input.thumbnail });
		const asset = await ports.readThumbnailAsset({ actor, selection: input.thumbnail });
		if (!asset) throw new ThumbnailPreparationError("thumbnail_asset_unavailable", "The selected thumbnail is missing or was deleted");
		validateProviderThumbnailAsset({ platform: input.platform, contentType: asset.contentType, sizeBytes: asset.sizeBytes });
		thumbnailAssetId = asset.id;
		Object.assign(providerSettings, normalized);
	}
	const exportId = input.clipExportId ?? await ports.createExport(input);
	const exported = await ports.readExport(exportId);
	// Platforms re-encode every upload, so a 4K file would only post slower. Checked before the generic mismatch to name the way out.
	if (exported?.resolution === "4k") throw new PublicationIntentStateError("publication_export_mismatch", EXPORT_4K_POSTING_MESSAGE);
	if (!exported || exported.workspaceId !== input.workspaceId || exported.projectId !== input.projectId ||
		exported.clipId !== input.clipId || exported.editorRevision !== input.expectedEditorRevision || exported.resolution !== input.resolution ||
		// An export made while Free keeps its mark; a plan without one never posts it.
		(exported.watermark && hasFeature(actor.pricingTier, "export.noWatermark"))) {
		throw new PublicationIntentStateError("publication_export_mismatch", "The selected Clip Export is no longer current for this publication");
	}
	const variant = exported.variants.find((candidate) =>
		(!input.clipExportVariantId || candidate.id === input.clipExportVariantId) &&
		candidate.aspectRatio === input.aspectRatio && candidate.resolution === input.resolution);
	if (!variant) throw new PublicationIntentStateError("publication_export_variant_missing", "The exact Clip Export Variant could not be prepared");
	if (variant.status === "failed") throw new PublicationIntentStateError("publication_media_preparation_failed", "The exact Clip Export Variant failed to render");
	if (input.clipExportId && (variant.status !== "completed" || !variant.storageKey || variant.sizeBytes === null || variant.durationSec === null)) {
		throw new PublicationIntentStateError("publication_media_preparation_failed", "Prepare the selected video before submitting.");
	}
	if (input.thumbnail?.source === "extracted_frame" && !await ports.thumbnailFrameMatches({
		workspaceId: input.workspaceId, projectId: input.projectId, clipId: input.clipId,
		assetId: thumbnailAssetId!, sourceTimeMs: input.thumbnail.sourceTimeMs!,
		exportVariantId: variant.id, aspectRatio: input.aspectRatio, editorRevision: input.expectedEditorRevision,
	})) {
		throw new ThumbnailPreparationError("thumbnail_export_mismatch", "The frame does not belong to the selected export revision");
	}
	let maxDurationSec: number | undefined;
	if (input.platform === "tiktok" && input.accountId) {
		const options = await ports.tiktokOptions({ workspaceId: input.workspaceId, accountId: input.accountId });
		const inbox = deliveryMode === "tiktok_inbox";
		if (inbox ? !options.inboxEnabled : !options.directEnabled) {
			throw new PublicationIntentStateError("social_account_scope_missing", "Reconnect TikTok to allow this delivery mode.");
		}
		if (!inbox && (!options.privacyOptions.includes(String(providerSettings.tiktokPrivacyLevel ?? "")) ||
			(options.commentDisabled && providerSettings.disableComment !== true) ||
			(options.duetDisabled && providerSettings.disableDuet !== true) ||
			(options.stitchDisabled && providerSettings.disableStitch !== true))) {
			throw new PublicationIntentStateError("tiktok_creator_settings_changed", "TikTok settings changed. Reload the account settings and review this post.");
		}
		maxDurationSec = options.maximumDurationSec;
	}
	// A webhook post has no platform limits. A video still rendering is checked again before the platform is called.
	if (input.accountId && variant.durationSec !== null) {
		const issue = socialProviderMediaIssue({ platform: input.platform, durationSec: variant.durationSec, sizeBytes: variant.sizeBytes, maxDurationSec });
		if (issue) throw new PublicationIntentStateError("publication_video_not_accepted", issue);
	}
	const state: FrozenPublicationState = {
		deliveryMode, clipExportId: exported.id, clipExportVariantId: variant.id,
		editorRevision: exported.editorRevision, exportFingerprint: exported.fingerprint,
		storageKey: variant.status === "completed" ? variant.storageKey : null,
		sizeBytes: variant.status === "completed" ? variant.sizeBytes : null,
		durationSec: variant.status === "completed" ? variant.durationSec : null,
		aspectRatio: input.aspectRatio, caption: input.caption, providerSettings,
		socialAccountId: input.accountId, platform: input.platform,
		capabilityVersion: input.accountId === null ? PUBLICATION_WEBHOOK_CAPABILITY_VERSION : ports.capabilityVersion(input.platform),
		scheduledFor: input.scheduledFor,
	};
	return { kind: state.storageKey !== null && state.sizeBytes !== null && state.durationSec !== null ? "ready" : "preparing", state };
}

export function createSocialPublicationScheduling(dependencies: {
	store: PublicationSchedulingStore;
	authorize(input: {
		actorUserId: string;
		workspaceId: string;
		permission: "publishing.manage";
	}): Promise<PublicationSchedulingActor>;
	authorizeReview(input: {
		principal: ReviewApprovalPrincipal;
		workspaceId: string;
		projectId: string;
		exportIds: string[];
		idempotencyKey: string;
		overrideReason?: string | null;
	}): Promise<ReviewApprovalResult>;
	freezePorts: PublicationFreezePorts;
	createId(): string;
	now(): Date;
}) {
	async function requireActor(
		input: SchedulePublicationInput,
		options?: { actor: PublicationSchedulingActor },
	) {
		const actor = options?.actor ??
			await dependencies.authorize({
				actorUserId: input.actorUserId,
				workspaceId: input.workspaceId,
				permission: "publishing.manage",
			});
		if (
			actor.actorUserId !== input.actorUserId ||
			actor.workspaceId !== input.workspaceId ||
			!workspaceAllowsCapability(actor, "publishing.manage")
		) {
			throw new ExpectedDomainFailureError({
				code: "workspace_access_denied",
				kind: "forbidden",
				message: "You do not have permission to publish in this Workspace",
			});
		}
		return actor;
	}

	return {
		async replay(
			input: SchedulePublicationInput,
			options?: { actor: PublicationSchedulingActor },
		): Promise<PublicationIntent | null> {
			await requireActor(input, options);
			const accepted = await dependencies.store.readByKey(
				input.workspaceId,
				input.clientIdempotencyKey,
			);
			if (
				accepted &&
				accepted.immutableRequestHash !== publicationIntentHash(input)
			) {
				throw new PublicationIntentConflictError();
			}
			return accepted;
		},

		async schedule(
			input: SchedulePublicationInput,
			options?: { actor: PublicationSchedulingActor },
		): Promise<PublicationIntent> {
			const actor = await requireActor(input, options);
			const immutableRequestHash = publicationIntentHash(input);
			return dependencies.store.open({
				workspaceId: input.workspaceId,
				clientIdempotencyKey: input.clientIdempotencyKey,
				immutableRequestHash,
				slotQueue: input.slotQueue,
				proposalId: input.proposalId,
    expectedProposalRevision:input.expectedProposalRevision,
				create: async () => {
					if (!input.immediate && !input.slotQueue && input.scheduledFor <= dependencies.now()) {
						throw new PublicationIntentStateError(
							"publication_schedule_in_past",
							"Choose a future publish time",
						);
					}
					// New publishing needs the plan; replays above and cancellation do not.
					requirePlanFeature(actor.pricingTier, "publishing.schedule");
					await input.beforeAccept?.();
					const frozen = await freezePublication(input, actor, dependencies.freezePorts, dependencies.now());
					const review = await dependencies.authorizeReview({
						principal: {
							kind: "workspace_user",
							userId: input.actorUserId,
						},
						workspaceId: input.workspaceId,
						projectId: input.projectId,
						exportIds: [frozen.state.clipExportId],
						idempotencyKey: input.clientIdempotencyKey,
						overrideReason: input.reviewOverrideReason,
					});
					const approval = review.items.find(
						(item) => item.exportId === frozen.state.clipExportId,
					);
					if (!approval) {
						throw new PublicationIntentStateError(
							"review_approval_result_incomplete",
							"Review approval did not cover the frozen Clip Export",
						);
					}
					const now = dependencies.now();
					const ready =
						frozen.kind === "ready" &&
						frozen.state.storageKey !== null &&
						frozen.state.sizeBytes !== null;
					return {
						// Accepting a proposal converts that same Social Post.
						id: input.proposalId ?? dependencies.createId(),
						createdByUserId: input.actorUserId,
						workspaceId: input.workspaceId,
						projectId: input.projectId,
						clipId: input.clipId,
						clientIdempotencyKey: input.clientIdempotencyKey,
						immutableRequestHash,
						status: ready ? "scheduled" : "preparing_video",
						submissionEligible: ready,
						reviewApprovalOverrideId: approval.overrideAuditId,
						frozen: frozen.state,
						createdAt: now,
						updatedAt: now,
					};
				},
			});
		},

		get(workspaceId: string, postId: string) {
			return dependencies.store.read(workspaceId, postId);
		},

		async cancel(input: {
			actorUserId: string;
			workspaceId: string;
			postId: string;
		}) {
			await dependencies.authorize({
				actorUserId: input.actorUserId,
				workspaceId: input.workspaceId,
				permission: "publishing.manage",
			});
			return dependencies.store.cancel({
				workspaceId: input.workspaceId,
				postId: input.postId,
				now: dependencies.now(),
			});
		},

		recordExportReady(input: {
			clipExportVariantId: string;
			storageKey: string;
			sizeBytes: number;
			durationSec: number;
		}) {
			return dependencies.store.recordExportReady({
				...input,
				now: dependencies.now(),
			});
		},
	};
}

function cloneIntent(intent: PublicationIntent): PublicationIntent {
	return {
		...intent,
		frozen: {
			...intent.frozen,
			providerSettings: structuredClone(intent.frozen.providerSettings),
			scheduledFor: new Date(intent.frozen.scheduledFor),
		},
		createdAt: new Date(intent.createdAt),
		updatedAt: new Date(intent.updatedAt),
	};
}

export function createInMemoryPublicationSchedulingStore(): PublicationSchedulingStore & {
	count(): Promise<number>;
} {
	const intents = new Map<string, PublicationIntent>();
	const locks = new Map<string, Promise<void>>();

	async function locked<T>(
		key: string,
		operation: () => Promise<T>,
	): Promise<T> {
		const previous = locks.get(key) ?? Promise.resolve();
		let release: () => void = () => undefined;
		const current = new Promise<void>((resolve) => {
			release = resolve;
		});
		const queued = previous.then(() => current);
		locks.set(key, queued);
		await previous;
		try {
			return await operation();
		} finally {
			release();
			if (locks.get(key) === queued) locks.delete(key);
		}
	}

	return {
		async open(input) {
			const key = `${input.workspaceId}:${input.clientIdempotencyKey}`;
			const admit = () => locked(key, async () => {
				const existing = intents.get(key);
				if (existing) {
					if (existing.immutableRequestHash !== input.immutableRequestHash) {
						throw new PublicationIntentConflictError();
					}
					return cloneIntent(existing);
				}
				const created = await input.create();
				if (input.slotQueue) {
					const { accountId } = input.slotQueue;
					const occupied = new Set([...intents.values()]
						.filter((intent) => intent.frozen.socialAccountId === accountId && !["draft", "cancelled", "failed"].includes(intent.status))
						.map((intent) => intent.frozen.scheduledFor.getTime()));
					const slot = input.slotQueue.pick(occupied, new Date());
					if (!slot) throw new PublicationIntentStateError("posting_schedule_exhausted", "The posting schedule has no free slot left");
					created.frozen.scheduledFor = slot;
				}
				intents.set(key, cloneIntent(created));
				return cloneIntent(created);
			});
			return input.slotQueue ? locked(`account:${input.slotQueue.accountId}`, admit) : admit();
		},

		async read(workspaceId, postId) {
			const found = [...intents.values()].find(
				(intent) => intent.workspaceId === workspaceId && intent.id === postId,
			);
			return found ? cloneIntent(found) : null;
		},

		async readByKey(workspaceId, clientIdempotencyKey) {
			const found = intents.get(`${workspaceId}:${clientIdempotencyKey}`);
			return found ? cloneIntent(found) : null;
		},

		async cancel(input) {
			const entry = [...intents.entries()].find(
				([, intent]) =>
					intent.workspaceId === input.workspaceId &&
					intent.id === input.postId,
			);
			if (!entry) {
				throw new PublicationIntentStateError(
					"social_post_not_found",
					"Social Post not found",
				);
			}
			const [key] = entry;
			return locked(key, async () => {
				const current = intents.get(key)!;
				if (
					current.status !== "preparing_video" &&
					current.status !== "scheduled"
				) {
					throw new PublicationIntentStateError(
						"publication_already_started",
						"The Social Post can no longer be cancelled",
					);
				}
				const cancelled: PublicationIntent = {
					...current,
					status: "cancelled",
					submissionEligible: false,
					updatedAt: input.now,
				};
				intents.set(key, cancelled);
				return cloneIntent(cancelled);
			});
		},

		async recordExportReady(input) {
			for (const [key, current] of intents) {
				if (
					current.frozen.clipExportVariantId !== input.clipExportVariantId ||
					current.status !== "preparing_video"
				) {
					continue;
				}
				intents.set(key, {
					...current,
					status: "scheduled",
					submissionEligible: true,
					frozen: {
						...current.frozen,
						storageKey: input.storageKey,
						sizeBytes: input.sizeBytes,
						durationSec: input.durationSec,
					},
					updatedAt: input.now,
				});
			}
		},

		async count() {
			return intents.size;
		},
	};
}
