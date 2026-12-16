import {appendPublicationDispatch} from "./publication-dispatch";
import { readExecutionAdmission, assertExecutionAdmissionOpen } from "./execution-admission";
import { lockPublicationPost } from "./publication-locks";
import { readServiceEnvironment } from "./runtime-environment";
import { workspaceService } from "./workspace.service";
import { accessibleProjectWhere } from "./project-access";
import { randomUUID } from "node:crypto";
import { getOperationReceiptExecutor } from "./operation-receipt-runtime";
import type { IntegrationMutation } from "./operation-receipt";
import { Prisma, type SocialPlatform } from "@prisma/client";
import {
  confirmSocialPublicationSchema,
  recheckSocialPublicationSchema,
  republishSocialPublicationSchema,
  type ConfirmSocialPublicationInput,
  type RecheckSocialPublicationInput,
  type RepublishSocialPublicationInput,
  type SocialPublicationAction,
  type WorkspaceAccessRole,
  type WorkspaceAccessStatus,
  workspaceAllowsCapability,
} from "@narriflow/validators";
import { combineLatestCaptures, latestCaptureInclude } from "./performance-summary";
import { structuredSocialPublicationMetrics } from "./social-publication-observability";
import { emitSocialPostFinished } from "./social-post-finished";
import { parseSocialPublicationAttemptBudget, parseSocialPublicationReconciliationBudget, SOCIAL_PROVIDER_API_VERSIONS } from "./social-publication-config";
import { socialOAuthService } from "./social-oauth.service";
import { requirePlanFeature } from "./plan-features";
import { hasCustomThumbnail, requirePublishableSocialAccount } from "./social-account-eligibility";
import {
  ExpectedDomainFailureError,
  type ExpectedDomainFailureCatalog,
} from "./expected-domain-failure";
import { requirePrisma } from "./require-prisma";


type SocialPublicationActionRow = {
  status: string;
  errorCode: string | null;
  updatedAt?: Date;
  socialAccount?: { status?: string; updatedAt?: Date } | null;
  workspace?: { status?: string } | null;
};

/** A retry reuses the frozen post, so these failures would only repeat. */
const FROZEN_POST_FAILURES = new Set([
  "tiktok_privacy_setting_changed",
  "tiktok_creator_setting_changed",
  "tiktok_creator_account_changed",
  "tiktok_publication_invalid",
  "publication_frozen_media_missing",
  "publication_capability_version_mismatch",
  "publication_media_capability_mismatch",
]);

/** Every action the post's state allows, before the requesting member's role is considered. */
function stateAllowedActions(row: SocialPublicationActionRow): SocialPublicationAction[] {
  const failureNamesAccount =
    row.errorCode === "social_account_reconnect_required" ||
    row.errorCode?.includes("authentication") ||
    row.errorCode?.includes("permission");
  // The stored code describes the moment the post failed. A later account
  // change may have fixed it, and another failed attempt is the only cost of
  // being wrong, so the account's current state decides.
  const accountChangedSinceFailure =
    row.updatedAt !== undefined &&
    row.socialAccount?.updatedAt !== undefined &&
    row.socialAccount.updatedAt > row.updatedAt;
  const reconnectRequired =
    (row.socialAccount?.status !== undefined &&
      row.socialAccount.status !== "active") ||
    (failureNamesAccount && !accountChangedSinceFailure);
  if (
    row.status === "draft" ||
    row.status === "preparing_video" ||
    row.status === "scheduled"
  ) {
    return ["cancel"];
  }
  if (row.status === "needs_attention") {
    if (reconnectRequired) return ["confirm_published", "reconnect_account"];
    const actions: SocialPublicationAction[] = ["confirm_published"];
    if (row.socialAccount?.status === "active") actions.unshift("recheck");
    if (
      row.socialAccount?.status === "active" &&
      row.workspace?.status === "active"
    ) {
      actions.push("publish_again");
    } else if (row.socialAccount && row.socialAccount.status !== "active") {
      actions.push("reconnect_account");
    }
    return actions;
  }
  if (row.status === "failed" && reconnectRequired) return ["reconnect_account"];
  if (row.status === "posted" && reconnectRequired) return ["reconnect_account"];
  if (row.status !== "failed") return [];
  return row.socialAccount?.status === "active" &&
    row.workspace?.status === "active" &&
    !FROZEN_POST_FAILURES.has(row.errorCode ?? "")
    ? ["retry", "schedule_again"]
    : ["schedule_again"];
}

/** Whether the post needs its account reconnected, whoever is looking. */
export function socialPublicationReconnectRequired(
  row: SocialPublicationActionRow,
): boolean {
  return stateAllowedActions(row).includes("reconnect_account");
}

