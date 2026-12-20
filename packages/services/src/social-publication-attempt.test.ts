import { describe, expect, test } from "bun:test";
import { createPublicationPlatformRegistry } from "./social-publication-platform";
import { createDeterministicPublicationPlatform } from "./social-publication-platform-test-support";
import {
	createInMemorySocialPublicationAttemptStore,
	createSocialPublicationAttempt,
	PublicationClaimLostError,
	type PublicationAttemptSeed,
	type PublicationPlanRefusal,
} from "./social-publication-attempt";
import type { PublishSocialAccount } from "./social-oauth.service";

const seed: PublicationAttemptSeed = {
	socialPost: {
		id: "post-1",
		workspaceId: "workspace-1",
		projectId: "project-1",
		status: "publishing",
		scheduledFor: new Date("2026-08-28T10:00:00.000Z"),
	},
	frozen: {
		clipExportId: "export-1",
		clipExportVariantId: "variant-1",
		editorRevision: 7,
		exportFingerprint: "fingerprint-1",
		storageKey: "projects/project-1/exports/export-1/variant-1.mp4",
		sizeBytes: 42_000,
		durationSec: 30,
		aspectRatio: "9:16",
		caption: "Approved caption",
		providerSettings: {},
		socialAccountId: null,
		platform: "youtube_shorts",
		capabilityVersion: "deterministic-v1",
		scheduledFor: new Date("2026-08-28T10:00:00.000Z"),
	},
	attempt: {
		id: "attempt-1",
		attemptNumber: 1,
		priorAttemptId: null,
		idempotencyKey: "publication-attempt-1",
		phase: "claimed",
		outcome: null,
		nextActionAt: new Date("2026-08-28T10:00:00.000Z"),
		providerCallCount: 0,
		startedAt: new Date("2026-08-28T10:00:00.000Z"),
		processingDeadline: new Date("2026-08-29T10:00:00.000Z"),
		reconciliationDeadline: new Date("2026-08-30T10:00:00.000Z"),
	},
	claim: {
		id: "claim-1",
		claimantId: "worker-1",
		leaseExpiresAt: new Date("2026-08-28T10:01:00.000Z"),
		heartbeatAt: new Date("2026-08-28T10:00:00.000Z"),
	},
};

function createAttemptHarness(
	platform = createDeterministicPublicationPlatform([
		{
			kind: "accepted" as const,
			receipt: {
				receiptId: "provider-receipt-1",
				platformPostId: "provider-post-1",
				externalUrl: "https://social.example/provider-post-1",
			},
		},
	]),
	attemptSeed: PublicationAttemptSeed = seed,
	providerCallBudget = 12,
	retryOverrides: Partial<{
		maxAttempts: number;
		maxElapsedMs: number;
		baseDelayMs: number;
		maxDelayMs: number;
		jitterRatio: number;
	}> = {},
	credentialsLoad: (
		accountId: string,
	) => Promise<PublishSocialAccount | null> = async () => null,
	planRefusal: PublicationPlanRefusal | null = null,
) {
	const store = createInMemorySocialPublicationAttemptStore([attemptSeed]);
	const diagnostics: Array<Record<string, unknown>> = [];
	const metrics: Array<{
		name: string;
		value: number;
		attributes?: Record<string, string | number | boolean | null | undefined>;
	}> = [];
	const attempt = createSocialPublicationAttempt({
		store,
		platforms: createPublicationPlatformRegistry({
			[attemptSeed.frozen.platform]: platform,
		}),
		credentials: { load: credentialsLoad },
		planEligibility: { refusal: async () => planRefusal },
		checkpointCodec: {
			encode: (value) => `sealed:${JSON.stringify(value)}`,
			decode: (value) => JSON.parse(value.slice("sealed:".length)),
		},
		clock: { now: () => new Date("2026-08-28T10:00:10.000Z") },
		diagnostics: { record: (event) => diagnostics.push(event) },
		metrics: {
			observe: (name, value, attributes) =>
				metrics.push({ name, value, attributes }),
		},
		retry: {
			maxAttempts: 3,
			maxElapsedMs: 60 * 60_000,
			baseDelayMs: 30_000,
			maxDelayMs: 5 * 60_000,
			jitterRatio: 0,
			random: () => 0.5,
			...retryOverrides,
		},
		providerCallBudget,
		processingDeadlineMs: 60 * 60_000,
		reconciliationDeadlineMs: 2 * 60 * 60_000,
	});
	return { attempt, store, diagnostics, metrics };
}

