import type { QueryClient } from "@tanstack/query-core";
import { queryOptions } from "@tanstack/react-query";
import {
	type ApiTransport,
	invalidateScoped,
	scopedKey,
	STALE_TIME,
	type WorkspaceScope,
} from "../core";
import { liveRead } from "../progress/live-read";
import { createDeveloperClient } from "./client";

const key = (scope: WorkspaceScope, resource: string) =>
	scopedKey(scope, "developer", resource);

/**
 * Everything the Developer access page shows: keys, signing status and webhooks
 * in one request. The page's readers hold `api.manage`; others get a refusal.
 */
export function developerSettingsQuery(
	transport: ApiTransport,
	scope: WorkspaceScope,
) {
	const client = createDeveloperClient(transport.scoped(scope));
	return queryOptions({
		queryKey: key(scope, "settings"),
		queryFn: async ({ signal }) =>
			(await client.developer.settings.$get({}, { init: { signal } })).json(),
		staleTime: STALE_TIME.default,
	});
}

/**
 * The Integrations page: connected accounts, plus a key count and the signing
 * status only for a member who may manage the API (otherwise `null`; nothing
 * private was read). It seeds the publishing accounts query, which has the same
 * shape, so Social accounts opens without a second fetch.
 */
export function integrationsOverviewQuery(
	transport: ApiTransport,
	scope: WorkspaceScope,
) {
	const client = createDeveloperClient(transport.scoped(scope));
	return queryOptions({
		queryKey: key(scope, "overview"),
		queryFn: async ({ signal, client: queryClient }) => {
			const overview = await (
				await client.integrations.$get({}, { init: { signal } })
			).json();
			// Same key as the publishing domain's accounts read, and the same `{ accounts }` shape.
			queryClient.setQueryData(scopedKey(scope, "publishing", "accounts"), {
				accounts: overview.accounts,
			});
			return overview;
		},
		staleTime: STALE_TIME.default,
	});
}

/**
 * A key, secret or webhook changed: the settings read and the overview badges.
 * One-time plaintext is never in these reads.
 */
export function invalidateDeveloper(
	queryClient: QueryClient,
	scope: WorkspaceScope,
): Promise<void> {
	return invalidateScoped(queryClient, scope, "developer");
}

/** How long a caller waits on a test delivery's outcome; a focus refetch can still settle a slower one. */
export const WEBHOOK_TEST_WAIT_MS = 60_000;

/**
 * Whether a caller still waits on a test it sent at `sentAt`: until its
 * outcome arrives, for about a minute.
 */
export function webhookTestObserved(data: { state: string } | undefined, sentAt: number, now: number = Date.now()): boolean {
	if (data && data.state !== "pending") return false;
	return now - sentAt < WEBHOOK_TEST_WAIT_MS;
}

/** The test a caller sent: only its creator holds the delivery id, so no notice names it. */
export interface SentWebhookTest {
	webhookId: string;
	deliveryId: string;
	sentAt: number;
}

/**
 * The creator's read of a test delivery. No Workspace notice names a delivery,
 * so the read follows the live-read follow-ups: about 2, 5, 10 and 20 s after
 * the click, then the shared cadence while it waits. The caller arms the
 * first read from its own 2 s timer (`armed`), never from the clock, so a
 * timer that fires a little early still arms it.
 */
export function webhookTestQuery(
	transport: ApiTransport,
	scope: WorkspaceScope,
	test: SentWebhookTest | null,
	{ armed, now = Date.now }: { armed: boolean; now?: () => number },
) {
	const client = createDeveloperClient(transport.scoped(scope));
	const webhookId = test?.webhookId ?? null;
	const deliveryId = test?.deliveryId ?? null;
	return queryOptions({
		queryKey: scopedKey(scope, "developer", "webhook-test", {
			webhookId,
			deliveryId,
		}),
		enabled: test !== null && armed,
		queryFn: async ({ signal }) => {
			if (!webhookId || !deliveryId) throw new Error("Test delivery required");
			return (
				await client.workspace.webhooks[":webhookId"].tests[":deliveryId"].$get(
					{ param: { webhookId, deliveryId } },
					{ init: { signal } },
				)
			).json();
		},
		staleTime: 0,
		...liveRead<{ state: string }>({
			inFlight: (data) => test !== null && webhookTestObserved(data, test.sentAt, now()),
			since: test?.sentAt ?? null,
			now,
		}),
	});
}