/**
 * The actions the requesting member may perform on this post: the post's state
 * narrowed by their capabilities (the same ones the mutations enforce).
 */
export function allowedSocialPublicationActions(
  row: SocialPublicationActionRow,
  actor: { role: WorkspaceAccessRole; status: WorkspaceAccessStatus },
): SocialPublicationAction[] {
  if (!workspaceAllowsCapability(actor, "publishing.manage")) return [];
  const canReconnect = workspaceAllowsCapability(actor, "social.manage");
  return stateAllowedActions(row).filter(
    (action) => action !== "reconnect_account" || canReconnect,
  );
}

const SOCIAL_PUBLICATION_RECOVERY_FAILURES = {
  social_publication_not_found: "missing",
  social_publication_forbidden: "forbidden",
  social_publication_transition_conflict: "conflict",
  social_publication_recheck_unavailable: "unavailable",
  social_publication_republish_blocked: "conflict",
  social_publication_reference_invalid: "invalid",
} as const satisfies ExpectedDomainFailureCatalog<string>;

export type SocialPublicationRecoveryErrorCode = keyof typeof SOCIAL_PUBLICATION_RECOVERY_FAILURES;

export class SocialPublicationRecoveryError extends ExpectedDomainFailureError<SocialPublicationRecoveryErrorCode> {
  constructor(
    code: SocialPublicationRecoveryErrorCode,
    message: string,
  ) {
    super({ code, kind: SOCIAL_PUBLICATION_RECOVERY_FAILURES[code], message });
    this.name = "SocialPublicationRecoveryError";
  }
}

function assertPlatformUrl(platform: SocialPlatform, raw: string | null | undefined) {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SocialPublicationRecoveryError(
      "social_publication_reference_invalid",
      "The published URL is not valid",
    );
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const hosts: Record<SocialPlatform, readonly string[]> = {
    youtube_shorts: ["youtube.com", "youtu.be"],
    instagram_reels: ["instagram.com"],
    facebook_reels: ["facebook.com", "fb.watch"],
    tiktok: ["tiktok.com"],
    linkedin: ["linkedin.com"],
    x: ["x.com", "twitter.com"],
  };
  if (url.protocol !== "https:" || !hosts[platform].includes(host)) {
    throw new SocialPublicationRecoveryError(
      "social_publication_reference_invalid",
      `The published URL must point to the selected ${platform} account`,
    );
  }
  return url.toString();
}

function normalizedHandle(raw: string | null | undefined) {
  return raw?.trim().replace(/^@/, "").toLowerCase() || null;
}

function platformPostReference(platform: SocialPlatform, url: URL) {
  const segments = url.pathname.split("/").filter(Boolean);
  if (platform === "x" && segments[1] === "status" && segments[2]) {
    return { reference: segments[2], owner: normalizedHandle(segments[0]) };
  }
  if (platform === "tiktok" && segments[1] === "video" && segments[2]) {
    return { reference: segments[2], owner: normalizedHandle(segments[0]) };
  }
  if (
    platform === "youtube_shorts" &&
    ((segments[0] === "shorts" && segments[1]) ||
      (segments[0] === "watch" && url.searchParams.get("v")) ||
      (url.hostname.toLowerCase().replace(/^www\./, "") === "youtu.be" && segments[0]))
  ) {
    return {
      reference: segments[0] === "shorts"
        ? segments[1]!
        : url.searchParams.get("v") ?? segments[0]!,
      owner: null,
    };
  }
  if (platform === "instagram_reels" && ["reel", "p"].includes(segments[0] ?? "") && segments[1]) {
    return { reference: segments[1], owner: null };
  }
  if (platform === "linkedin" && segments[0] === "feed" && segments[1] === "update" && segments[2]) {
    return { reference: segments[2], owner: null };
  }
  throw new SocialPublicationRecoveryError(
    "social_publication_reference_invalid",
    "The published URL must identify one post on the selected platform",
  );
}

