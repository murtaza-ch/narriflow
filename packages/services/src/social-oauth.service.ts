import {fetchSocialProvider} from "./social-provider-http";
import {readExecutionAdmission} from "./execution-admission";
import { refreshSocialAccountToken,SocialTokenRefreshError } from "./social-token-refresh";
import { TokenExchangeRejected } from "./token-exchange-rejected";
import { readServiceEnvironment } from "./runtime-environment";
import { workspaceService } from "./workspace.service";
import { parsePostingSchedule } from "./posting-schedule";
import { revokeGrantsInTransaction } from "./standing-grant";
import type { ActorScope } from "./actor-scope";
import { requireActiveCredentialActor } from "./credential-write-guard";
import { createHash, randomBytes } from "node:crypto";
import { createSealedValueCipher } from "./sealed-value-cipher";
import { Prisma } from "@prisma/client";
import {
	resolvePricingTier,
	socialPlatformSchema,
	type SocialAccountSnapshot,
	type SocialPlatform,
} from "@narriflow/validators";
import { SOCIAL_PROVIDER_CAPABILITIES } from "./social-publication-config";
import { requireWithinPlanLimit } from "./plan-features";
import { readWorkspaceLimits } from "./workspace-limits";
import {
	lockWorkspaceSocialAccounts,
	publishableSocialAccountIds,
	readPublishableSocialAccountIds,
	SOCIAL_DESTINATION_SLOT_WHERE,
} from "./social-account-eligibility";
import { requirePrisma } from "./require-prisma";

const CALLBACK_PATH = "/api/social/oauth/callback";
const DEFAULT_REDIRECT_PATH = "/settings/social-accounts";
const OAUTH_STATE_TTL_MS = 15 * 60 * 1000;
/** A publication runs up to ~5 minutes (the media CLI's 290 s ceiling), so a
 * token that expires within 6 minutes is refreshed before the publish starts. */
const TOKEN_REFRESH_WINDOW_MS = 6 * 60 * 1000;
const INSTAGRAM_PUBLISH_SCOPES = ["instagram_content_publish", "pages_show_list"];
const META_PAGE_LIMIT = 100;
const META_MAX_PAGES = 10;
const META_GRAPH_VERSION =
	SOCIAL_PROVIDER_CAPABILITIES.instagram_reels.apiVersion;

export class SocialOAuthError extends Error {
	code: string;
	/** The provider's HTTP status when the failure was an HTTP response. */
	status?: number;
	/** The OAuth `error` / `error_description` the provider answered with. */
	providerError?: string;
	providerDescription?: string;

	constructor(
		code: string,
		message: string,
		status?: number,
		provider?: { error?: string; description?: string },
	) {
		super(message);
		this.code = code;
		this.status = status;
		this.providerError = provider?.error;
		this.providerDescription = provider?.description;
	}
}

type SocialCredentialScope = ActorScope & { credentialOwnerUserId: string };

type OAuthToken = {
	accessToken: string;
	refreshToken?: string | null;
	expiresAt?: Date | null;
	scopes: string[];
};

type ConnectedAccountInput = OAuthToken & {
	providerAccountId: string;
	displayName: string;
	handle?: string | null;
	avatarUrl?: string | null;
	metadata?: Prisma.InputJsonValue;
};

export type PublishSocialAccount = {
	id: string;
	userId: string;
	platform: SocialPlatform;
	providerAccountId: string;
	displayName: string;
	handle: string | null;
	accessToken: string;
	scopes: string[];
	metadata: Prisma.JsonValue | null;
};

function requireEnv(name: string) {
	const value = readServiceEnvironment()[name]?.trim();
	if (!value) {
		throw new SocialOAuthError(
			"social_oauth_env_missing",
			`Missing required environment variable: ${name}`,
		);
	}
	return value;
}

function optionalEnv(name: string) {
	return readServiceEnvironment()[name]?.trim() || null;
}

function normalizeOrigin(origin: string) {
	return origin.replace(/\/$/, "");
}

function callbackUrl(origin: string) {
	return `${normalizeOrigin(origin)}${CALLBACK_PATH}`;
}

function base64Url(bytes: Buffer) {
	return bytes.toString("base64url");
}

function randomBase64Url(byteLength = 32) {
	return base64Url(randomBytes(byteLength));
}

function codeChallenge(verifier: string) {
	return createHash("sha256").update(verifier).digest("base64url");
}

function getTokenCryptoKey() {
	const raw = requireEnv("SOCIAL_TOKEN_ENCRYPTION_KEY");
	const decoded = Buffer.from(raw, "base64");
	if (decoded.length === 32) return decoded;
	return createHash("sha256").update(raw).digest();
}

function tokenCipher() {
	return createSealedValueCipher(
		getTokenCryptoKey(),
		() =>
			new SocialOAuthError(
				"social_token_invalid",
				"Stored social token is not in a supported format",
			),
	);
}

function encryptToken(token: string) {
	return tokenCipher().seal(token);
}

function decryptToken(encrypted: string) {
	return tokenCipher().open(encrypted);
}

export async function readSocialProviderJson(response: Response) {
	const body = await response.text();
	let parsed: unknown = null;
	if (body) {
		try {
			parsed = JSON.parse(body);
		} catch {
			parsed = body;
		}
	}

	if (!response.ok) {
		throw new SocialOAuthError(
			"social_oauth_http_failed",
			`Social provider request failed with status ${response.status}`,
			response.status,
			oauthErrorOf(parsed),
		);
	}

	return parsed;
}

/** RFC 6749 section 5.2 error body, as TikTok, Google, LinkedIn and X answer a token request. */
function oauthErrorOf(body: unknown) {
	if (!body || typeof body !== "object") return undefined;
	const { error, error_description: description } = body as Record<string, unknown>;
	if (typeof error !== "string") return undefined;
	return {
		error: error.slice(0, 100),
		description: typeof description === "string" ? description.slice(0, 300) : undefined,
	};
}

type FacebookPageCandidate = {
	id: string;
	name: string | null;
	accessToken: string;
	avatarUrl: string | null;
	tasks: string[];
};
type FacebookSelectionPayload = {
	pages: FacebookPageCandidate[];
	scopes: string[];
	expiresAt: string | null;
};

export function eligibleFacebookPages(value: unknown): FacebookPageCandidate[] {
	if (
		!value ||
		typeof value !== "object" ||
		!("data" in value) ||
		!Array.isArray(value.data)
	)
		return [];
	return value.data.flatMap((candidate) => {
		if (!candidate || typeof candidate !== "object") return [];
		const page = candidate as {
			id?: unknown;
			name?: unknown;
			access_token?: unknown;
			picture?: { data?: { url?: unknown } };
			tasks?: unknown;
		};
		if (
			typeof page.id !== "string" ||
			!page.id.trim() ||
			page.id.length > 200 ||
			typeof page.access_token !== "string" ||
			page.access_token.length > 4_096 ||
			!Array.isArray(page.tasks) ||
			!page.tasks.includes("CREATE_CONTENT")
		)
			return [];
		return [
			{
				id: page.id,
				name: typeof page.name === "string" ? page.name.slice(0, 200) : null,
				accessToken: page.access_token,
				avatarUrl:
					typeof page.picture?.data?.url === "string" &&
					page.picture.data.url.length <= 2_048
						? page.picture.data.url
						: null,
				tasks: page.tasks
					.filter((task): task is string => typeof task === "string")
					.slice(0, 32),
			},
		];
	}).slice(0, 100);
}