describe("Social Publication Attempt", () => {
	test("rescheduling changes provider intent time while the accepted frozen export and copy stay immutable", async () => {
		const due = new Date("2026-08-28T10:00:05Z"),
			platform = {
				...createDeterministicPublicationPlatform([]),
				async publish(
					input: Parameters<
						ReturnType<typeof createDeterministicPublicationPlatform>["publish"]
					>[0],
				) {
					expect(input.scheduledFor).toEqual(due);
					expect(input.caption).toBe(seed.frozen.caption);
					return {
						kind: "accepted" as const,
						receipt: {
							receiptId: "rescheduled",
							platformPostId: "post",
							externalUrl: null,
						},
					};
				},
			};
		const { attempt } = createAttemptHarness(platform, {
			...seed,
			socialPost: { ...seed.socialPost, scheduledFor: due },
		});
		expect(
			(
				await attempt.execute({
					attempt: { attemptId: "attempt-1", claimId: "claim-1" },
					signal: new AbortController().signal,
				})
			).kind,
		).toBe("posted");
		expect(seed.frozen.scheduledFor).toEqual(new Date("2026-08-28T10:00:00Z"));
	});

	test("a file over the platform's size fails for good on an account, and still goes to a webhook", async () => {
		const run = async (socialAccountId: string | null, sizeBytes: number) => {
			const accountSeed: PublicationAttemptSeed = { ...seed, frozen: { ...seed.frozen, platform: "instagram_reels", durationSec: 600, socialAccountId, sizeBytes } };
			const { attempt } = createAttemptHarness(undefined, accountSeed, 12, {}, async () => ({ id: "account-1", platform: "instagram_reels" }) as PublishSocialAccount);
			return attempt.execute({ attempt: { attemptId: "attempt-1", claimId: "claim-1" }, signal: new AbortController().signal });
		};
		expect((await run("account-1", 300_000_000)).kind).toBe("posted");
		expect(await run("account-1", 300_000_001)).toMatchObject({ kind: "failed" });
		expect((await run(null, 300_000_001)).kind).toBe("posted");
	});

	test("a post already sent is still looked up when its file is over the platform's size", async () => {
		let reconciled = 0;
		const platform = {
			capabilities: createDeterministicPublicationPlatform([]).capabilities,
			async publish(): Promise<never> {
				throw new Error("A post already sent must never be sent again");
			},
			async reconcile() {
				reconciled += 1;
				return { kind: "accepted" as const, receipt: { receiptId: "receipt-1", platformPostId: "post-1", externalUrl: null } };
			},
		};
		const sentSeed: PublicationAttemptSeed = {
			...seed,
			frozen: { ...seed.frozen, platform: "instagram_reels", socialAccountId: "account-1", sizeBytes: 300_000_001 },
			socialPost: { ...seed.socialPost, status: "processing" },
			attempt: { ...seed.attempt, phase: "processing", outcome: "pending" },
			checkpointKind: "provider_processing",
			sealedCheckpoint: 'sealed:{"operationId":"provider-operation-1"}',
		};
		const { attempt } = createAttemptHarness(platform, sentSeed, 12, {}, async () => ({ id: "account-1", platform: "instagram_reels" }) as PublishSocialAccount);
		const result = await attempt.execute({ attempt: { attemptId: "attempt-1", claimId: "claim-1" }, signal: new AbortController().signal });
		expect(result).toMatchObject({ kind: "posted" });
		expect(reconciled).toBe(1);
	});

	test.each([
		null,
		"social_account_expired",
		"social_account_missing",
	])("a credential failure after submission preserves recoverability unless reconnect is required: %s", async (code) => {
		const accountSeed: PublicationAttemptSeed = {
			...seed,
			frozen: { ...seed.frozen, socialAccountId: "account-1" },
			attempt: { ...seed.attempt, phase: "reconciling" },
		};
		let unavailable = true;
		let reconciled = 0;
		const platform: ReturnType<typeof createDeterministicPublicationPlatform> =
			{
				...createDeterministicPublicationPlatform([]),
				async publish() {
					throw new Error("An existing submission must never be resubmitted");
				},
				async reconcile(_input, operation) {
					reconciled += 1;
					expect(operation).toEqual({
						kind: "youtube_upload",
						state: { session: "existing-operation" },
					});
					return {
						kind: "accepted",
						receipt: {
							receiptId: "recovered-receipt",
							platformPostId: "recovered-post",
							externalUrl: null,
						},
					};
				},
			};
		const { attempt, store } = createAttemptHarness(
			platform,
			accountSeed,
			12,
			{},
			async () => {
				if (unavailable)
					throw Object.assign(
						new Error("credential lookup failed"),
						code ? { code } : {},
					);
				return null;
			},
		);
		await store.checkpoint({
			owned: { attemptId: "attempt-1", claimId: "claim-1" },
			operationKind: "youtube_upload",
			sealedState: 'sealed:{"session":"existing-operation"}',
			now: new Date("2026-08-28T10:00:00Z"),
		});
		const result = await attempt.execute({
			attempt: { attemptId: "attempt-1", claimId: "claim-1" },
			signal: new AbortController().signal,
		});
		expect(result.kind).toBe(code ? "needs_attention" : "reconciling");
		expect(await store.inspect("attempt-1")).toMatchObject({
			attempt: {
				phase: code ? "needs_attention" : "reconciling",
				providerCallCount: 0,
			},
			receipt: null,
		});
		if (code === null) {
			unavailable = false;
			await store.takeOver("attempt-1", {
				...seed.claim,
				id: "recovered-claim",
			});
			expect(
				await attempt.execute({
					attempt: { attemptId: "attempt-1", claimId: "recovered-claim" },
					signal: new AbortController().signal,
				}),
			).toMatchObject({ kind: "posted", attemptId: "attempt-1" });
			expect(reconciled).toBe(1);
		}
	});

	test("projects expired credentials as a reconnect action instead of retrying", async () => {
		let providerCalls = 0;
		const platform = createDeterministicPublicationPlatform([
			{
				kind: "accepted",
				receipt: {
					receiptId: "must-not-submit",
					platformPostId: "must-not-submit",
					externalUrl: null,
				},
			},
		]);
		const counted = {
			...platform,
			async publish(...args: Parameters<typeof platform.publish>) {
				providerCalls += 1;
				return platform.publish(...args);
			},
		};
		const accountSeed: PublicationAttemptSeed = {
			...seed,
			frozen: { ...seed.frozen, socialAccountId: "account-1" },
		};
		const { attempt, store } = createAttemptHarness(
			counted,
			accountSeed,
			12,
			{},
			async () => {
				throw Object.assign(new Error("expired"), {
					code: "social_account_expired",
				});
			},
		);
		const result = await attempt.execute({
			attempt: { attemptId: "attempt-1", claimId: "claim-1" },
			signal: new AbortController().signal,
		});
		expect(result).toMatchObject({
			kind: "failed",
			code: "social_account_reconnect_required",
		});
		expect(providerCalls).toBe(0);
		expect(await store.inspect("attempt-1")).toMatchObject({
			socialPost: {
				status: "failed",
				errorCode: "social_account_reconnect_required",
			},
		});
	});

	test("a post the plan no longer allows ends before any provider call, as an actionable outcome", async () => {
		let providerCalls = 0;
		const platform = createDeterministicPublicationPlatform([
			{
				kind: "accepted",
				receipt: {
					receiptId: "must-not-submit",
					platformPostId: "must-not-submit",
					externalUrl: null,
				},
			},
		]);
		const counted = {
			...platform,
			async publish(...args: Parameters<typeof platform.publish>) {
				providerCalls += 1;
				return platform.publish(...args);
			},
		};
		for (const refusal of [
			"publication_plan_required",
			"publication_account_beyond_plan",
			"publication_thumbnail_plan_required",
		] as const) {
			providerCalls = 0;
			const { attempt, store } = createAttemptHarness(
				counted,
				seed,
				12,
				{},
				async () => null,
				refusal,
			);
			const result = await attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-1" },
				signal: new AbortController().signal,
			});
			expect(result).toMatchObject({ kind: "failed", code: refusal });
			expect(providerCalls).toBe(0);
			expect(await store.inspect("attempt-1")).toMatchObject({
				socialPost: { status: "failed", errorCode: refusal },
			});
		}
	});

	test("work already submitted still reconciles after the plan is lost", async () => {
		let publishCalls = 0;
		let reconcileCalls = 0;
		const platform = {
			capabilities: createDeterministicPublicationPlatform([]).capabilities,
			async publish() {
				publishCalls += 1;
				throw new Error("must not publish");
			},
			async reconcile() {
				reconcileCalls += 1;
				return {
					kind: "accepted" as const,
					receipt: {
						receiptId: "receipt-1",
						platformPostId: "post-1",
						externalUrl: null,
					},
				};
			},
		};
		const submittedSeed: PublicationAttemptSeed = {
			...seed,
			socialPost: { ...seed.socialPost, status: "processing" },
			attempt: { ...seed.attempt, phase: "processing", outcome: "pending" },
			checkpointKind: "provider_processing",
			sealedCheckpoint: 'sealed:{"operationId":"provider-operation-1"}',
		};
		const { attempt } = createAttemptHarness(
			platform,
			submittedSeed,
			12,
			{},
			async () => null,
			"publication_plan_required",
		);
		await expect(
			attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-1" },
				signal: new AbortController().signal,
			}),
		).resolves.toMatchObject({ kind: "posted" });
		expect(publishCalls).toBe(0);
		expect(reconcileCalls).toBe(1);
	});

	test("atomically settles accepted evidence and replays without another provider call", async () => {
		let providerCalls = 0;
		const platform = createDeterministicPublicationPlatform([
			{
				kind: "accepted",
				receipt: {
					receiptId: "provider-receipt-1",
					platformPostId: "provider-post-1",
					externalUrl: "https://social.example/provider-post-1",
				},
			},
		]);
		const countedPlatform = {
			...platform,
			async publish(...args: Parameters<typeof platform.publish>) {
				providerCalls += 1;
				return platform.publish(...args);
			},
		};
		const { attempt, store } = createAttemptHarness(countedPlatform);
		const owned = { attemptId: "attempt-1", claimId: "claim-1" };

		const first = await attempt.execute({
			attempt: owned,
			signal: new AbortController().signal,
		});
		const replay = await attempt.execute({
			attempt: owned,
			signal: new AbortController().signal,
		});

		expect(first).toEqual({
			kind: "posted",
			attemptId: "attempt-1",
			socialPostId: "post-1",
			externalUrl: "https://social.example/provider-post-1",
		});
		expect(replay).toEqual(first);
		expect(providerCalls).toBe(1);
		expect(await store.inspect("attempt-1")).toMatchObject({
			attempt: { phase: "succeeded", outcome: "accepted" },
			socialPost: { status: "posted" },
			receipt: {
				receiptId: "provider-receipt-1",
				platformPostId: "provider-post-1",
			},
			analyticsIntent: { kind: "social_posted" },
			claim: null,
		});
	});

	test("a lost response after submission retains evidence for reconciliation", async () => {
		const platform = createDeterministicPublicationPlatform(
			[
				{
					kind: "accepted",
					receipt: {
						receiptId: "unreachable",
						platformPostId: "unreachable",
						externalUrl: null,
					},
				},
			],
			{ failurePoint: "after_submission" },
		);
		const { attempt, store } = createAttemptHarness(platform);

		await expect(
			attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-1" },
				signal: new AbortController().signal,
			}),
		).resolves.toEqual({
			kind: "reconciling",
			attemptId: "attempt-1",
			socialPostId: "post-1",
			nextActionAt: new Date("2026-08-28T10:00:40.000Z"),
		});
		const state = await store.inspect("attempt-1");
		expect(state).toMatchObject({
			attempt: { phase: "reconciling", outcome: "unknown" },
			socialPost: { status: "reconciling" },
			receipt: null,
			claim: null,
		});
		expect(JSON.stringify(state)).not.toContain('deterministic":true');
	});

	test("a reclaimed submitted attempt without recovery never republishes", async () => {
		let publishCalls = 0;
		const platform = {
			capabilities: {
				...createDeterministicPublicationPlatform([]).capabilities,
				recovery: "none" as const,
				idempotency: "none" as const,
			},
			async publish() {
				publishCalls += 1;
				throw new Error("must not publish");
			},
		};
		const recoveredSeed: PublicationAttemptSeed = {
			...seed,
			attempt: { ...seed.attempt, phase: "submission_started" },
			checkpointKind: "submission_started",
			sealedCheckpoint: 'sealed:{"providerOperation":"unrecoverable"}',
		};
		const { attempt, store } = createAttemptHarness(platform, recoveredSeed);

		await expect(
			attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-1" },
				signal: new AbortController().signal,
			}),
		).resolves.toMatchObject({
			kind: "needs_attention",
			code: "publication_recovery_unavailable_after_submission",
		});
		expect(publishCalls).toBe(0);
		expect(await store.inspect("attempt-1")).toMatchObject({
			attempt: { phase: "needs_attention", outcome: "unknown" },
			socialPost: { status: "needs_attention" },
		});
	});

	test.each([
		"pending",
		"safe retry",
	])("manual Recheck remains read-only after a %s result", async (resultKind) => {
		let publishes = 0;
		let readOnly: boolean | undefined;
		const platform = {
			capabilities: createDeterministicPublicationPlatform([]).capabilities,
			async publish() {
				publishes += 1;
				throw new Error("manual Recheck must never publish");
			},
			async reconcile(
				_input: unknown,
				_operation: unknown,
				context: { reconciliationOnly?: boolean },
			) {
				readOnly = context.reconciliationOnly;
				return resultKind === "pending"
					? {
							kind: "pending" as const,
							receiptId: "original-operation",
							operation: {
								kind: "provider_processing",
								state: { operationId: "original-operation" },
							},
							nextCheckAt: new Date("2026-08-28T10:00:40.000Z"),
						}
					: {
							kind: "failed" as const,
							failure: {
								code: "provider_proves_not_published",
								phase: "reconciliation" as const,
								disposition: "safe_retry" as const,
								retryAfterMs: null,
								safeToRepublishAfterSubmission: true,
							},
						};
			},
		};
		const manualSeed: PublicationAttemptSeed = {
			...seed,
			socialPost: { ...seed.socialPost, status: "reconciling" },
			attempt: {
				...seed.attempt,
				phase: "reconciling",
				reconciliationOnly: true,
				processingDeadline: new Date("2026-08-28T09:00:00.000Z"),
			},
			checkpointKind: "provider_processing",
			sealedCheckpoint: 'sealed:{"operationId":"original-operation"}',
		};
		const { attempt, store } = createAttemptHarness(platform, manualSeed);
		const result = await attempt.execute({
			attempt: { attemptId: "attempt-1", claimId: "claim-1" },
			signal: new AbortController().signal,
		});
		expect(readOnly).toBe(true);
		expect(publishes).toBe(0);
		expect(result.kind).toBe(
			resultKind === "pending" ? "reconciling" : "needs_attention",
		);
		if (resultKind === "pending")
			expect(await store.inspect("attempt-1")).toMatchObject({
				attempt: {
					phase: "reconciling",
					nextActionAt: new Date("2026-08-28T10:00:40.000Z"),
					reconciliationDeadline: seed.attempt.reconciliationDeadline,
					processingDeadline: new Date("2026-08-28T09:00:00.000Z"),
				},
				socialPost: { status: "reconciling" },
			});
	});

	test("a transient reconciliation failure preserves the durable operation", async () => {
		let publishCalls = 0;
		let reconcileCalls = 0;
		const platform = {
			capabilities: createDeterministicPublicationPlatform([]).capabilities,
			async publish() {
				publishCalls += 1;
				throw new Error("must not publish");
			},
			async reconcile() {
				reconcileCalls += 1;
				throw new Error("temporary receiver failure");
			},
		};
		const recoveredSeed: PublicationAttemptSeed = {
			...seed,
			socialPost: { ...seed.socialPost, status: "processing" },
			attempt: { ...seed.attempt, phase: "processing", outcome: "pending" },
			checkpointKind: "provider_processing",
			sealedCheckpoint: 'sealed:{"operationId":"provider-operation-1"}',
		};
		const { attempt, store } = createAttemptHarness(platform, recoveredSeed);

		await expect(
			attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-1" },
				signal: new AbortController().signal,
			}),
		).resolves.toMatchObject({ kind: "reconciling" });
		expect(publishCalls).toBe(0);
		expect(reconcileCalls).toBe(1);
		expect(await store.inspect("attempt-1")).toMatchObject({
			attempt: { phase: "reconciling", outcome: "unknown" },
			socialPost: { status: "reconciling" },
		});
	});

	test("a stale claim cannot checkpoint or settle after takeover", async () => {
		const { attempt, store } = createAttemptHarness();
		await store.takeOver("attempt-1", {
			id: "claim-2",
			claimantId: "worker-2",
			heartbeatAt: new Date("2026-08-28T10:02:00.000Z"),
			leaseExpiresAt: new Date("2026-08-28T10:03:00.000Z"),
		});

		await expect(
			attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-1" },
				signal: new AbortController().signal,
			}),
		).rejects.toBeInstanceOf(PublicationClaimLostError);
		expect(await store.inspect("attempt-1")).toMatchObject({
			attempt: { phase: "claimed", outcome: null },
			socialPost: { status: "publishing" },
			receipt: null,
			claim: { id: "claim-2" },
		});
	});

	test("releases pending provider work and reconciles the same operation", async () => {
		const platform = createDeterministicPublicationPlatform([
			{
				kind: "pending",
				receiptId: "provider-operation-1",
				operation: {
					kind: "provider_processing",
					state: { operationId: "provider-operation-1" },
				},
				nextCheckAt: new Date("2026-08-28T10:05:00.000Z"),
			},
			{
				kind: "accepted",
				receipt: {
					receiptId: "provider-operation-1",
					platformPostId: "provider-post-1",
					externalUrl: null,
				},
			},
		]);
		const { attempt, store } = createAttemptHarness(platform);

		expect(
			await attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-1" },
				signal: new AbortController().signal,
			}),
		).toEqual({
			kind: "processing",
			attemptId: "attempt-1",
			socialPostId: "post-1",
			nextActionAt: new Date("2026-08-28T10:05:00.000Z"),
		});
		expect(await store.inspect("attempt-1")).toMatchObject({
			attempt: { phase: "processing", outcome: "pending" },
			socialPost: { status: "processing" },
			claim: null,
		});

		await store.takeOver("attempt-1", {
			id: "claim-2",
			claimantId: "worker-2",
			heartbeatAt: new Date("2026-08-28T10:05:00.000Z"),
			leaseExpiresAt: new Date("2026-08-28T10:06:00.000Z"),
		});
		expect(
			await attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-2" },
				signal: new AbortController().signal,
			}),
		).toMatchObject({ kind: "posted", externalUrl: null });
	});

	test("never schedules a provider processing check beyond its deadline", async () => {
		const platform = createDeterministicPublicationPlatform([
			{
				kind: "pending",
				receiptId: "provider-operation-deadline",
				operation: {
					kind: "provider_processing",
					state: { operationId: "provider-operation-deadline" },
				},
				nextCheckAt: new Date("2026-08-28T10:05:00.000Z"),
			},
		]);
		const deadlineSeed: PublicationAttemptSeed = {
			...seed,
			attempt: {
				...seed.attempt,
				processingDeadline: new Date("2026-08-28T10:00:30.000Z"),
			},
		};
		const { attempt } = createAttemptHarness(platform, deadlineSeed);

		const result = await attempt.execute({
			attempt: { attemptId: "attempt-1", claimId: "claim-1" },
			signal: new AbortController().signal,
		});
		expect(result.kind).toBe("processing");
		if (result.kind !== "processing") throw new Error("expected processing");
		expect(result.nextActionAt.toISOString()).toBe("2026-08-28T10:00:30.000Z");
	});

	test("creates a linked bounded retry only for a definitive pre-submission failure", async () => {
		const platform = createDeterministicPublicationPlatform(
			[
				{
					kind: "accepted",
					receipt: {
						receiptId: "unreachable",
						platformPostId: null,
						externalUrl: null,
					},
				},
			],
			{ failurePoint: "before_submission" },
		);
		const { attempt, store, diagnostics } = createAttemptHarness(platform);

		const result = await attempt.execute({
			attempt: { attemptId: "attempt-1", claimId: "claim-1" },
			signal: new AbortController().signal,
		});

		expect(result).toEqual({
			kind: "retry_scheduled",
			attemptId: "attempt-1",
			socialPostId: "post-1",
			nextAttemptId: "attempt-2",
			nextActionAt: new Date("2026-08-28T10:00:40.000Z"),
		});
		expect(await store.inspect("attempt-1")).toMatchObject({
			attempt: {
				phase: "failed",
				outcome: "failed",
				failureDisposition: "safe_retry",
			},
			socialPost: {
				status: "scheduled",
				nextAttemptAt: new Date("2026-08-28T10:00:40.000Z"),
			},
			claim: null,
		});
		expect(await store.inspect("attempt-2")).toMatchObject({
			attempt: {
				attemptNumber: 2,
				priorAttemptId: "attempt-1",
				phase: "retry_scheduled",
				processingDeadline: new Date("2026-08-28T11:00:40.000Z"),
				reconciliationDeadline: new Date("2026-08-28T12:00:40.000Z"),
			},
			socialPost: { id: "post-1", status: "scheduled" },
		});
		expect(diagnostics.at(-1)).toMatchObject({
			message: "social_publication_attempt_failed",
			workspaceId: "workspace-1",
			platform: "youtube_shorts",
			phase: "retry_scheduled",
			operation: "publish",
			outcome: "retry_scheduled",
			disposition: "safe_retry",
			errorCode: "deterministic_before_submission",
			retryAt: "2026-08-28T10:00:40.000Z",
			elapsedMs: 0,
		});
	});

	test("does not schedule backoff beyond the retry lineage elapsed cap", async () => {
		const platform = createDeterministicPublicationPlatform(
			[
				{
					kind: "accepted",
					receipt: {
						receiptId: "unreachable",
						platformPostId: null,
						externalUrl: null,
					},
				},
			],
			{ failurePoint: "before_submission" },
		);
		const { attempt, store } = createAttemptHarness(platform, seed, 12, {
			maxElapsedMs: 15_000,
			baseDelayMs: 30_000,
		});

		await expect(
			attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-1" },
				signal: new AbortController().signal,
			}),
		).resolves.toMatchObject({ kind: "failed" });
		expect(await store.inspect("attempt-2")).toBeNull();
	});

	test("a post that waited a full day on a spent Publishing Budget still gets its normal retries", async () => {
		const failing = () => createDeterministicPublicationPlatform(
			[{ kind: "accepted", receipt: { receiptId: "unreachable", platformPostId: null, externalUrl: null } }],
			{ failurePoint: "before_submission" },
		);
		// Created 25 hours before the clock, of which 25 hours were spent deferred.
		const deferred = (budgetWaitMs: number) => ({
			...seed,
			attempt: { ...seed.attempt, startedAt: new Date("2026-08-27T09:00:00.000Z"), budgetWaitMs },
		});
		const waited = createAttemptHarness(failing(), deferred(25 * 60 * 60_000));
		await expect(waited.attempt.execute({ attempt: { attemptId: "attempt-1", claimId: "claim-1" }, signal: new AbortController().signal }))
			.resolves.toMatchObject({ kind: "retry_scheduled", nextAttemptId: "attempt-2" });
		// The same wall-clock age with no budget wait is past the elapsed cap.
		const aged = createAttemptHarness(failing(), deferred(0));
		await expect(aged.attempt.execute({ attempt: { attemptId: "attempt-1", claimId: "claim-1" }, signal: new AbortController().signal }))
			.resolves.toMatchObject({ kind: "failed" });
		expect(await aged.store.inspect("attempt-2")).toBeNull();
	});

	test("the budget-wait credit is bounded, so retries still stop at an absolute age", async () => {
		const platform = createDeterministicPublicationPlatform(
			[{ kind: "accepted", receipt: { receiptId: "unreachable", platformPostId: null, externalUrl: null } }],
			{ failurePoint: "before_submission" },
		);
		const ancient = { ...seed, attempt: { ...seed.attempt, startedAt: new Date("2026-08-18T10:00:00.000Z"), budgetWaitMs: 10 * 24 * 60 * 60_000 } };
		const { attempt, store } = createAttemptHarness(platform, ancient);
		await expect(attempt.execute({ attempt: { attemptId: "attempt-1", claimId: "claim-1" }, signal: new AbortController().signal }))
			.resolves.toMatchObject({ kind: "failed" });
		expect(await store.inspect("attempt-2")).toBeNull();
	});

	test("bounds actual outbound provider calls within one execution", async () => {
		const platform = {
			capabilities: {
				...createDeterministicPublicationPlatform([]).capabilities,
				maxProviderCalls: 10,
			},
			async publish(
				_input: Parameters<
					ReturnType<typeof createDeterministicPublicationPlatform>["publish"]
				>[0],
				context: Parameters<
					ReturnType<typeof createDeterministicPublicationPlatform>["publish"]
				>[1],
			) {
				await context.providerCall?.();
				await context.providerCall?.();
				throw new Error("unreachable");
			},
		};
		const { attempt, store } = createAttemptHarness(platform, seed, 1);

		await expect(
			attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-1" },
				signal: new AbortController().signal,
			}),
		).resolves.toMatchObject({
			kind: "failed",
			code: "publication_provider_call_budget_exhausted",
		});
		expect(await store.inspect("attempt-1")).toMatchObject({
			attempt: { providerCallCount: 1, phase: "failed" },
			socialPost: { status: "failed" },
		});
	});

	test("attention dispositions and unsafe retry claims become Needs attention", async () => {
		for (const scenario of [
			{ disposition: "attention" as const, checkpoint: false },
			{ disposition: "safe_retry" as const, checkpoint: true },
		]) {
			const platform = {
				capabilities: createDeterministicPublicationPlatform([]).capabilities,
				async publish(
					_input: Parameters<
						ReturnType<typeof createDeterministicPublicationPlatform>["publish"]
					>[0],
					context: Parameters<
						ReturnType<typeof createDeterministicPublicationPlatform>["publish"]
					>[1],
				) {
					if (scenario.checkpoint) {
						await context.checkpoint({
							kind: "submission_started",
							state: { request: "sent" },
						});
					}
					return {
						kind: "failed" as const,
						failure: {
							code: "receiver_requires_attention",
							phase: "submission" as const,
							disposition: scenario.disposition,
							retryAfterMs: null,
						},
					};
				},
			};
			const { attempt, store, diagnostics } = createAttemptHarness(platform);
			await expect(
				attempt.execute({
					attempt: { attemptId: "attempt-1", claimId: "claim-1" },
					signal: new AbortController().signal,
				}),
			).resolves.toMatchObject({
				kind: "needs_attention",
				code: "receiver_requires_attention",
			});
			expect(await store.inspect("attempt-1")).toMatchObject({
				attempt: { phase: "needs_attention" },
				socialPost: { status: "needs_attention" },
				claim: null,
			});
			expect(diagnostics.at(-1)).toMatchObject({
				phase: "needs_attention",
				outcome: "failed",
				disposition: "attention",
				errorCode: "receiver_requires_attention",
			});
		}
	});

	test("resumes a durable pre-submission provider checkpoint without starting over", async () => {
		let publishes = 0;
		let resumes = 0;
		const platform = {
			capabilities: createDeterministicPublicationPlatform([]).capabilities,
			async publish() {
				publishes += 1;
				throw new Error("must not restart provider preparation");
			},
			async resume() {
				resumes += 1;
				return {
					kind: "accepted" as const,
					receipt: {
						receiptId: "provider-post-resumed",
						platformPostId: "provider-post-resumed",
						externalUrl: "https://social.example/provider-post-resumed",
					},
				};
			},
		};
		const resumedSeed: PublicationAttemptSeed = {
			...seed,
			attempt: { ...seed.attempt, phase: "uploading" },
			checkpointKind: "provider_media_upload",
			sealedCheckpoint: 'sealed:{"providerMediaId":"media-1"}',
		};
		const { attempt } = createAttemptHarness(platform, resumedSeed);

		await expect(
			attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-1" },
				signal: new AbortController().signal,
			}),
		).resolves.toMatchObject({ kind: "posted" });
		expect(publishes).toBe(0);
		expect(resumes).toBe(1);
	});

	test("allows a linked retry after submission only when the provider proves non-publication", async () => {
		const platform = {
			capabilities: createDeterministicPublicationPlatform([]).capabilities,
			async publish(
				_input: Parameters<
					ReturnType<typeof createDeterministicPublicationPlatform>["publish"]
				>[0],
				context: Parameters<
					ReturnType<typeof createDeterministicPublicationPlatform>["publish"]
				>[1],
			) {
				await context.checkpoint({
					kind: "submission_started",
					state: { providerOperation: "expired_session" },
				});
				return {
					kind: "failed" as const,
					failure: {
						code: "provider_session_expired_without_acceptance",
						phase: "reconciliation" as const,
						disposition: "safe_retry" as const,
						retryAfterMs: null,
						safeToRepublishAfterSubmission: true,
					},
				};
			},
		};
		const { attempt, store } = createAttemptHarness(platform);

		await expect(
			attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-1" },
				signal: new AbortController().signal,
			}),
		).resolves.toMatchObject({ kind: "retry_scheduled" });
		expect(await store.inspect("attempt-1")).toMatchObject({
			attempt: { phase: "failed", outcome: "failed" },
			socialPost: { status: "scheduled" },
		});
	});

	test("aborting owned work releases it without recording a provider failure", async () => {
		const controller = new AbortController();
		controller.abort();
		const { attempt, store } = createAttemptHarness();

		await expect(
			attempt.execute({
				attempt: { attemptId: "attempt-1", claimId: "claim-1" },
				signal: controller.signal,
			}),
		).resolves.toEqual({
			kind: "interrupted",
			attemptId: "attempt-1",
			socialPostId: "post-1",
		});
		expect(await store.inspect("attempt-1")).toMatchObject({
			attempt: { phase: "claimed", outcome: null },
			socialPost: { status: "publishing" },
			claim: null,
		});
	});

	test("preserves phase age across repeated provider-processing checks", async () => {
		const phaseStartedAt = new Date("2026-08-28T09:55:00.000Z");
		const processingSeed: PublicationAttemptSeed = structuredClone(seed);
		processingSeed.attempt.phase = "processing";
		processingSeed.attempt.phaseStartedAt = phaseStartedAt;
		processingSeed.sealedCheckpoint = "sealed:{}";
		processingSeed.checkpointKind = "provider_processing";
		const deterministic = createDeterministicPublicationPlatform([]);
		const platform = {
			...deterministic,
			async reconcile() {
				return {
					kind: "pending",
					receiptId: "provider-processing-1",
					operation: { kind: "provider_processing", state: {} },
					nextCheckAt: new Date("2026-08-28T10:01:00.000Z"),
				} as const;
			},
		};
		const { attempt, store, metrics } = createAttemptHarness(
			platform,
			processingSeed,
		);

		await attempt.execute({
			attempt: { attemptId: "attempt-1", claimId: "claim-1" },
			signal: new AbortController().signal,
		});

		expect((await store.inspect("attempt-1"))?.attempt.phaseStartedAt).toEqual(
			phaseStartedAt,
		);
		expect(metrics).toContainEqual(
			expect.objectContaining({
				name: "social_publication_pending_age_ms",
				value: 310_000,
			}),
		);
	});
});

test("inbox acceptance settles delivery without a published event or another upload", async () => {
	const platform = createDeterministicPublicationPlatform([
		{
			kind: "accepted",
			receipt: {
				receiptId: "upload-1",
				platformPostId: null,
				externalUrl: null,
				deliveryMode: "tiktok_inbox",
			},
		},
	]);
	const { attempt, store } = createAttemptHarness(platform, {
		...seed,
		frozen: {
			...seed.frozen,
			platform: "tiktok",
			deliveryMode: "tiktok_inbox",
			providerSettings: { deliveryMode: "tiktok_inbox" },
		},
	});
	const request = {
		attempt: { attemptId: "attempt-1", claimId: "claim-1" },
		signal: new AbortController().signal,
	};
	expect(await attempt.execute(request)).toMatchObject({
		kind: "inbox_delivered",
	});
	expect(await attempt.execute(request)).toMatchObject({
		kind: "inbox_delivered",
	});
	expect(await store.inspect("attempt-1")).toMatchObject({
		socialPost: { status: "inbox_delivered" },
		analyticsIntent: null,
		claim: null,
		attempt: { phase: "succeeded" },
	});
});