export async function validateSocialPublicationEvidence(input: {
  platform: SocialPlatform;
  externalUrl: string | null | undefined;
  accountHandle: string | null | undefined;
  accountProviderId?: string | null;
  providerReference?: string | null;
  accessToken?: string | null;
  scopes?: readonly string[];
  validateOwnership?: boolean;
  request?: typeof fetch;
}) {
  const externalUrl = assertPlatformUrl(input.platform, input.externalUrl);
  const fromUrl = externalUrl
    ? platformPostReference(input.platform, new URL(externalUrl))
    : null;
  const accountHandle = normalizedHandle(input.accountHandle);
  if (fromUrl?.owner && accountHandle && fromUrl.owner !== accountHandle) {
    throw new SocialPublicationRecoveryError(
      "social_publication_reference_invalid",
      "The published URL does not belong to the selected social account",
    );
  }
  const reference = input.providerReference ?? fromUrl?.reference ?? null;
  if (
    input.providerReference &&
    fromUrl?.reference &&
    input.providerReference !== fromUrl.reference
  ) {
    throw new SocialPublicationRecoveryError(
      "social_publication_reference_invalid",
      "The platform URL and provider reference identify different posts",
    );
  }
  if (!input.validateOwnership || !reference || !input.accessToken) {
    return { externalUrl, ownershipValidated: false };
  }
  const request = input.request ?? fetch;
	if (input.platform === "youtube_shorts" && input.accountProviderId) {
		const response = await request(
			`https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${encodeURIComponent(reference)}`,
			{
				headers: { Authorization: `Bearer ${input.accessToken}` },
				signal: AbortSignal.timeout(10_000),
			},
		).catch(() => null);
		if (response?.ok) {
			const body = (await response.json()) as {
				items?: Array<{ id?: string; snippet?: { channelId?: string } }>;
			};
			const video = body.items?.find((item) => item.id === reference);
			if (video?.snippet?.channelId !== input.accountProviderId) {
				throw new SocialPublicationRecoveryError(
					"social_publication_reference_invalid",
					"The provider reports that this video belongs to another channel",
				);
			}
			return { externalUrl, ownershipValidated: true };
		}
	}
	if (
		input.platform === "instagram_reels" &&
		input.accountProviderId &&
		input.providerReference &&
		/^\d+$/.test(reference)
	) {
		const response = await request(
			`https://graph.facebook.com/${SOCIAL_PROVIDER_API_VERSIONS.instagram_reels}/${encodeURIComponent(reference)}?${new URLSearchParams({ fields: "id,owner,permalink", access_token: input.accessToken })}`,
			{ signal: AbortSignal.timeout(10_000) },
		).catch(() => null);
		if (response?.ok) {
			const body = (await response.json()) as {
				id?: string;
				owner?: { id?: string };
			};
			if (body.id !== reference || body.owner?.id !== input.accountProviderId) {
				throw new SocialPublicationRecoveryError(
					"social_publication_reference_invalid",
					"The provider reports that this post belongs to another Instagram account",
				);
			}
			return { externalUrl, ownershipValidated: true };
		}
	}
  if (
    input.platform === "x" &&
    input.scopes?.includes("tweet.read") &&
    input.scopes.includes("users.read") &&
    accountHandle
  ) {
    const response = await request(
      `https://api.x.com/2/tweets/${encodeURIComponent(reference)}?expansions=author_id&user.fields=username`,
      {
        headers: { Authorization: `Bearer ${input.accessToken}` },
        signal: AbortSignal.timeout(10_000),
      },
    ).catch(() => null);
    if (response?.ok) {
      const body = (await response.json()) as {
        data?: { author_id?: string };
        includes?: { users?: Array<{ id?: string; username?: string }> };
      };
      const author = body.includes?.users?.find(
        (user) => user.id && user.id === body.data?.author_id,
      );
      if (normalizedHandle(author?.username) !== accountHandle) {
        throw new SocialPublicationRecoveryError(
          "social_publication_reference_invalid",
          "The provider reports that this post belongs to another account",
        );
      }
      return { externalUrl, ownershipValidated: true };
    }
  }
  if (
    input.platform === "tiktok" &&
    input.scopes?.includes("video.list")
  ) {
    const response = await request(
      "https://open.tiktokapis.com/v2/video/query/?fields=id",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ filters: { video_ids: [reference] } }),
        signal: AbortSignal.timeout(10_000),
      },
    ).catch(() => null);
    if (response?.ok) {
      const body = (await response.json()) as { data?: { videos?: Array<{ id?: string }> } };
      if (body.data?.videos?.some((video) => video.id === reference) !== true) {
        throw new SocialPublicationRecoveryError(
          "social_publication_reference_invalid",
          "The provider did not find this post on the selected account",
        );
      }
      return { externalUrl, ownershipValidated: true };
    }
  }
  return {
    externalUrl,
    ownershipValidated: false,
  };
}

