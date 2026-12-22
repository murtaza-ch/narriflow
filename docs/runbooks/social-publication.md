# Social Publication operations

Social Publication Attempt is the only owner of provider delivery. Apply the database migrations through `20260909010000_publishing_delivery` before deploying the API Worker. Narriflow has no production users or mixed-version deployment contract, so obsolete local publication rows without frozen intent are deleted instead of supported through dual paths.

Delivery is durable and Workflow-driven: a due post is a dispatch obligation in PostgreSQL, an Operation Driver Workflow wakes the exact reference, and the provider call runs through the publication execution under a fenced lease. The hourly maintenance chain (`publication_wakes`, `publication_receipts`, `publication_captures`) re-drives anything whose wake was lost. There is no polling worker.

## Configuration

Set these in the API Worker environment (`apps/api/.dev.vars` locally, Wrangler secrets deployed). Never use a root `.env`.

- `SOCIAL_PUBLICATION_CHECKPOINT_KEY`: at least 32 characters; encrypts provider operation checkpoints.
- Existing provider OAuth/application credentials required by each enabled adapter.
- `TIKTOK_CLIENT_KEY` and `TIKTOK_CLIENT_SECRET` for the verified Content Posting webhook at `${API_ORIGIN}/api/webhooks/tiktok/publication` (re-register the endpoint in TikTok's developer portal when the API origin changes).

Bounded controls (invalid values stop startup; `packages/services/src/social-publication-config.ts` is the source):

| Variable | Default | Allowed |
| --- | ---: | ---: |
| `SOCIAL_PUBLISH_PROVIDER_DEADLINE_MS` | 300,000 | 1,000–600,000 |
| `SOCIAL_PUBLISH_PROVIDER_CALL_BUDGET` | 100 | 1–100 |
| `SOCIAL_PUBLISH_PROCESSING_DEADLINE_MS` | 86,400,000 | 60,000–604,800,000 |
| `SOCIAL_PUBLISH_RECONCILIATION_DEADLINE_MS` | 86,400,000 | 60,000–604,800,000 |
| `SOCIAL_PUBLISH_MAX_ATTEMPTS` | 4 | 1–10 |
| `SOCIAL_PUBLISH_MAX_ELAPSED_MS` | 86,400,000 | 60,000–604,800,000 |
| `SOCIAL_PUBLISH_RETRY_BASE_MS` | 30,000 | 1,000–3,600,000 |
| `SOCIAL_PUBLISH_RETRY_MAX_MS` | 900,000 | retry base–86,400,000 |

Provider capability controls are validated at startup: YouTube API `v3` with 256 KiB-aligned 256 KiB–256 MiB chunks, Meta Graph `v24.0` with bounded container polling, TikTok API `v2` with 5–64 MiB chunks and polling no faster than five seconds, LinkedIn `202608` with a 30-day pre-sunset startup guard, and X API `v2` with bounded media, chunk, rate-retry, and reconciliation policies. Configure them with `YOUTUBE_API_VERSION`, `YOUTUBE_UPLOAD_CHUNK_BYTES`, `META_GRAPH_VERSION`, `INSTAGRAM_CONTAINER_POLL_ATTEMPTS`, `INSTAGRAM_CONTAINER_POLL_INTERVAL_MS`, `TIKTOK_API_VERSION`, `TIKTOK_UPLOAD_CHUNK_BYTES`, `TIKTOK_STATUS_POLL_INTERVAL_MS`, `LINKEDIN_API_VERSION`, `LINKEDIN_API_VERSION_SUNSET_AT`, `X_API_VERSION`, `X_UPLOAD_CHUNK_BYTES`, `X_MAX_MEDIA_BYTES`, `X_RATE_LIMIT_RETRY_FLOOR_MS`, and `X_RECONCILIATION_MAX_PAGES`. Invalid values stop startup; upgrades must change the shared contract and pinned adapter fixtures together.

Facebook Reels publishing is on (`facebook_reels.publishingEnabled` in `packages/validators/src/social-provider-capabilities.ts`). The API sends that value to the media executor in the signed publication input, so changing it needs the API and web deploys and no media deploy. Setting it to `false` refuses scheduling with `social_provider_publishing_disabled`, and the adapter refuses already-queued work with `facebook_reels_publishing_disabled`.

First provider run, 2026-11-05: the production adapter (`createNativePublicationPlatformRegistry` at `3cda7346`), with the flag enabled only in a local script, published an 8-second 9:16 H.264/AAC clip from a signed R2 URL to the Narriflow Page (`1355166031021910`) on Graph v24.0, as app `1420111250164816` in development mode with a current-Pages-only grant. Start, upload and finish all returned 200, reconcile reached `accepted` on the second poll, and Meta reported `video_status: ready` and `publish_status: published`. Receipt `3328007577396665`. Not exercised: the queue, Workflow dispatch, the Modal runtime and its provider transport allowlist, retry and resume paths, and playback for a signed-out viewer.

## Publishing budgets

Each attempt takes one unit of its platform's Publishing Budget before its first claim (`SOCIAL_PUBLICATION_BUDGETS` in `packages/services/src/publication-budget.ts`; ADR 0007, amendment 2026-12-20), recorded as `SocialPublicationAttempt.budgetTakenAt`. A re-lease of the same attempt after an expiry or a restore takes none and is never deferred. Apply migration `20261220010000_publication_budget_window` before deploying the API Worker. Resume and reconciliation take no unit, nor do webhook posts or TikTok inbox deliveries.

| Platform | Scope | Window | Limit | Provider figure | Verified |
| --- | --- | --- | ---: | --- | --- |
| YouTube Shorts | whole app | Pacific day | 90 | 100 `videos.insert` a day per Cloud project ([videos.insert](https://developers.google.com/youtube/v3/docs/videos/insert), [quota](https://developers.google.com/youtube/data/determine_quota_cost)) | yes |
| TikTok (Direct Post) | provider account | UTC day | 6 | about 15 Direct Posts per rolling day per creator, said to vary ([guidelines](https://developers.tiktok.com/docs/en/content-sharing-guidelines)); 6 init calls a minute, which the account slot's one-at-a-time starts keep to ([Direct Post](https://developers.tiktok.com/docs/en/content-posting-api-reference-direct-post)) | no |
| Instagram Reels | provider account | UTC day | 25 | 50 posts per rolling 24 h; Meta's guide also says 100 ([limit](https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user/content_publishing_limit), [guide](https://developers.facebook.com/docs/instagram-platform/content-publishing/)) | no |
| Facebook Reels | provider account (Page) | UTC day | 15 | 30 reels per rolling 24 h ([Reels](https://developers.facebook.com/documentation/video-api/guides/reels-publishing)) | no |
| LinkedIn | provider account | UTC day | 10 | 150 requests per member per UTC day; about 15 per video post is our estimate ([Share on LinkedIn](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin), [rate limits](https://learn.microsoft.com/en-us/linkedin/shared/api-guide/concepts/rate-limits)) | no |
| X | provider account | 1 h | 50 | 100 `POST /2/tweets` per 15 min per user; any 15 minutes spans at most two of our hours; the guide says 200 ([rate limits](https://docs.x.com/x-api/fundamentals/rate-limits)) | no |

Per-account limits are half or less of a rolling provider figure, so two adjacent fixed windows can never exceed it. "Provider account" means the Page, channel or user on the platform: one Page connected in two Workspaces shares one budget.

YouTube headroom: the unit is taken when the claim is prepared and the upload starts moments later, so a claim prepared just before Pacific midnight can spend the next day's Google quota. 90 of 100 is that headroom (and room for a retried session start). When Google grants more quota, raise the limit in `publication-budget.ts` with the provider figure beside it, and keep at least that headroom; the test refuses a limit above the figure.

A spent budget defers, it does not fail. Only an attempt that has never claimed is deferred: the post shows Scheduled and can be cancelled, the attempt keeps its idempotency key, `budgetDeferredSince` marks when the wait began, and both move to the window's end. Nothing is credited until the attempt takes its unit; then the elapsed wait settles into `budgetWaitMs`, which the retry elapsed cap leaves out (up to 7 days in total), and its processing deadline starts from the take. A post cancelled or retired while deferred credits nothing. A `social_publication_budget_deferred` log names the post, attempt, platform and time; `social_publication_budget_guard_skipped` means a denied attempt already had claims and was let through instead of deferred, which should not happen. Many deferred YouTube posts wake together at Pacific midnight and the first 90 start.

- Check a budget: `SELECT * FROM "PublicationBudgetWindow" WHERE "platform" = 'youtube_shorts';`. `scopeKey` is `application` or the SHA-256 of the account's `providerAccountId`; `used` counts attempts that took a unit since `windowStart`.
- A Social Account with a blank `providerAccountId` is refused at connection; an existing one fails its posts with `social_account_reconnect_required`. Reconnect it.
- Never edit `used` or `windowStart` to force a start: the provider would refuse it.
- The TikTok inbox's 5 pending shares per 24 hours depend on the creator acting, so no budget models them; `spam_risk_too_many_pending_share` is still handled as a refusal. Read-side quota (YouTube `videos.list`, status polls) is not budgeted here.

Provider recovery contracts:

- YouTube: `youtube.upload`; resumable upload sessions use bounded chunks and are status-probed with the total byte count before resuming the provider-reported range. A confirmed video ID settles Posted immediately. The publication execution then enriches the retained receipt from `videos.list`, recording processing success or failure and observed privacy without uploading again. Audit-enforced accounts stay private.
- Instagram: `instagram_content_publish`; the configured professional-account ID owns one durable Reel container. `IN_PROGRESS`, `FINISHED`, `PUBLISHED`, `ERROR`, and `EXPIRED` are the only accepted container states.
- TikTok: `video.publish`; creator settings are refreshed before initialization. Moderation polling backs off exponentially to a 30-minute ceiling within the durable processing deadline. Content Posting webhook signatures use the raw body, `TikTok-Signature`, HMAC-SHA256, and a five-minute replay window. Duplicate or out-of-order events cannot reverse an accepted receipt, and Publish again fences the prior lookup hash before scheduling new work.
- LinkedIn: `w_member_social` or `w_organization_social`; exact lost-response recovery additionally needs `r_member_social` or `r_organization_social`. Requests send the pinned `Linkedin-Version` and Rest.li protocol header. Finalized video stays in durable provider processing until LinkedIn reports `AVAILABLE`; only then may the Post be created.
- X: `tweet.write` and `media.write`; exact lost-response recovery additionally needs `tweet.read` and `users.read`. Matching uses attached media keys, never text alone.

## Diagnosis and recovery

Use structured `social_publication_*` diagnostics keyed by attempt ID, claim ID, platform, phase, and normalized error code. Logs must never contain access or refresh tokens, webhook signing secrets, reconciliation tokens, scoped media URLs, storage keys, captions, response bodies, or encrypted checkpoint contents.

Structured `social_publication_metric` events provide counters and timers for queue age, claims, lease takeover, stale settlement, provider operations and duration, processing and reconciliation age, retries, attention, manual decisions, receipts and enrichment, cleanup, and terminal outcomes. Dimensions are limited to platform, phase, outcome, disposition, operation class, and decision class.

- Preparing video: inspect the exact frozen Clip Export variant. A failed variant settles definitively; it does not select another render.
- Scheduled but late: confirm the Workspace still has access, `nextAttemptAt`, and that admission is open. The hourly maintenance chain re-drives a lost wake.
- Publishing: inspect heartbeat and provider deadline. Never edit the Social Post status to force another claim.
- Processing or Reconciling: confirm `nextActionAt`, the phase-specific processing or reconciliation deadline, call budget, and encrypted checkpoint presence. Recovery must address the same operation.
- Needs attention: verify the post on the provider before any new user-authorized publication. Do not change it to Failed or Scheduled.
- Failed with `safe_retry`: the linked retry attempt and backoff are automatic and bounded. Permanent failures require correcting the frozen input through a new Social Post.

Never delete a Provider Receipt, rewrite attempt lineage, release another live claim, or manually reuse an attempt idempotency key.

Use the identifier-safe operator command for one post. The actor must have current access to that Workspace:

```sh
bun --filter @narriflow/services social-publication:operator -- \
  --workspace <workspace-uuid> --post <social-post-uuid> --actor <user-uuid>
```

Request targeted reconciliation only after confirming the account still permits provider reads. Recheck reads the existing provider operation on the same Social Publication Attempt. It never resubmits, changes its provider idempotency key, or creates another attempt.

If the current reconciliation window has expired or its provider-call budget is exhausted, one Recheck starts one fresh standard window. Its deadline is the request time plus `SOCIAL_PUBLISH_RECONCILIATION_DEADLINE_MS` and its provider-call count resets to zero, restoring `SOCIAL_PUBLISH_PROVIDER_CALL_BUDGET` calls subject to the platform's normal limit. Defaults are 24 hours and 100 calls. Recheck during an active, unspent window preserves both its deadline and count. Repeated clicks while reconciliation is queued or running cannot renew the window. Each accepted Recheck records a manual decision. That existing decision keeps the attempt in read-only reconciliation across pending results and process restarts. YouTube status probes send no remaining media bytes or thumbnail writes; TikTok checks the existing publish ID without resuming chunks. Even provider evidence that permits a fresh publication cannot create an automatic retry from Recheck; the person must choose Publish again.


```sh
bun --filter @narriflow/services social-publication:operator -- \
  --workspace <workspace-uuid> --post <social-post-uuid> \
  --recheck --actor <user-uuid> --reason "Provider account verified"
```

In the product, Confirm published requires `publishing.manage` and records manual or platform-reference evidence without fabricating metrics. Publish again is only available from Needs attention, requires a reason and explicit duplicate-risk acknowledgement, and creates a linked attempt.

## Deploy, rollback, and escalation

1. Close admission and verify there are no live claims before applying migrations that change publication tables.
2. Apply the complete migration chain, then deploy the API Worker and Workflows from the same revision.
3. Observe representative accepted, processing, definitive failure, and Needs attention outcomes plus TikTok webhook signature failures and delivery retries.
4. For rollback, close admission first. Preserve attempts, encrypted checkpoints, operation lookup hashes, receipts, and manual decisions. Never roll back by scheduling uncertain rows or deleting evidence.
5. Escalate when exact lookup returns multiple matches, provider read permission is unavailable, a processing deadline expires without final evidence, or receipt uniqueness conflicts. Verify the provider account before authorizing Publish again.

For a local-only reset, stop the local API, reset the local database deliberately, reapply migrations, and reconnect provider test accounts. Do not add compatibility reads for obsolete fixture shapes.

## Verification

Run from the repository root:

```sh
bun run --cwd packages/db prisma:generate
bun run test:social-publication:db
bun test packages/services/src/social-publication-platform.test.ts
bun test packages/services/src/social-publication-scheduling.test.ts
bun test packages/services/src/social-publication-attempt.test.ts
bun test packages/services/src/social-publication-tiktok-webhook.test.ts
bun test packages/services/src/social-publication-config.test.ts
bun test packages/services/src/publication-budget.test.ts
bun test packages/mcp-core/src/index.test.ts
bun run typecheck
bun run lint
bun run test
bun run build
```

The database runner creates a disposable schema, applies the complete migration chain, exercises concurrent intent replay, claim/account fencing, atomic receipt settlement, and retry lineage, then drops the schema unless `SOCIAL_PUBLICATION_TEST_KEEP_SCHEMA=1`.

Use a real authenticated Chrome session to check Publish and Calendar at desktop and narrow widths. Verify the shared labels and status stripes for every product state, idempotency-key reuse after a simulated lost response, cancellation only before submission, live polling, keyboard focus, and absence of console errors. Do not exercise real provider submission with customer content during UI verification.

## TikTok inbox configuration and recovery

Enable the Content Posting API’s **Upload** capability and obtain approval for `video.upload` in the TikTok developer application. Direct Post continues to require `video.publish`. Narriflow requests both during connection; reconnect existing accounts to grant inbox upload. An account missing one scope remains eligible for the other mode.

Configure the verified callback `${API_ORIGIN}/api/webhooks/tiktok/publication` with the application client key and secret. Subscribe to `post.publish.inbox_delivered`, `post.publish.complete`, `post.publish.publicly_available`, and `post.publish.failed`. Signature verification uses the unmodified request body and a bounded replay window. Inbox events use `publish_type=INBOX_SHARE`; direct events use `DIRECT_POST`.

Inbox requests use `/v2/post/publish/inbox/video/init/` with FILE_UPLOAD `source_info` only. Do not add title, privacy, interaction, cover, or suggested-description fields. Upload chunks retain the existing encrypted checkpoints and resume the same upload after interruption. `SEND_TO_USER_INBOX` settles Sent to TikTok. No periodic poll or delivery timeout continues while the creator decides when to publish.

Use **Refresh TikTok status** after delivery to explicitly fetch later publication evidence. Verified callbacks also enrich settled deliveries. A publication without a public post ID has no link; repeated and multiple IDs are stored as deduplicated child records. Never resend an inbox upload just because no public post appears. For pending-upload limits, ask the creator to complete or clear existing inbox drafts; for revoked permission, reconnect before an explicitly new delivery. Unknown outcomes retain the normal Recheck and duplicate-risk recovery policy.

References: [Upload video](https://developers.tiktok.com/doc/content-posting-api-reference-upload-video), [Status](https://developers.tiktok.com/doc/content-posting-api-reference-get-video-status).

## Performance sync

Performance capture reads view and engagement counts back from YouTube Shorts and TikTok. Each due Performance Capture is a durable dispatch obligation; the hourly `publication_captures` maintenance page wakes every overdue one again, even when its first run was acknowledged and then lost. Migration `20261024110000_performance_sync` dropped the never-written `SocialPostMetric` table and the always-null `ProviderReceipt.metrics` column.

- Every verified `PublishedSocialVideo` on a read platform becomes a Tracked Video with five Performance Captures at about 1 hour, 24 hours, 3 days, 7 days, and 28 days after publication. A native adapter's receipt lists the post IDs the platform verified (`platformPostIds`), and settlement writes them as `PublishedSocialVideo`; a TikTok inbox delivery gets one only when a verified webhook reports a public post. A webhook receiver's self-reported `externalPostId` and a manual confirmation never create one. YouTube uploads the platform reports as private or unlisted are not tracked.
- Captures are claimed with a lease token fenced on every settlement, so two executions capture once and one that lost its lease cannot overwrite the newer result. Captures are batched per account: YouTube `videos.list?part=statistics` takes 50 IDs for 1 quota unit, TikTok `POST /v2/video/query/` takes 20. Tokens refresh through the Social OAuth service.
- A rate limit (429 or a YouTube `rateLimitExceeded`) reschedules that batch with exponential backoff capped at two hours and leaves the platform alone for the rest of the run. After ten failed tries a capture is skipped as `rate_limited` or `provider_unavailable`. A YouTube daily quota (`quotaExceeded`, `dailyLimitExceeded`) waits for the next 00:00 America/Los_Angeles reset and does not spend that budget. A failure inside one batch spends an attempt on that batch only.
- A video whose slots all fall due together (backfill, an outage) is read once, at its newest slot; the older due slots are skipped as `missed`. A video ID is never sent twice in one call.
- Skip reasons: `account_disconnected`, `grant_expired` (including a refresh the provider rejected with 400 or 401), `permission_missing` (reconnect the account; the next scheduled capture resumes), `video_unavailable` (deleted or private on the platform), `rate_limited`, `provider_unavailable`, `missed`. A skip never changes the Social Post.
- Token refresh is a compare-and-swap on the stored refresh token. When two executions refresh one account, the first write wins and the other takes the stored row, including when the provider rotated the token the loser held. A refresh response without an access token is rejected and never overwrites the stored token.
- Clip Facts are frozen when the video is first tracked, within a minute of publication, from the clip, its export, and the Workspace time zone. If the clip is already gone they stay empty and the video counts in totals and the platform group only.
- "What worked" compares every video by its 7-day capture. A video still waiting for it is counted as waiting; a video whose 7-day capture was skipped is left out.
- Performance Guidance is computed from the same 7-day comparison, over videos published in the last 180 days. A nightly chain, which the daily `performance_guidance` phase restarts if a night was lost, recomputes a Workspace with at least 30 Tracked Videos once its last attempt is a day old, oldest first, into `PerformanceGuidance`. A Workspace whose computation fails is stamped as attempted (`attemptedAt`) and keeps its previous result, so it waits a day like the rest. Migration `20261024190000_performance_guidance` also added `TrackedVideo.clipId`, frozen when a video is first tracked, so a clip posted to several platforms counts once. The rules are in `packages/services/src/performance-guidance.ts`: views are divided by the platform's median (a platform needs 10 measured posts), a group's lift is the median of those ratios pulled toward 1 by n / (n + 20), a group needs 10 distinct clips and the Workspace 30. Only category and length are grouped; hook strength is already part of the score. Labels are rebuilt from the stored keys. Detection adds one prompt line and Finishing ranks by score times a factor held to 0.8 to 1.25, only letting a clip overtake another within 15 points of plain score; `Workspace.usePerformanceGuidance` null means the default (on), `false` switches both off.
- Not read: Facebook Reels (Meta's `video_insights` reference requires `read_insights` and `pages_manage_engagement`; the Facebook grant requests only `pages_show_list`, `pages_read_engagement`, and `pages_manage_posts`, so reading it needs new scopes and a Meta review), Instagram (needs a new scope and another Meta review), LinkedIn (no vetted API), and X (billed per read). `PERFORMANCE_SYNC_SUPPORT` in `packages/validators/src/performance.ts` is the typed record.