export function grantedFacebookScopes(value: unknown): string[] {
	if (
		!value ||
		typeof value !== "object" ||
		!("data" in value) ||
		!Array.isArray(value.data)
	)
		return [];
	return value.data.flatMap((permission) => {
		if (!permission || typeof permission !== "object") return [];
		const item = permission as { permission?: unknown; status?: unknown };
		return typeof item.permission === "string" && item.status === "granted"
			? [item.permission]
			: [];
	});
}

/** Every Page the user manages: `limit=100` per request, following Meta's
 * `paging.next` for at most `META_MAX_PAGES` requests. */
export async function readMetaPages(
	url: URL,
	transport?: typeof fetch,
): Promise<{ data: unknown[] }> {
	url.searchParams.set("limit", String(META_PAGE_LIMIT));
	const data: unknown[] = [];
	let next: string | null = url.toString();
	for (let page = 0; next && page < META_MAX_PAGES; page++) {
		const body = (await readSocialProviderJson(
			await fetchSocialProvider(next, undefined, transport),
		)) as { data?: unknown; paging?: { next?: unknown } } | null;
		if (Array.isArray(body?.data)) data.push(...body.data);
		next = typeof body?.paging?.next === "string" ? body.paging.next : null;
	}
	return { data };
}

async function postForm(
	url: string,
	body: URLSearchParams,
	headers?: Record<string, string>,
) {
	return readSocialProviderJson(
		await fetchSocialProvider(url, {
			method: "POST",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				...headers,
			},
			body,
		}),
	);
}

function scopesFrom(value: unknown) {
	if (Array.isArray(value)) {
		return value.filter((item): item is string => typeof item === "string");
	}
	if (typeof value === "string") {
		return value
			.split(/[,\s]+/)
			.map((item) => item.trim())
			.filter(Boolean);
	}
	return [];
}

function expiresAtFromSeconds(value: unknown) {
	return typeof value === "number" && Number.isFinite(value)
		? new Date(Date.now() + value * 1000)
		: null;
}