/** Locks and loads the post with its latest attempt, which is absent for a post that failed before execution created one. */
async function loadRecoveryPost(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; projectId?: string; socialPostId: string; actorUserId: string },
) {
  await lockPublicationPost(tx,input.socialPostId);
  const workspace=await tx.workspace.findUnique({where:{id:input.workspaceId},select:{ownerUserId:true,status:true}});
  const actor=await tx.user.findUnique({where:{id:input.actorUserId},select:{deletedAt:true}});
  const member=await tx.workspaceMember.findUnique({where:{workspaceId_userId:{workspaceId:input.workspaceId,userId:input.actorUserId}},select:{role:true}});
  const role=workspace?.ownerUserId===input.actorUserId?"owner":member?.role;
  if(!workspace||!actor||actor.deletedAt||!member||!role||!workspaceAllowsCapability({role,status:workspace.status},"publishing.manage"))throw new SocialPublicationRecoveryError("social_publication_forbidden","Publishing access changed before recovery committed");
  const post = await tx.socialPost.findFirst({
    where: {
      id: input.socialPostId,
      workspaceId: input.workspaceId,
      project: { workspaceId: input.workspaceId, ...accessibleProjectWhere() },
      ...(input.projectId ? { projectId: input.projectId } : {}),
    },
    include: {
      workspace: { select: { status: true } },
      socialAccount: { select: { status: true, handle: true } },
      frozenState: true,
      publicationAttempts: {
        orderBy: [{ attemptNumber: "desc" }, { createdAt: "desc" }],
        take: 1,
        include: { receipt: true },
      },
    },
  });
  if (!post || !post.frozenState) {
    throw new SocialPublicationRecoveryError(
      "social_publication_not_found",
      "Social publication was not found",
    );
  }
  return { post, attempt: post.publicationAttempts[0], frozen: post.frozenState };
}

async function loadRecoveryTarget(
  tx: Prisma.TransactionClient,
  input: { workspaceId: string; projectId?: string; socialPostId: string; actorUserId: string },
) {
  const { post, attempt, frozen } = await loadRecoveryPost(tx, input);
  if (!attempt) {
    throw new SocialPublicationRecoveryError(
      "social_publication_not_found",
      "Social publication was not found",
    );
  }
  return { post, attempt, frozen };
}

/** Whether Try again may start the post's first attempt: it failed before
 * execution created one, so nothing was ever submitted. Posts with an attempt
 * keep the replacement-attempt path. */
export function retryStartsFirstAttempt(
  post: { status: string },
  attempt: unknown,
  from: "needs_attention" | "failed",
) {
  return from === "failed" && !attempt && post.status === "failed";
}

/** The attempt a manual retry or republish starts. A post that failed before
 * execution created any attempt gets attempt 1, with the key execution itself
 * would have used; the actor is recorded either way, so the retry runs as the
 * person who asked for it and not as whoever first confirmed the post. */
export function replacementAttemptData(input: {
  id: string;
  postId: string;
  frozenStateId: string;
  prior: { id: string; attemptNumber: number; idempotencyKey: string } | undefined;
  actorUserId: string;
  decisionId: string;
  now: Date;
  budget: ReturnType<typeof parseSocialPublicationAttemptBudget>;
}) {
  const { prior, budget } = input;
  return {
    id: input.id,
    socialPostId: input.postId,
    frozenStateId: input.frozenStateId,
    attemptNumber: prior ? prior.attemptNumber + 1 : 1,
    priorAttemptId: prior?.id ?? null,
    executionActorUserId: input.actorUserId,
    idempotencyKey: prior ? `${prior.idempotencyKey}:manual:${input.decisionId}` : `publication:${input.postId}:1`,
    phase: "retry_scheduled" as const,
    nextActionAt: input.now,
    // The same limits execution gives an attempt it creates itself.
    processingDeadline: new Date(input.now.getTime() + budget.processingDeadlineMs),
    reconciliationDeadline: new Date(input.now.getTime() + budget.reconciliationDeadlineMs),
    providerCallCeiling: budget.providerCallBudget,
    nativeStartCeiling: budget.nativeStartCeiling,
  };
}

/** Starts a new attempt on the same frozen post. An unknown outcome needs the
 * person's reason and duplicate acknowledgement; a failed post has no provider
 * post to duplicate, so it needs neither. */