function toSnapshot(row: {
	id: string;
	platform: string;
	providerAccountId: string;
	displayName: string;
	handle: string | null;
	avatarUrl: string | null;
	scopes: string[];
	expiresAt: Date | null;
	status: string;
	postingSchedule: Prisma.JsonValue | null;
	createdAt: Date;
	updatedAt: Date;
}, publishingEligible: boolean): SocialAccountSnapshot {
	return {
		id: row.id,
		platform: row.platform as SocialPlatform,
		providerAccountId: row.providerAccountId,
		displayName: row.displayName,
		handle: row.handle,
		avatarUrl: row.avatarUrl,
		scopes: row.scopes,
		expiresAt: row.expiresAt?.toISOString() ?? null,
		status: row.status as SocialAccountSnapshot["status"],
		postingSchedule: parsePostingSchedule(row.postingSchedule),
		publishingEligible,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** Whether a failed refresh exchange could have rotated the stored tokens.
 * Google never rotates, and a 4xx from any provider is a refusal before any
 * rotation; timeouts, 5xx and unreadable answers prove nothing. */
function refreshMayHaveRotated(platform: string, error: unknown) {
	if (platform === "youtube_shorts") return false;
	return !(
		error instanceof SocialOAuthError &&
		error.code === "social_oauth_http_failed" &&
		error.status !== undefined &&
		error.status >= 400 &&
		error.status < 500 &&
		error.status !== 408
	);
}

/** A provider that answers a refusal with HTTP 200 and an OAuth error body. */
function refuseErrorBody(token: Record<string, unknown>) {
	const provider = oauthErrorOf(token);
	if (provider && typeof token.access_token !== "string")
		throw new SocialOAuthError("social_oauth_refresh_invalid", "The provider refused the token refresh", undefined, provider);
	return token;
}

/** Whether the provider answered that the refresh grant itself is dead, so only
 * a reconnect helps: `invalid_grant` (TikTok, Google), an `invalid_token`, or
 * the `invalid_request` LinkedIn and X use for a revoked, expired or consumed
 * token. A client misconfiguration (`invalid_client`), a missing parameter,
 * throttling and 5xx are not. */
function refreshGrantRefused(error: unknown) {
	if (!(error instanceof SocialOAuthError)) return false;
	const { status, providerError, providerDescription } = error;
	if (status !== undefined && (status < 400 || status >= 500 || status === 408 || status === 429)) return false;
	if (providerError === "invalid_grant") return true;
	if (providerError === "invalid_token") return true;
	return (
		status === 400 &&
		providerError === "invalid_request" &&
		/\b(?:token|grant)\b/i.test(providerDescription ?? "") &&
		/\b(?:invalid|expired|revoked)\b/i.test(providerDescription ?? "")
	);
}

export class SocialOAuthService {
	async listAccounts(
		scope: ActorScope,
	): Promise<SocialAccountSnapshot[]> {
		const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "content.view");
		const prisma = requirePrisma();
		const rows = await prisma.socialAccount.findMany({
			where: {
				workspaceId: scope.workspaceId,
				...SOCIAL_DESTINATION_SLOT_WHERE,
			},
			orderBy: [{ platform: "asc" }, { createdAt: "desc" }],
		});
		// Every slot-holding account is listed, so the plan's choice can be made from these rows.
		const limits = await readWorkspaceLimits(prisma, scope.workspaceId, resolvePricingTier(actor.pricingTier));
		const eligible = publishableSocialAccountIds(actor.pricingTier, rows, limits.socialDestinations);
		return rows.map((row) => toSnapshot(row, eligible.has(row.id)));
	}

	async disconnectAccount(
		scope: ActorScope,
		accountId: string,
	) {
		await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "social.manage");
		const prisma = requirePrisma();
		await prisma.$transaction(async (tx) => {
   await readExecutionAdmission(tx);
			const disconnected = await tx.socialAccount.updateMany({
				where: { id: accountId, workspaceId: scope.workspaceId },
				data: {
					status: "revoked",tokenRefreshOwner:null,tokenRefreshLeaseExpiresAt:null,tokenRefreshStartedAt:null,
					refreshTokenEncrypted: null,
					accessTokenEncrypted: encryptToken(`revoked:${randomBase64Url(16)}`),
				},
			});
			// Nothing can be accepted into a disconnected account, so a grant for it ends, kept as the audit trail.
			if (disconnected.count > 0) await revokeGrantsInTransaction(tx, { socialAccountId: accountId }, "account_disconnected");
		});
	}

	/** `origin` is the origin providers call back to (the API); where the browser returns to is the caller's concern. */
	async createAuthorizationUrl(scope: ActorScope, params: {
		platform: SocialPlatform;
		origin: string;
		redirectPath?: string | null;
	}) {
		const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "social.manage");
		const platform = socialPlatformSchema.parse(params.platform);
		const prisma = requirePrisma();
		const state = randomBase64Url(32);
		const verifier =
			platform === "x" || platform === "youtube_shorts"
				? randomBase64Url(48)
				: null;
		const redirectUri = callbackUrl(params.origin);

		await prisma.socialOAuthState.create({
			data: {
				userId: actor.workspaceOwnerUserId,
				workspaceId: scope.workspaceId,
				createdByUserId: scope.actorUserId,
				platform,
				state,
				codeVerifier: verifier,
				redirectPath: params.redirectPath || DEFAULT_REDIRECT_PATH,
				expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
			},
		});

		switch (platform) {
			case "tiktok":
				return this.tiktokAuthorizationUrl(state, redirectUri);
			case "youtube_shorts":
				return this.youtubeAuthorizationUrl(state, redirectUri, verifier);
			case "instagram_reels":
			case "facebook_reels":
				return this.metaAuthorizationUrl(platform, state, redirectUri);
			case "linkedin":
				return this.linkedinAuthorizationUrl(state, redirectUri);
			case "x":
				return this.xAuthorizationUrl(state, redirectUri, verifier);
		}
	}

	/** Identity and Workspace come from the stored one-use state, never from a session. `origin` must be the same callback origin the authorization URL used. */
	async handleCallback(params: {
		state: string;
		code: string;
		origin: string;
	}): Promise<{
		accounts: SocialAccountSnapshot[];
		redirectPath: string;
		facebookSelectionToken?: string;
	}> {
		const prisma = requirePrisma();
		const savedState = await prisma.socialOAuthState.findUnique({
			where: { state: params.state },
		});

		if (!savedState || !savedState.workspaceId || !savedState.createdByUserId || savedState.expiresAt.getTime() < Date.now()) {
			if (savedState) {
				await prisma.socialOAuthState
					.delete({ where: { id: savedState.id } })
					.catch(() => {});
			}
			throw new SocialOAuthError(
				"social_oauth_state_invalid",
				"Social OAuth state is missing or expired",
			);
		}

		const scope: SocialCredentialScope = { actorUserId: savedState.createdByUserId, workspaceId: savedState.workspaceId, credentialOwnerUserId: savedState.userId };
		await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "social.manage");
		const redirectUri = callbackUrl(params.origin);
		const platform = savedState.platform as SocialPlatform;
		if (platform === "facebook_reels") {
			const facebook = await this.connectFacebook(
				scope,
				params.code,
				redirectUri,

			);
			if (facebook.selection) {
				// The pending Page selection holds live Page tokens: the same closure guard as `saveAccounts`.
				const selection = facebook.selection;
				await prisma.$transaction(async (tx) => {
					await requireActiveCredentialActor(tx, { workspaceId: scope.workspaceId, actorUserId: scope.actorUserId, capability: "social.manage" });
					await tx.socialOAuthState.update({
						where: { id: savedState.id },
						data: {
							codeVerifier: encryptToken(JSON.stringify(selection)),
							expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
						},
					});
				});
				return {
					accounts: [],
					redirectPath: savedState.redirectPath || DEFAULT_REDIRECT_PATH,
					facebookSelectionToken: savedState.state,
				};
			}
			await prisma.socialOAuthState.delete({ where: { id: savedState.id } });
			return {
				accounts: facebook.accounts,
				redirectPath: savedState.redirectPath || DEFAULT_REDIRECT_PATH,
			};
		}
		const connected =
			platform === "tiktok"
				? await this.connectTikTok(
						scope,
						params.code,
						redirectUri,

					)
				: platform === "youtube_shorts"
					? await this.connectYouTube(
							scope,
							params.code,
							redirectUri,
							savedState.codeVerifier,

						)
					: platform === "instagram_reels"
						? await this.connectInstagram(
								scope,
								params.code,
								redirectUri,

							)
						: platform === "linkedin"
							? await this.connectLinkedIn(
									scope,
									params.code,
									redirectUri,

								)
							: await this.connectX(
									scope,
									params.code,
									redirectUri,
									savedState.codeVerifier,

								);

		await prisma.socialOAuthState.delete({ where: { id: savedState.id } });

		return {
			accounts: connected,
			redirectPath: savedState.redirectPath || DEFAULT_REDIRECT_PATH,
		};
	}

	async getFacebookPageSelection(
		scope: ActorScope,
		token: string,
	) {
		await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "social.manage");
		const state = await requirePrisma().socialOAuthState.findFirst({
			where: {
				state: token,
				createdByUserId: scope.actorUserId,
				workspaceId: scope.workspaceId,
				platform: "facebook_reels",
				expiresAt: { gt: new Date() },
				codeVerifier: { not: null },
			},
		});
		if (!state?.codeVerifier)
			throw new SocialOAuthError(
				"social_facebook_selection_invalid",
				"Facebook Page selection is invalid or expired",
			);
		const payload = JSON.parse(
			decryptToken(state.codeVerifier),
		) as FacebookSelectionPayload;
		return payload.pages.map(({ id, name, avatarUrl }) => ({
			id,
			name,
			avatarUrl,
		}));
	}

	async completeFacebookPageSelection(
		scope: ActorScope,
		token: string,
		pageId: string,
	) {
		await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "social.manage");
		const prisma = requirePrisma();
		const state = await prisma.socialOAuthState.findFirst({
			where: {
				state: token,
				createdByUserId: scope.actorUserId,
				workspaceId: scope.workspaceId,
				platform: "facebook_reels",
				expiresAt: { gt: new Date() },
				codeVerifier: { not: null },
			},
		});
		if (!state?.codeVerifier)
			throw new SocialOAuthError(
				"social_facebook_selection_invalid",
				"Facebook Page selection is invalid or expired",
			);
		const payload = JSON.parse(
			decryptToken(state.codeVerifier),
		) as FacebookSelectionPayload;
		const page = payload.pages.find((candidate) => candidate.id === pageId);
		if (!page)
			throw new SocialOAuthError(
				"social_facebook_page_invalid",
				"Selected Facebook Page is not eligible",
			);
		return prisma.$transaction(async (tx) => {
			const claimed = await tx.socialOAuthState.deleteMany({
				where: { id: state.id, codeVerifier: state.codeVerifier },
			});
			if (claimed.count !== 1)
				throw new SocialOAuthError(
					"social_facebook_selection_invalid",
					"Facebook Page selection is invalid or expired",
				);
			return this.upsertAccount(
				{ ...scope, credentialOwnerUserId: state.userId },
				"facebook_reels",
				{
					providerAccountId: page.id,
					displayName: page.name || "Facebook Page",
					handle: null,
					avatarUrl: page.avatarUrl,
					accessToken: page.accessToken,
					refreshToken: null,
					scopes: payload.scopes,
					expiresAt: payload.expiresAt ? new Date(payload.expiresAt) : null,
					metadata: {
						pageId: page.id,
						pageName: page.name ?? null,
						tasks: page.tasks,
					},
				},
				tx,
			);
		});
	}

	async getPublishAccount(accountId: string): Promise<PublishSocialAccount> {
		const prisma = requirePrisma();
		const row = await prisma.socialAccount.findUnique({
			where: { id: accountId },
		});
		if (!row || row.status === "revoked") {
			throw new SocialOAuthError(
				"social_account_missing",
				"Connected social account was not found",
			);
		}

		const refreshDue =
			row.expiresAt &&
			row.expiresAt.getTime() - Date.now() <= TOKEN_REFRESH_WINDOW_MS;

		const activeRow =
			refreshDue && row.refreshTokenEncrypted
				? await this.refreshAccount(row.id)
				: row;

		if (
			activeRow.expiresAt &&
			activeRow.expiresAt.getTime() <= Date.now()
		) {
			await prisma.socialAccount.updateMany({
    where:{id:activeRow.id,status:{not:"revoked"},accessTokenEncrypted:activeRow.accessTokenEncrypted,refreshTokenEncrypted:activeRow.refreshTokenEncrypted},data:{status:"expired"},
   });
			throw new SocialOAuthError(
				"social_account_expired",
				"Connected social account token has expired",
			);
		}

		return {
			id: activeRow.id,
			userId: activeRow.userId,
			platform: activeRow.platform as SocialPlatform,
			providerAccountId: activeRow.providerAccountId,
			displayName: activeRow.displayName,
			handle: activeRow.handle,
			accessToken: decryptToken(activeRow.accessTokenEncrypted),
			scopes: activeRow.scopes,
			metadata: activeRow.metadata,
		};
	}

	/** Saves one connected account; see `saveAccounts`. */
	private async upsertAccount(
		scope: SocialCredentialScope,
		platform: SocialPlatform,
		input: ConnectedAccountInput,
		client?: Prisma.TransactionClient,
	) {
		const [saved] = await this.saveAccounts(scope, platform, [input], client);
		return saved!;
	}

	/**
	 * Saves the destinations one OAuth grant returned, under the Workspace's
	 * account lock. Reconnecting an account that already holds a slot is free;
	 * a new or revoked one takes a free slot of the Workspace's `socialDestinations`.
	 * Destinations beyond the free slots are skipped, in provider order, and
	 * the grant is refused only when none could be saved.
	 */
	private async saveAccounts(
		scope: SocialCredentialScope,
		platform: SocialPlatform,
		inputs: ConnectedAccountInput[],
		client?: Prisma.TransactionClient,
	): Promise<SocialAccountSnapshot[]> {
		const run = async (tx: Prisma.TransactionClient) => {
			// The callback's `requireActor` ran before provider HTTP. A closed Workspace or a removed member
			// gets no token write: checked under a row lock, first, before the account lock.
			await requireActiveCredentialActor(tx, { workspaceId: scope.workspaceId, actorUserId: scope.actorUserId, capability: "social.manage" });
			await lockWorkspaceSocialAccounts(tx, scope.workspaceId);
			const workspace = await tx.workspace.findUnique({ where: { id: scope.workspaceId }, select: { pricingTier: true } });
			const tier = workspace?.pricingTier ?? null;
			const max = (await readWorkspaceLimits(tx, scope.workspaceId, resolvePricingTier(tier))).socialDestinations;
			let used = await tx.socialAccount.count({ where: { workspaceId: scope.workspaceId, ...SOCIAL_DESTINATION_SLOT_WHERE } });
			const saved: Parameters<typeof toSnapshot>[0][] = [];
			let skipped = 0;
			// The provider's account ID keys its Publishing Budget; a blank one would
			// make unrelated accounts share one.
			if (inputs.some((input) => !input.providerAccountId.trim()))
				throw new SocialOAuthError("social_oauth_profile_missing", "The provider returned an account without an ID");
			for (const input of inputs) {
				const existing = await tx.socialAccount.findUnique({
					where: {
						workspaceId_platform_providerAccountId: {
							workspaceId: scope.workspaceId,
							platform,
							providerAccountId: input.providerAccountId,
						},
					},
				});
				const takesSlot = !existing || existing.status === "revoked";
				if (takesSlot && used >= max) {
					skipped += 1;
					continue;
				}
				if (takesSlot) used += 1;

				const encryptedAccessToken = encryptToken(input.accessToken);
				const encryptedRefreshToken =
					input.refreshToken === undefined
						? (existing?.refreshTokenEncrypted ?? null)
						: input.refreshToken
							? encryptToken(input.refreshToken)
							: null;

				const data = {
					displayName: input.displayName,
					handle: input.handle ?? null,
					avatarUrl: input.avatarUrl ?? null,
					accessTokenEncrypted: encryptedAccessToken,
					refreshTokenEncrypted: encryptedRefreshToken,
					scopes: input.scopes,
					expiresAt: input.expiresAt ?? null,
					status: "active" as const,tokenRefreshOwner:null,tokenRefreshLeaseExpiresAt:null,tokenRefreshStartedAt:null,
					metadata: input.metadata ?? Prisma.JsonNull,
				};

				const row = existing
					? await tx.socialAccount.update({
							where: { id: existing.id },
							data,
						})
					: await tx.socialAccount.create({
							data: {
								userId: scope.credentialOwnerUserId,
								workspaceId: scope.workspaceId,
								createdByUserId: scope.actorUserId,
								platform,
								providerAccountId: input.providerAccountId,
								...data,
							},
						});
				saved.push(row);
			}
			if (skipped > 0) {
				// Nothing could be saved, so the grant is refused with the plan's limit.
				if (saved.length === 0) requireWithinPlanLimit(tier, "socialDestinations", used, 1, max);
				console.warn(JSON.stringify({
					level: "warn",
					message: "social_accounts_skipped_for_plan_limit",
					workspaceId: scope.workspaceId,
					platform,
					saved: saved.length,
					skipped,
					max,
				}));
			}
			const { eligible } = await readPublishableSocialAccountIds(tx, scope.workspaceId, tier);
			return saved.map((row) => toSnapshot(row, eligible.has(row.id)));
		};
		return client ? run(client) : requirePrisma().$transaction(run);
	}

	private tiktokAuthorizationUrl(state: string, redirectUri: string) {
		const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
		url.searchParams.set("client_key", requireEnv("TIKTOK_CLIENT_KEY"));
		url.searchParams.set("response_type", "code");
		url.searchParams.set(
			"scope",
			[
				...SOCIAL_PROVIDER_CAPABILITIES.tiktok.requiredScopes,
				"video.upload",
			].join(","),
		);
		url.searchParams.set("redirect_uri", redirectUri);
		url.searchParams.set("state", state);
		return url.toString();
	}

	private youtubeAuthorizationUrl(
		state: string,
		redirectUri: string,
		verifier: string | null,
	) {
		const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
		url.searchParams.set("client_id", requireEnv("GOOGLE_CLIENT_ID"));
		url.searchParams.set("redirect_uri", redirectUri);
		url.searchParams.set("response_type", "code");
		url.searchParams.set(
			"scope",
			SOCIAL_PROVIDER_CAPABILITIES.youtube_shorts.requiredScopes.join(" "),
		);
		url.searchParams.set("access_type", "offline");
		url.searchParams.set("prompt", "consent");
		url.searchParams.set("state", state);
		if (verifier) {
			url.searchParams.set("code_challenge", codeChallenge(verifier));
			url.searchParams.set("code_challenge_method", "S256");
		}
		return url.toString();
	}

	private metaAuthorizationUrl(
		platform: "instagram_reels" | "facebook_reels",
		state: string,
		redirectUri: string,
	) {
		const url = new URL(
			`https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth`,
		);
		url.searchParams.set("client_id", requireEnv("META_CLIENT_ID"));
		url.searchParams.set("redirect_uri", redirectUri);
		url.searchParams.set("response_type", "code");
		url.searchParams.set(
			"scope",
			SOCIAL_PROVIDER_CAPABILITIES[platform].requiredScopes.join(","),
		);
		url.searchParams.set("state", state);
		return url.toString();
	}

	private linkedinAuthorizationUrl(state: string, redirectUri: string) {
		const url = new URL("https://www.linkedin.com/oauth/v2/authorization");
		url.searchParams.set("response_type", "code");
		url.searchParams.set("client_id", requireEnv("LINKEDIN_CLIENT_ID"));
		url.searchParams.set("redirect_uri", redirectUri);
		url.searchParams.set(
			"scope",
			SOCIAL_PROVIDER_CAPABILITIES.linkedin.requiredScopes.join(" "),
		);
		url.searchParams.set("state", state);
		return url.toString();
	}

	private xAuthorizationUrl(
		state: string,
		redirectUri: string,
		verifier: string | null,
	) {
		if (!verifier) {
			throw new SocialOAuthError(
				"social_oauth_pkce_missing",
				"X OAuth requires PKCE",
			);
		}
		const url = new URL("https://x.com/i/oauth2/authorize");
		url.searchParams.set("response_type", "code");
		url.searchParams.set("client_id", requireEnv("X_CLIENT_ID"));
		url.searchParams.set("redirect_uri", redirectUri);
		url.searchParams.set(
			"scope",
			SOCIAL_PROVIDER_CAPABILITIES.x.requiredScopes.join(" "),
		);
		url.searchParams.set("state", state);
		url.searchParams.set("code_challenge", codeChallenge(verifier));
		url.searchParams.set("code_challenge_method", "S256");
		return url.toString();
	}

	private async connectTikTok(
		scope: SocialCredentialScope,
		code: string,
		redirectUri: string,
	) {
		const token = (await postForm(
			"https://open.tiktokapis.com/v2/oauth/token/",
			new URLSearchParams({
				client_key: requireEnv("TIKTOK_CLIENT_KEY"),
				client_secret: requireEnv("TIKTOK_CLIENT_SECRET"),
				code,
				grant_type: "authorization_code",
				redirect_uri: redirectUri,
			}),
		)) as Record<string, unknown>;

		const accessToken = String(token.access_token ?? "");
		if (!accessToken) {
			throw new SocialOAuthError(
				"social_oauth_token_missing",
				"TikTok did not return an access token",
			);
		}

		const userInfo = (await readSocialProviderJson(
			await fetchSocialProvider(
				"https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url",
				{
					headers: { Authorization: `Bearer ${accessToken}` },
				},
			),
		)) as {
			data?: {
				user?: { open_id?: string; display_name?: string; avatar_url?: string };
			};
		};
		const user = userInfo.data?.user ?? {};
		const providerAccountId = String(token.open_id ?? user.open_id ?? "");
		if (!providerAccountId) {
			throw new SocialOAuthError(
				"social_oauth_profile_missing",
				"TikTok profile did not include an account id",
			);
		}

		return [
			await this.upsertAccount(
				scope,
				"tiktok",
				{
					providerAccountId,
					displayName: user.display_name || "TikTok account",
					handle: null,
					avatarUrl: user.avatar_url ?? null,
					accessToken,
					refreshToken:
						typeof token.refresh_token === "string"
							? token.refresh_token
							: null,
					scopes: scopesFrom(token.scope),
					expiresAt: expiresAtFromSeconds(token.expires_in),
					metadata: {
						openId: providerAccountId,
						refreshExpiresAt:
							expiresAtFromSeconds(token.refresh_expires_in)?.toISOString() ??
							null,
					},
				},

			),
		];
	}

	private async connectYouTube(
		scope: SocialCredentialScope,
		code: string,
		redirectUri: string,
		verifier: string | null,
	) {
		const body = new URLSearchParams({
			client_id: requireEnv("GOOGLE_CLIENT_ID"),
			client_secret: requireEnv("GOOGLE_CLIENT_SECRET"),
			code,
			grant_type: "authorization_code",
			redirect_uri: redirectUri,
		});
		if (verifier) body.set("code_verifier", verifier);

		const token = (await postForm(
			"https://oauth2.googleapis.com/token",
			body,
		)) as Record<string, unknown>;
		const accessToken = String(token.access_token ?? "");
		if (!accessToken) {
			throw new SocialOAuthError(
				"social_oauth_token_missing",
				"Google did not return an access token",
			);
		}

		const channelResponse = (await readSocialProviderJson(
			await fetchSocialProvider(
				"https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
				{
					headers: { Authorization: `Bearer ${accessToken}` },
				},
			),
		)) as {
			items?: Array<{
				id?: string;
				snippet?: {
					title?: string;
					customUrl?: string;
					thumbnails?: { default?: { url?: string } };
				};
			}>;
		};
		const channel = channelResponse.items?.[0];
		if (!channel?.id) {
			throw new SocialOAuthError(
				"social_oauth_profile_missing",
				"YouTube did not return a channel for this account",
			);
		}

		return [
			await this.upsertAccount(
				scope,
				"youtube_shorts",
				{
					providerAccountId: channel.id,
					displayName: channel.snippet?.title || "YouTube channel",
					handle: channel.snippet?.customUrl ?? null,
					avatarUrl: channel.snippet?.thumbnails?.default?.url ?? null,
					accessToken,
					refreshToken:
						typeof token.refresh_token === "string"
							? token.refresh_token
							: undefined,
					scopes: scopesFrom(token.scope),
					expiresAt: expiresAtFromSeconds(token.expires_in),
					metadata: { channelId: channel.id },
				},

			),
		];
	}

	private async connectInstagram(
		scope: SocialCredentialScope,
		code: string,
		redirectUri: string,
	) {
		const shortToken = (await readSocialProviderJson(
			await fetchSocialProvider(
				`https://graph.facebook.com/${META_GRAPH_VERSION}/oauth/access_token?` +
					new URLSearchParams({
						client_id: requireEnv("META_CLIENT_ID"),
						client_secret: requireEnv("META_CLIENT_SECRET"),
						code,
						redirect_uri: redirectUri,
					}),
			),
		)) as Record<string, unknown>;

		const shortAccessToken = String(shortToken.access_token ?? "");
		if (!shortAccessToken) {
			throw new SocialOAuthError(
				"social_oauth_token_missing",
				"Meta did not return an access token",
			);
		}

		const longToken = (await readSocialProviderJson(
			await fetchSocialProvider(
				`https://graph.facebook.com/${META_GRAPH_VERSION}/oauth/access_token?` +
					new URLSearchParams({
						grant_type: "fb_exchange_token",
						client_id: requireEnv("META_CLIENT_ID"),
						client_secret: requireEnv("META_CLIENT_SECRET"),
						fb_exchange_token: shortAccessToken,
					}),
			),
		)) as Record<string, unknown>;

		const userAccessToken = String(longToken.access_token ?? "");
		if (!userAccessToken) {
			throw new SocialOAuthError(
				"social_oauth_token_missing",
				"Meta did not return a long-lived access token",
			);
		}
		// Meta's code exchange returns no `scope`; the grant is read the way the Facebook path does.
		const grantedScopes = grantedFacebookScopes(
			await readSocialProviderJson(
				await fetchSocialProvider(
					`https://graph.facebook.com/${META_GRAPH_VERSION}/me/permissions?${new URLSearchParams({ access_token: userAccessToken })}`,
				),
			),
		);
		if (
			!INSTAGRAM_PUBLISH_SCOPES.every((scope) => grantedScopes.includes(scope))
		) {
			throw new SocialOAuthError(
				"social_instagram_permissions_missing",
				"Instagram did not grant every required publishing permission",
			);
		}
		const pages = (await readMetaPages(
			new URL(
				`https://graph.facebook.com/${META_GRAPH_VERSION}/me/accounts?${new URLSearchParams(
					{
						fields:
							"id,name,access_token,instagram_business_account{id,username,name,profile_picture_url}",
						access_token: userAccessToken,
					},
				)}`,
			),
		)) as {
			data?: Array<{
				id?: string;
				name?: string;
				access_token?: string;
				instagram_business_account?: {
					id?: string;
					username?: string;
					name?: string;
					profile_picture_url?: string;
				};
			}>;
		};

		const destinations: ConnectedAccountInput[] = [];
		for (const page of pages.data ?? []) {
			const ig = page.instagram_business_account;
			if (!ig?.id || !page.access_token) continue;
			destinations.push({
				providerAccountId: ig.id,
				displayName:
					ig.name || ig.username || page.name || "Instagram account",
				handle: ig.username ? `@${ig.username}` : null,
				avatarUrl: ig.profile_picture_url ?? null,
				accessToken: page.access_token,
				refreshToken: null,
				scopes: grantedScopes,
				// A Page token from a long-lived user token has no expiry date; the user token's is not the Page's.
				expiresAt: null,
				metadata: {
					pageId: page.id ?? null,
					pageName: page.name ?? null,
					igUserId: ig.id,
				},
			});
		}

		if (destinations.length === 0) {
			throw new SocialOAuthError(
				"social_instagram_business_missing",
				"No Instagram Business or Creator account connected to a Facebook Page was returned",
			);
		}
		return this.saveAccounts(scope, "instagram_reels", destinations);
	}

	private async connectFacebook(
		scope: SocialCredentialScope,
		code: string,
		redirectUri: string,
	): Promise<{
		accounts: SocialAccountSnapshot[];
		selection: FacebookSelectionPayload | null;
	}> {
		const shortToken = (await readSocialProviderJson(
			await fetchSocialProvider(
				`https://graph.facebook.com/${META_GRAPH_VERSION}/oauth/access_token?${new URLSearchParams(
					{
						client_id: requireEnv("META_CLIENT_ID"),
						client_secret: requireEnv("META_CLIENT_SECRET"),
						code,
						redirect_uri: redirectUri,
					},
				)}`,
			),
		)) as Record<string, unknown>;
		const shortAccessToken = String(shortToken.access_token ?? "");
		if (!shortAccessToken) {
			throw new SocialOAuthError(
				"social_oauth_token_missing",
				"Meta did not return an access token",
			);
		}
		const longToken = (await readSocialProviderJson(
			await fetchSocialProvider(
				`https://graph.facebook.com/${META_GRAPH_VERSION}/oauth/access_token?${new URLSearchParams(
					{
						grant_type: "fb_exchange_token",
						client_id: requireEnv("META_CLIENT_ID"),
						client_secret: requireEnv("META_CLIENT_SECRET"),
						fb_exchange_token: shortAccessToken,
					},
				)}`,
			),
		)) as Record<string, unknown>;
		const userAccessToken = String(longToken.access_token ?? "");
		if (!userAccessToken) {
			throw new SocialOAuthError(
				"social_oauth_token_missing",
				"Meta did not return a long-lived access token",
			);
		}
		const permissions = (await readSocialProviderJson(
			await fetchSocialProvider(
				`https://graph.facebook.com/${META_GRAPH_VERSION}/me/permissions?${new URLSearchParams({ access_token: userAccessToken })}`,
			),
		)) as { data?: Array<{ permission?: unknown; status?: unknown }> };
		const grantedScopes = grantedFacebookScopes(permissions);
		const missingScopes =
			SOCIAL_PROVIDER_CAPABILITIES.facebook_reels.requiredScopes.filter(
				(scope) => !grantedScopes.includes(scope),
			);
		if (missingScopes.length > 0) {
			throw new SocialOAuthError(
				"social_facebook_permissions_missing",
				"Facebook did not grant every required Page publishing permission",
			);
		}
		const pages = await readMetaPages(
			new URL(
				`https://graph.facebook.com/${META_GRAPH_VERSION}/me/accounts?${new URLSearchParams(
					{
						fields: "id,name,access_token,picture{url},tasks",
						access_token: userAccessToken,
					},
				)}`,
			),
		);
		const eligiblePages = eligibleFacebookPages(pages);
		if (eligiblePages.length === 0) {
			throw new SocialOAuthError(
				"social_facebook_page_missing",
				"No Facebook Page with content publishing access was returned",
			);
		}
		// A Page token from a long-lived user token has no expiry date; the user token's is not the Page's.
		if (eligiblePages.length > 1) {
			return {
				accounts: [],
				selection: {
					pages: eligiblePages,
					scopes: grantedScopes,
					expiresAt: null,
				},
			};
		}
		const page = eligiblePages[0]!;
		const account = await this.upsertAccount(
			scope,
			"facebook_reels",
			{
				providerAccountId: page.id,
				displayName: page.name || "Facebook Page",
				handle: null,
				avatarUrl: page.avatarUrl,
				accessToken: page.accessToken,
				refreshToken: null,
				scopes: grantedScopes,
				expiresAt: null,
				metadata: {
					pageId: page.id,
					pageName: page.name ?? null,
					tasks: page.tasks,
				},
			},

		);
		return { accounts: [account], selection: null };
	}

	private async connectLinkedIn(
		scope: SocialCredentialScope,
		code: string,
		redirectUri: string,
	) {
		const token = (await postForm(
			"https://www.linkedin.com/oauth/v2/accessToken",
			new URLSearchParams({
				grant_type: "authorization_code",
				code,
				redirect_uri: redirectUri,
				client_id: requireEnv("LINKEDIN_CLIENT_ID"),
				client_secret: requireEnv("LINKEDIN_CLIENT_SECRET"),
			}),
		)) as Record<string, unknown>;
		const accessToken = String(token.access_token ?? "");
		if (!accessToken) {
			throw new SocialOAuthError(
				"social_oauth_token_missing",
				"LinkedIn did not return an access token",
			);
		}

		const profile = (await readSocialProviderJson(
			await fetchSocialProvider("https://api.linkedin.com/v2/userinfo", {
				headers: { Authorization: `Bearer ${accessToken}` },
			}),
		)) as {
			sub?: string;
			name?: string;
			given_name?: string;
			family_name?: string;
			picture?: string;
		};
		if (!profile.sub) {
			throw new SocialOAuthError(
				"social_oauth_profile_missing",
				"LinkedIn profile did not include a subject id",
			);
		}

		return [
			await this.upsertAccount(
				scope,
				"linkedin",
				{
					providerAccountId: profile.sub,
					displayName:
						profile.name ||
						[profile.given_name, profile.family_name]
							.filter(Boolean)
							.join(" ") ||
						"LinkedIn member",
					handle: null,
					avatarUrl: profile.picture ?? null,
					accessToken,
					refreshToken:
						typeof token.refresh_token === "string"
							? token.refresh_token
							: undefined,
					scopes: scopesFrom(token.scope),
					expiresAt: expiresAtFromSeconds(token.expires_in),
					metadata: { ownerUrn: `urn:li:person:${profile.sub}` },
				},

			),
		];
	}

	private async connectX(
		scope: SocialCredentialScope,
		code: string,
		redirectUri: string,
		verifier: string | null,
	) {
		if (!verifier) {
			throw new SocialOAuthError(
				"social_oauth_pkce_missing",
				"X OAuth state did not include a verifier",
			);
		}

		const body = new URLSearchParams({
			code,
			grant_type: "authorization_code",
			client_id: requireEnv("X_CLIENT_ID"),
			redirect_uri: redirectUri,
			code_verifier: verifier,
		});
		const clientSecret = optionalEnv("X_CLIENT_SECRET");
		const headers = clientSecret
			? {
					Authorization: `Basic ${Buffer.from(`${requireEnv("X_CLIENT_ID")}:${clientSecret}`).toString("base64")}`,
				}
			: undefined;

		const token = (await postForm(
			"https://api.x.com/2/oauth2/token",
			body,
			headers,
		)) as Record<string, unknown>;
		const accessToken = String(token.access_token ?? "");
		if (!accessToken) {
			throw new SocialOAuthError(
				"social_oauth_token_missing",
				"X did not return an access token",
			);
		}

		const profile = (await readSocialProviderJson(
			await fetchSocialProvider(
				"https://api.x.com/2/users/me?user.fields=profile_image_url",
				{
					headers: { Authorization: `Bearer ${accessToken}` },
				},
			),
		)) as {
			data?: {
				id?: string;
				name?: string;
				username?: string;
				profile_image_url?: string;
			};
		};
		const user = profile.data;
		if (!user?.id) {
			throw new SocialOAuthError(
				"social_oauth_profile_missing",
				"X profile did not include a user id",
			);
		}

		return [
			await this.upsertAccount(
				scope,
				"x",
				{
					providerAccountId: user.id,
					displayName: user.name || user.username || "X account",
					handle: user.username ? `@${user.username}` : null,
					avatarUrl: user.profile_image_url ?? null,
					accessToken,
					refreshToken:
						typeof token.refresh_token === "string"
							? token.refresh_token
							: undefined,
					scopes: scopesFrom(token.scope),
					expiresAt: expiresAtFromSeconds(token.expires_in),
					metadata: { userId: user.id, username: user.username ?? null },
				},

			),
		];
	}

	private async refreshAccount(accountId:string){
  const database=requirePrisma(),observed=await database.socialAccount.findUnique({where:{id:accountId}});
  if(!observed||observed.status==="revoked")throw new SocialOAuthError("social_account_missing","Connected social account was not found");
  // Meta connections use the existing reconnect contract rather than a
  // refresh endpoint this adapter does not implement.
  if(!["tiktok","youtube_shorts","linkedin","x"].includes(observed.platform))return observed;
  // Fail local configuration and decryption before recording a possibly sent
  // rotating-token exchange. The fresh owned snapshot is decrypted again below.
  if(observed.refreshTokenEncrypted)decryptToken(observed.refreshTokenEncrypted);
  const refreshEnvironment:Record<string,string[]>={tiktok:["TIKTOK_CLIENT_KEY","TIKTOK_CLIENT_SECRET"],youtube_shorts:["GOOGLE_CLIENT_ID","GOOGLE_CLIENT_SECRET"],linkedin:["LINKEDIN_CLIENT_ID","LINKEDIN_CLIENT_SECRET"],x:["X_CLIENT_ID"]};
  for(const key of refreshEnvironment[observed.platform]??[])requireEnv(key);
  try{return await refreshSocialAccountToken({database,accountId,refreshWindowMs:TOKEN_REFRESH_WINDOW_MS,exchange:async row=>{
   const refreshToken=decryptToken(row.refreshTokenEncrypted!);
   const resealed=()=>({accessTokenEncrypted:encryptToken(decryptToken(row.accessTokenEncrypted)),refreshTokenEncrypted:encryptToken(refreshToken)});
   let refreshed:OAuthToken;
   try{
    refreshed=row.platform==="tiktok"?await this.refreshTikTok(refreshToken):row.platform==="youtube_shorts"?await this.refreshGoogle(refreshToken):row.platform==="linkedin"?await this.refreshLinkedIn(refreshToken):await this.refreshX(refreshToken);
    if(!refreshed.accessToken.trim())throw new SocialOAuthError("social_oauth_refresh_invalid","The provider refresh response had no access token");
   }catch(error){
    const detail=error instanceof SocialOAuthError?{status:error.status,providerError:error.providerError}:{};
    // A dead grant never recovers by retrying: expire the account so the user reconnects.
    if(refreshGrantRefused(error)){console.warn(JSON.stringify({level:"warn",message:"social_token_refresh_grant_refused",accountId:row.id,platform:row.platform,...detail}));throw new TokenExchangeRejected(new SocialOAuthError("social_account_expired","The provider no longer accepts this connection. Reconnect this social account."),resealed(),true);}
    if(!refreshMayHaveRotated(row.platform,error)){console.warn(JSON.stringify({level:"warn",message:"social_token_refresh_rejected",accountId:row.id,platform:row.platform,...detail}));throw new TokenExchangeRejected(error,resealed());}
    throw error;
   }
   return {accessTokenEncrypted:encryptToken(refreshed.accessToken),refreshTokenEncrypted:refreshed.refreshToken===undefined?row.refreshTokenEncrypted:refreshed.refreshToken?encryptToken(refreshed.refreshToken):null,expiresAt:refreshed.expiresAt??null,scopes:refreshed.scopes.length?refreshed.scopes:row.scopes};
  }});}catch(error){
   if(error instanceof SocialTokenRefreshError)throw new SocialOAuthError(error.code,error.code==="social_account_refresh_unconfirmed"?"The token exchange outcome is unconfirmed. Reconnect this social account.":error.code==="social_account_refresh_in_progress"?"A token exchange is already in progress.":"Connected social account is unavailable.",error.code==="social_account_refresh_in_progress"?503:409);
   throw error;
  }
 }

	private async refreshTikTok(refreshToken: string): Promise<OAuthToken> {
		const token = refuseErrorBody((await postForm(
			"https://open.tiktokapis.com/v2/oauth/token/",
			new URLSearchParams({
				client_key: requireEnv("TIKTOK_CLIENT_KEY"),
				client_secret: requireEnv("TIKTOK_CLIENT_SECRET"),
				grant_type: "refresh_token",
				refresh_token: refreshToken,
			}),
		)) as Record<string, unknown>);
		return {
			accessToken: String(token.access_token ?? ""),
			refreshToken:
				typeof token.refresh_token === "string"
					? token.refresh_token
					: undefined,
			expiresAt: expiresAtFromSeconds(token.expires_in),
			scopes: scopesFrom(token.scope),
		};
	}

	private async refreshGoogle(refreshToken: string): Promise<OAuthToken> {
		const token = refuseErrorBody((await postForm(
			"https://oauth2.googleapis.com/token",
			new URLSearchParams({
				client_id: requireEnv("GOOGLE_CLIENT_ID"),
				client_secret: requireEnv("GOOGLE_CLIENT_SECRET"),
				grant_type: "refresh_token",
				refresh_token: refreshToken,
			}),
		)) as Record<string, unknown>);
		return {
			accessToken: String(token.access_token ?? ""),
			refreshToken: undefined,
			expiresAt: expiresAtFromSeconds(token.expires_in),
			scopes: scopesFrom(token.scope),
		};
	}

	private async refreshLinkedIn(refreshToken: string): Promise<OAuthToken> {
		const token = refuseErrorBody((await postForm(
			"https://www.linkedin.com/oauth/v2/accessToken",
			new URLSearchParams({
				grant_type: "refresh_token",
				refresh_token: refreshToken,
				client_id: requireEnv("LINKEDIN_CLIENT_ID"),
				client_secret: requireEnv("LINKEDIN_CLIENT_SECRET"),
			}),
		)) as Record<string, unknown>);
		return {
			accessToken: String(token.access_token ?? ""),
			refreshToken:
				typeof token.refresh_token === "string"
					? token.refresh_token
					: undefined,
			expiresAt: expiresAtFromSeconds(token.expires_in),
			scopes: scopesFrom(token.scope),
		};
	}

	private async refreshX(refreshToken: string): Promise<OAuthToken> {
		const body = new URLSearchParams({
			grant_type: "refresh_token",
			refresh_token: refreshToken,
			client_id: requireEnv("X_CLIENT_ID"),
		});
		const clientSecret = optionalEnv("X_CLIENT_SECRET");
		const headers = clientSecret
			? {
					Authorization: `Basic ${Buffer.from(`${requireEnv("X_CLIENT_ID")}:${clientSecret}`).toString("base64")}`,
				}
			: undefined;
		const token = refuseErrorBody((await postForm(
			"https://api.x.com/2/oauth2/token",
			body,
			headers,
		)) as Record<string, unknown>);
		return {
			accessToken: String(token.access_token ?? ""),
			refreshToken:
				typeof token.refresh_token === "string"
					? token.refresh_token
					: undefined,
			expiresAt: expiresAtFromSeconds(token.expires_in),
			scopes: scopesFrom(token.scope),
		};
	}
}