async function startReplacementAttempt(
  input: {
    workspaceId: string;
    projectId?: string;
    actorUserId: string;
    socialPostId: string;
    now?: Date;
    mutation?: IntegrationMutation;
  },
  from: "needs_attention" | "failed",
  parsed: { reason: string; duplicateRiskAcknowledged: boolean },
) {
  const actor = await workspaceService.requireActor(input.actorUserId, input.workspaceId, "publishing.manage");
  // Publishing again is a new submission, so it needs the plan; recheck and confirm do not.
  requirePlanFeature(actor.pricingTier, "publishing.schedule");
  const now = input.now ?? new Date();
  const mutate = async (tx: Prisma.TransactionClient) => {
    const admission=await readExecutionAdmission(tx);
    const { post, attempt, frozen } = await loadRecoveryPost(tx, input);
    assertExecutionAdmissionOpen(admission);
    const firstAttempt = retryStartsFirstAttempt(post, attempt, from);
    if (!attempt && !firstAttempt) {
      throw new SocialPublicationRecoveryError(
        "social_publication_not_found",
        "Social publication was not found",
      );
    }
    if (
      post.status !== from ||
      (attempt && attempt.phase !== from) ||
      post.workspace?.status !== "active" ||
      post.socialAccount?.status !== "active"
    ) {
      throw new SocialPublicationRecoveryError(
        "social_publication_republish_blocked",
        "Publishing again is blocked until the workspace and social account are active",
      );
    }
    if (from === "failed" && FROZEN_POST_FAILURES.has(post.errorCode ?? "")) {
      throw new SocialPublicationRecoveryError(
        "social_publication_republish_blocked",
        "This post would fail the same way again. Schedule it again instead",
      );
    }
    if (post.socialAccountId) {
      await requirePublishableSocialAccount(tx, { workspaceId: input.workspaceId, accountId: post.socialAccountId, tier: actor.pricingTier });
    }
    const frozenSettings = frozen.providerSettings && typeof frozen.providerSettings === "object" && !Array.isArray(frozen.providerSettings)
      ? (frozen.providerSettings as Prisma.JsonObject) : {};
    if (hasCustomThumbnail(frozenSettings)) requirePlanFeature(actor.pricingTier, "publishing.customThumbnails");
    const decisionId = randomUUID();
    const nextAttemptId = randomUUID();
    // A post that failed before any attempt existed has nothing to fence.
    if (attempt) {
      const fencedAttempt = await tx.socialPublicationAttempt.updateMany({
        where: { id: attempt.id, phase: from },
        data: { operationLookupHash: null },
      });
      if (fencedAttempt.count !== 1) {
        throw new SocialPublicationRecoveryError(
          "social_publication_transition_conflict",
          "The publication changed before Publish again completed",
        );
      }
    }
    const updated = await tx.socialPost.updateMany({
      where: { id: post.id, status: from },
      data: {
        status: "scheduled",
        generation:{increment:1},
        errorCode: null,
        errorDisposition: null,
        nextAttemptAt: now,
      },
    });
    if (updated.count !== 1) {
      throw new SocialPublicationRecoveryError(
        "social_publication_transition_conflict",
        "The publication changed before Publish again completed",
      );
    }
    await tx.socialPublicationAttempt.create({
      data: replacementAttemptData({
        id: nextAttemptId,
        postId: post.id,
        frozenStateId: frozen.id,
        prior: attempt,
        actorUserId: input.actorUserId,
        decisionId,
        now,
        budget: parseSocialPublicationAttemptBudget(readServiceEnvironment()),
      }),
    });
    await tx.publicationManualDecision.create({
      data: {
        id: decisionId,
        socialPostId: post.id,
        attemptId: attempt?.id ?? nextAttemptId,
        workspaceId: input.workspaceId,
        actorUserId: input.actorUserId,
        kind: "republish_requested",
        reason: parsed.reason,
      },
    });
    await appendPublicationDispatch(tx,post.id,{dueAt:now});
    return {
      socialPostId: post.id,
      priorAttemptId: attempt?.id ?? null,
      attemptId: nextAttemptId,
      status: "scheduled" as const,
    };
  };
  const accepted = input.mutation
    ? await getOperationReceiptExecutor().execute({
        identity: {
          workspaceId: input.workspaceId,
          actorUserId: input.actorUserId,
          command: "publish_social_publication_again",
          clientIdempotencyKey: input.mutation.clientIdempotencyKey,
        },
        input: {
          socialPostId: input.socialPostId,
          projectId: input.projectId ?? null,
          ...parsed,
        },
        authorize: async () => {
          await workspaceService.requireActor(
            input.actorUserId,
            input.workspaceId,
            "publishing.manage",
          );
        },
        beforeAccept: input.mutation.beforeAccept,
        mutate: async (tx) => {
          const value = await mutate(tx);
          return {
            resourceType: "social_post",
            resourceId: value.socialPostId,
            value,
          };
        },
      })
    : { value: await requirePrisma().$transaction(mutate), replayed: false };
  const result = accepted.value;
  if (accepted.replayed) input.mutation?.onReplay?.();
  if (!accepted.replayed)
    structuredSocialPublicationMetrics.observe("social_publication_manual_decisions_total", 1, {
      decision: "publish_again",
    });
  return result;
}

export const socialPublicationRecovery = {
  async inspect(input: {
    actorUserId: string;
    workspaceId: string;
    projectId?: string;
    socialPostId: string;
  }) {
    const actor = await workspaceService.requireActor(input.actorUserId, input.workspaceId, "content.view");
    const post = await requirePrisma().socialPost.findFirst({
      where: {
        id: input.socialPostId,
        workspaceId: input.workspaceId,
        project: { workspaceId: input.workspaceId, ...accessibleProjectWhere() },
        ...(input.projectId ? { projectId: input.projectId } : {}),
      },
      select: {
        id: true,
        projectId: true,
        platform: true,
        status: true,
        scheduledFor: true,
        postedAt: true,
        externalUrl: true,
        errorCode: true,
        errorDisposition: true,
        nextAttemptAt: true,
        workspace: { select: { status: true } },
        socialAccount: { select: { status: true, updatedAt: true } },
        trackedVideos: latestCaptureInclude,
        publicationAttempts: {
          orderBy: [{ attemptNumber: "desc" }, { createdAt: "desc" }],
          select: {
            id: true,
            attemptNumber: true,
            priorAttemptId: true,
            phase: true,
            outcome: true,
            failureCode: true,
            failureDisposition: true,
            nextActionAt: true,
            providerCallCount: true,
            startedAt: true,
            terminalAt: true,
            receipt: {
              select: {
                platformPostId: true,
                externalUrl: true,
                providerProcessingStatus: true,
                providerProcessingFailureCode: true,
                providerVisibility: true,
                enrichedAt: true,
                createdAt: true,
              },
            },
            manualDecisions: {
              orderBy: { createdAt: "desc" },
              select: {
                kind: true,
                reason: true,
                evidenceKind: true,
                ownershipValidated: true,
                createdAt: true,
              },
            },
          },
        },
      },
    });
    if (!post) {
      throw new SocialPublicationRecoveryError(
        "social_publication_not_found",
        "Social publication was not found",
      );
    }
    const { workspace, socialAccount, trackedVideos, ...facts } = post;
    return {
      ...facts,
      latestMetrics: combineLatestCaptures(trackedVideos),
      allowedActions: allowedSocialPublicationActions(
        { ...post, workspace, socialAccount },
        actor,
      ),
    };
  },

  async recheck(
    input: {
      workspaceId: string;
      projectId?: string;
      actorUserId: string;
      socialPostId: string;
      now?: Date;
      mutation?: IntegrationMutation;
    } & RecheckSocialPublicationInput,
  ) {
    await workspaceService.requireActor(input.actorUserId, input.workspaceId, "publishing.manage");
    const parsed = recheckSocialPublicationSchema.parse({
      reason: input.reason,
    });
    const now = input.now ?? new Date();
    const mutate = async (tx: Prisma.TransactionClient) => {
      const { post, attempt } = await loadRecoveryTarget(tx, input);
      if (
        post.status !== "needs_attention" ||
        attempt.phase !== "needs_attention" ||
        post.socialAccount?.status !== "active"
      ) {
        throw new SocialPublicationRecoveryError(
          "social_publication_recheck_unavailable",
          "This publication can no longer be rechecked with the existing provider operation",
        );
      }
      const budget = parseSocialPublicationReconciliationBudget(readServiceEnvironment());
      const renewWindow = attempt.reconciliationDeadline <= now ||
        attempt.providerCallCount >= budget.providerCallBudget ||
        attempt.failureCode === "publication_provider_call_budget_exhausted";
      const renewNative=renewWindow||attempt.nativeStartCount>=attempt.nativeStartCeiling;
      const updatedPost = await tx.socialPost.updateMany({
        where: { id: post.id, status: "needs_attention" },
        data: { status: "reconciling", nextAttemptAt: now, generation:{increment:1} },
      });
      const updatedAttempt = await tx.socialPublicationAttempt.updateMany({
        where: { id: attempt.id, phase: "needs_attention" },
        data: {
          phase: "reconciling",
          phaseStartedAt: now,
          outcome: "unknown",
          nextActionAt: now,
          terminalAt: null,
          executionActorUserId:input.actorUserId,
          ...(renewNative ? {nativeStartRound:{increment:1},nativeStartCount:0} : {}),
          ...(renewWindow ? {
            reconciliationDeadline: new Date(now.getTime() + budget.reconciliationDeadlineMs),
            providerCallCount: 0,
          } : {}),
        },
      });
      if (updatedPost.count !== 1 || updatedAttempt.count !== 1) {
        throw new SocialPublicationRecoveryError(
          "social_publication_transition_conflict",
          "The publication changed while the recheck was requested",
        );
      }
      await tx.publicationManualDecision.create({
        data: {
          socialPostId: post.id,
          attemptId: attempt.id,
          workspaceId: input.workspaceId,
          actorUserId: input.actorUserId,
          kind: "recheck_requested",
          reason: parsed.reason,
          executionBudgetAudit:{kind:renewNative?"native_round_renewal":"native_recheck_authority",previousRound:attempt.nativeStartRound,round:attempt.nativeStartRound+(renewNative?1:0),previousNativeStartCount:attempt.nativeStartCount,ceiling:attempt.nativeStartCeiling,previousActorUserId:attempt.executionActorUserId,actorUserId:input.actorUserId},
        },
      });
      await appendPublicationDispatch(tx,post.id,{dueAt:now});
      return {
        socialPostId: post.id,
        attemptId: attempt.id,
        status: "reconciling" as const,
      };
    };
    const accepted = input.mutation
      ? await getOperationReceiptExecutor().execute({
          identity: {
            workspaceId: input.workspaceId,
            actorUserId: input.actorUserId,
            command: "recheck_social_publication",
            clientIdempotencyKey: input.mutation.clientIdempotencyKey,
          },
          input: {
            socialPostId: input.socialPostId,
            projectId: input.projectId ?? null,
            ...parsed,
          },
          authorize: async () => {
            await workspaceService.requireActor(
              input.actorUserId,
              input.workspaceId,
              "publishing.manage",
            );
          },
          beforeAccept: input.mutation.beforeAccept,
          mutate: async (tx) => {
            const value = await mutate(tx);
            return {
              resourceType: "social_post",
              resourceId: value.socialPostId,
              value,
            };
          },
        })
      : { value: await requirePrisma().$transaction(mutate), replayed: false };
    const result = accepted.value;
    if (accepted.replayed) input.mutation?.onReplay?.();
    if (!accepted.replayed)
      structuredSocialPublicationMetrics.observe("social_publication_manual_decisions_total", 1, {
        decision: "recheck_requested",
      });
    return result;
  },

  async confirmPublished(
    input: {
      workspaceId: string;
      projectId?: string;
      actorUserId: string;
      socialPostId: string;
      now?: Date;
      mutation?: IntegrationMutation;
    } & ConfirmSocialPublicationInput,
  ) {
    await workspaceService.requireActor(input.actorUserId, input.workspaceId, "publishing.manage");
    const parsed = confirmSocialPublicationSchema.parse({
      reason: input.reason,
      evidenceKind: input.evidenceKind,
      providerReference: input.providerReference,
      externalUrl: input.externalUrl,
    });
    const now = input.now ?? new Date();
    const loadEvidenceTarget = () =>
      requirePrisma().socialPost.findFirst({
        where: {
          id: input.socialPostId,
          workspaceId: input.workspaceId,
          project: {
            workspaceId: input.workspaceId,
            ...accessibleProjectWhere(),
          },
          ...(input.projectId ? { projectId: input.projectId } : {}),
        },
        select: {
          platform: true,
          socialAccountId: true,
          socialAccount: { select: { handle: true } },
        },
      });
    let evidenceTarget!: NonNullable<Awaited<ReturnType<typeof loadEvidenceTarget>>>;
    let evidence: Awaited<ReturnType<typeof validateSocialPublicationEvidence>>;
    const prepare = async () => {
      const loaded = await loadEvidenceTarget();
      if (!loaded)
        throw new SocialPublicationRecoveryError(
          "social_publication_not_found",
          "Social publication was not found",
        );
      evidenceTarget = loaded;
      const account = evidenceTarget.socialAccountId
        ? await socialOAuthService
            .getPublishAccount(evidenceTarget.socialAccountId)
            .catch(() => null)
        : null;
      evidence = await validateSocialPublicationEvidence({
        platform: evidenceTarget.platform,
        externalUrl: parsed.externalUrl,
        providerReference: parsed.providerReference,
        accountHandle: evidenceTarget.socialAccount?.handle,
        accountProviderId: account?.providerAccountId,
        accessToken: account?.accessToken,
        scopes: account?.scopes,
        validateOwnership: parsed.evidenceKind !== "manual_unvalidated",
      });
      if (parsed.evidenceKind !== "manual_unvalidated" && !evidence.ownershipValidated) {
        throw new SocialPublicationRecoveryError(
          "social_publication_reference_invalid",
          "Narriflow could not validate this evidence against the selected account; use manual unvalidated evidence to record an explicit operator override",
        );
      }
    };
    const mutate = async (tx: Prisma.TransactionClient) => {
      const { post, attempt } = await loadRecoveryTarget(tx, input);
      if (post.status !== "needs_attention" || attempt.phase !== "needs_attention") {
        throw new SocialPublicationRecoveryError(
          "social_publication_transition_conflict",
          "The publication changed before it could be confirmed",
        );
      }
      if (
        post.platform !== evidenceTarget.platform ||
        post.socialAccountId !== evidenceTarget.socialAccountId
      ) {
        throw new SocialPublicationRecoveryError(
          "social_publication_transition_conflict",
          "The publication account changed while evidence was validated",
        );
      }
      const { externalUrl, ownershipValidated } = evidence;
      const decisionId = randomUUID();
      const receiptId = `manual:${decisionId}`;
      const updatedPost = await tx.socialPost.updateMany({
        where: { id: post.id, status: "needs_attention" },
        data: {
          status: "posted",
          postedAt: now,
          externalUrl,
          errorCode: null,
          errorDisposition: null,
          nextAttemptAt: null,
        },
      });
      const updatedAttempt = await tx.socialPublicationAttempt.updateMany({
        where: { id: attempt.id, phase: "needs_attention" },
        data: {
          phase: "succeeded",
          outcome: "accepted",
          failureCode: null,
          failureDisposition: null,
          terminalAt: now,
        },
      });
      if (updatedPost.count !== 1 || updatedAttempt.count !== 1) {
        throw new SocialPublicationRecoveryError(
          "social_publication_transition_conflict",
          "The publication changed before it could be confirmed",
        );
      }
      await tx.providerReceipt.create({
        data: {
          attemptId: attempt.id,
          platform: post.platform,
          receiptId,
          platformPostId: parsed.providerReference ?? null,
          externalUrl,
        },
      });
      await tx.publicationAnalyticsIntent.upsert({
        where: { attemptId: attempt.id },
        create: {
          attemptId: attempt.id,
          socialPostId: post.id,
          projectId: post.projectId,
          kind: "social_posted_manual",
          payload: { evidenceKind: parsed.evidenceKind },
          deliveredAt: now,
        },
        update: {},
      });
      await tx.projectAnalyticsEvent.create({
        data: {
          projectId: post.projectId,
          clipId: post.clipId,
          type: "social_posted",
          platform: post.platform,
          metadata: {
            socialPostId: post.id,
            attemptId: attempt.id,
            evidenceKind: parsed.evidenceKind,
            manuallyConfirmed: true,
          },
        },
      });
      await tx.publicationManualDecision.create({
        data: {
          id: decisionId,
          socialPostId: post.id,
          attemptId: attempt.id,
          workspaceId: input.workspaceId,
          actorUserId: input.actorUserId,
          kind: "confirmed_published",
          reason: parsed.reason,
          evidenceKind: parsed.evidenceKind,
          providerReference: parsed.providerReference ?? null,
          externalUrl,
          ownershipValidated,
        },
      });
      await emitSocialPostFinished(tx, { socialPostId: post.id, attemptId: attempt.id });
      return {
        socialPostId: post.id,
        attemptId: attempt.id,
        status: "posted" as const,
        evidence: ownershipValidated ? ("provider_validated" as const) : ("manual" as const),
        ownershipValidated,
        externalUrl,
      };
    };
    const accepted = input.mutation
      ? await getOperationReceiptExecutor().execute({
          identity: {
            workspaceId: input.workspaceId,
            actorUserId: input.actorUserId,
            command: "confirm_social_publication",
            clientIdempotencyKey: input.mutation.clientIdempotencyKey,
          },
          input: {
            socialPostId: input.socialPostId,
            projectId: input.projectId ?? null,
            ...parsed,
          },
          authorize: async () => {
            await workspaceService.requireActor(
              input.actorUserId,
              input.workspaceId,
              "publishing.manage",
            );
          },
          beforeAccept: input.mutation.beforeAccept,
          prepare,
          mutate: async (tx) => {
            const value = await mutate(tx);
            return {
              resourceType: "social_post",
              resourceId: value.socialPostId,
              value,
            };
          },
        })
      : {
          value: await (async () => {
            await prepare();
            return requirePrisma().$transaction(mutate);
          })(),
          replayed: false,
        };
    const result = accepted.value;
    if (accepted.replayed) input.mutation?.onReplay?.();
    if (!accepted.replayed)
      structuredSocialPublicationMetrics.observe("social_publication_manual_decisions_total", 1, {
        decision: "confirmed_published",
        ownershipValidated: result.ownershipValidated,
      });
    if (!accepted.replayed)
      structuredSocialPublicationMetrics.observe("social_publication_receipts_total", 1, {
        platform: evidenceTarget.platform,
        source: "manual",
      });
    return result;
  },

  async publishAgain(
    input: {
      workspaceId: string;
      projectId?: string;
      actorUserId: string;
      socialPostId: string;
      now?: Date;
      mutation?: IntegrationMutation;
    } & RepublishSocialPublicationInput,
  ) {
    return startReplacementAttempt(input, "needs_attention", republishSocialPublicationSchema.parse({
      reason: input.reason,
      duplicateRiskAcknowledged: input.duplicateRiskAcknowledged,
    }));
  },

  async retryFailed(input: {
    workspaceId: string;
    projectId?: string;
    actorUserId: string;
    socialPostId: string;
    now?: Date;
    mutation?: IntegrationMutation;
  }) {
    return startReplacementAttempt(input, "failed", {
      reason: "Tried a failed post again",
      duplicateRiskAcknowledged: false,
    });
  },

};