export const socialOAuthService = new SocialOAuthService();

/** The display name left on a disconnected account of a closed Workspace. */
export const CLOSED_SOCIAL_ACCOUNT_NAME = "Disconnected account";

/**
 * Workspace closure, step 4. Applies the disconnect update to every account of the Workspace, which
 * destroys our copy of the tokens (the platform's own revoke endpoint is not called, so the person may still
 * see the app listed there), and clears the display name, handle and avatar. Grants for each account end,
 * kept as the audit trail. Idempotent: an account already left as a placeholder is skipped.
 * The row itself stays until `deleteClosedWorkspaceSocialAccounts` finds the Workspace without Projects.
 */
export async function disconnectSocialAccountsForClosure(tx: Prisma.TransactionClient, workspaceId: string): Promise<number> {
	// Pending connects go too: a Facebook Page selection holds live Page tokens in its state row.
	await tx.socialOAuthState.deleteMany({ where: { workspaceId } });
	// An account already left as a placeholder is not rewritten on every daily run.
	const accounts = await tx.socialAccount.findMany({
		where: { workspaceId, NOT: { status: "revoked", displayName: CLOSED_SOCIAL_ACCOUNT_NAME } },
		select: { id: true },
		orderBy: { id: "asc" },
	});
	for (const account of accounts) {
		await tx.socialAccount.update({
			where: { id: account.id },
			data: {
				status: "revoked",
				tokenRefreshOwner: null,
				tokenRefreshLeaseExpiresAt: null,
				tokenRefreshStartedAt: null,
				refreshTokenEncrypted: null,
				accessTokenEncrypted: encryptToken(`revoked:${randomBase64Url(16)}`),
				displayName: CLOSED_SOCIAL_ACCOUNT_NAME,
				handle: null,
				avatarUrl: null,
			},
		});
		await revokeGrantsInTransaction(tx, { socialAccountId: account.id }, "account_disconnected");
	}
	return accounts.length;
}

/**
 * Deletes a closed Workspace's social account rows once it has no Projects: posts and frozen publication
 * states go with their Projects, so nothing references an account any more. Returns how many were deleted.
 * Does nothing while a Project (or a frozen state, whose foreign key restricts the delete) remains.
 */
export async function deleteClosedWorkspaceSocialAccounts(tx: Prisma.TransactionClient, workspaceId: string): Promise<number> {
	if ((await tx.project.count({ where: { workspaceId } })) > 0) return 0;
	const accounts = await tx.socialAccount.findMany({
		where: { workspaceId, status: "revoked", frozenPublicationStates: { none: {} } },
		select: { id: true },
	});
	if (!accounts.length) return 0;
	return (await tx.socialAccount.deleteMany({ where: { id: { in: accounts.map((account) => account.id) } } })).count;
}

