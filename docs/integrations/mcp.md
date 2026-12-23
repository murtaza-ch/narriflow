# Narriflow MCP integration

Narriflow serves `/mcp` through the SDK v2 request-scoped HTTP factory. Modern
`2026-07-28` exchanges have no initialization handshake or session. Older
Streamable HTTP clients use SDK legacy handling with the same tool/admission
implementation. Stdio in `apps/mcp` forwards messages to this endpoint with
its configured API key. The API revalidates the key on every request.
The bridge requires only `NARRIFLOW_URL` and `NARRIFLOW_API_KEY` and keeps no
local domain server, database client, Redis connection or tool result cache.
Modern cancellation closes the request's HTTP stream; other requests continue.

## Access and workflow

Discover `workspaceId` with `narriflow_list_workspaces`. Workspace tools require
current membership, role, active Business entitlement and resource ownership.
API keys are restricted to their own workspace. OAuth tokens must have the
canonical `/mcp` resource in their verified audience. Both credentials use:

| Scope | Tools |
| --- | --- |
| Discovery, no scope | `narriflow_list_workspaces` |
| `projects:read` | `narriflow_list_projects`, `narriflow_get_project`, `narriflow_search_library`, `narriflow_list_clips`, `narriflow_get_clip`, `narriflow_list_brand_profiles`, `narriflow_list_recipes`, `narriflow_get_operation` (intake and generation), `narriflow_list_events` (posting outcomes also need `publishing:read`) |
| `usage:read` | `narriflow_get_workspace_usage` |
| `exports:read` | `narriflow_get_clip_export`, `narriflow_get_export_download`, `narriflow_get_editor_package`, `narriflow_get_operation` (export), `narriflow_create_review_handoff`, `narriflow_list_review_rounds`, `narriflow_get_review_round` |
| `autopilot:read` | `narriflow_list_autopilot_rules` |
| `publishing:read` | `narriflow_list_social_accounts`, `narriflow_get_publishing_options`, `narriflow_list_social_publications`, `narriflow_get_social_publication` |
| `processing:write` | `narriflow_submit_video`, `narriflow_create_captioned_video`, `narriflow_upload_video`, `narriflow_generate_clips` |
| `exports:write` | `narriflow_create_clip_export`, `narriflow_create_editor_package` |
| `autopilot:write` | `narriflow_create_rss_autopilot_rule`, `narriflow_run_autopilot_rule_now` |
| `publishing:write` | `narriflow_prepare_social_post`, `narriflow_propose_social_post`, `narriflow_schedule_social_post`, `narriflow_recheck_social_publication`, `narriflow_confirm_social_publication`, `narriflow_publish_social_publication_again` |

New API keys default to all five read grants; writes require explicit grants.
Run-now requires `processing.consume`, marks the rule due, preserves worker
leases and uses normal quota admission.

Mutations require explicit workspace selection and, except for an editor
package, a UUID `clientIdempotencyKey`. Retry unchanged input with the same key after a lost
response. Changed immutable input returns a typed conflict. Domain records
and replay receipts commit together. Link submission commits ingest and
generation settings together, using canonical Content Pack defaults/quota.
New forced generations cannot overlap active generation work.

`narriflow_submit_video` and `narriflow_upload_video` accept an optional
`brandProfileId` from `narriflow_list_brand_profiles`; omitting it applies the
Workspace default Brand Profile when intake is admitted, so a retry keeps its
identity even if the default changes.

`narriflow_submit_video`, `narriflow_upload_video` and
`narriflow_generate_clips` also accept `recipeId` from `narriflow_list_recipes`
in place of `brandProfileId`, `generation` and `finishing`; sending both is a
validation error. The Recipe is read when the request is accepted and the
result reports `recipe: { id, revision }`; a retry after the Recipe was edited
replays the original result. `narriflow_create_rss_autopilot_rule` requires
`recipeId` and takes no settings of its own.

`narriflow_submit_video`, `narriflow_upload_video` and
`narriflow_generate_clips` accept an optional `finishing` object (the shared
`finishingSettingsSchema`): `topClips`, `minScore`, `aspectRatios`,
`resolution`, `copyPlatforms`, and `delivery`. It is part of the request
fingerprint and is frozen when the generation is admitted. When the generation
completes, the worker exports the best clips and writes assisted copy, then
emits `finishing.finished`, which `narriflow_list_events` returns. It needs
`campaign.operations` (Pro and above) when it runs; below that the row ends
skipped and imports continue. `bun run mcp:upload --finishing <file>` reads
the same object from a JSON file.

`narriflow_propose_social_post` adds a clip's finished export to an account's
Publishing Queue as a draft ([ADR 0015](../adr/0015-publishing-queue.md)). It
skips the confirmation flow of `narriflow_prepare_social_post` because it
approves nothing: it cannot choose a time, and a person accepts the proposal in
Narriflow, which applies the Brand Profile's approval rule then.
`narriflow_list_social_accounts` returns each account's `postingSchedule` and
the Workspace `timeZone`. `finishing.delivery` may be `propose_to_queue` with
`queueAccountIds`; that needs `publishing:write` as well as the tool's own scope.
`send_review_round` is refused inline: it belongs to an Autopilot rule with a
Standing Grant.

`narriflow_create_rss_autopilot_rule` accepts the same `brandProfileId`, or
`null` for none, and stores the resolved Workspace default on the rule when it
is accepted, so later default changes don't move existing rules. It refuses a
profile the plan can't apply. Every RSS Project the rule imports
carries that profile's snapshot. A rule pauses, with `pausedReason` in
`narriflow_list_autopilot_rules`, when its acting member (the creator) loses
access or its Brand Profile can't be applied; a Workspace Owner or Admin takes
it over in Narriflow.

Except for an editor package (below), every accepted mutation returns `operation: { kind, id }` and
`statusTool: "narriflow_get_operation"`. Operation Status follows exactly that
work: an intake (link import or Upload Session) through its stored generation
run, a generation through detection and its frozen renders, or an export and
its formats. It reports `working`, `completed`, `partial`, `failed`, or
`cancelled` with per-clip or per-format outcomes. `narriflow_get_project` is a
Project snapshot and never stands in for accepted work.

List clips, review their editor revisions and create exports for selected
aspect ratios/resolution. Export results report the requested resolution and
the granted resolution and watermark, with `reason: "plan_limit"` when the plan
changed them. Clip lists default to 20, capped at 50. Excerpts are opt-in.
Results contain compact product facts and ordinary review links, never media
URLs, except `narriflow_get_export_download`: on explicit request it issues
fresh Download Grants (15 minutes) for finished files plus SRT and VTT text
derived from the export's frozen snapshot, and `narriflow_get_editor_package`.
Upload grants appear only in App metadata.

`narriflow_create_editor_package` prepares one ZIP that holds a finished export
format as layers for Premiere Pro: the picture, titles, graphics, captions, logo
and fades as separate layers, the speech, music and sound effects as separate
tracks, and the original shots. It needs `export.timelines` (Pro and above) and a
clip of up to 10 minutes, and takes a few minutes. It is not an operation:
`narriflow_get_editor_package` reports each format's status and percent, and a
download link once it is ready. The ZIP is available for 24 hours after it is
ready and can be made again; a link works for up to an hour and never after
that. A package that expired or was never made is `editor_package_expired`. A
format has one package, so the tool needs no `clientIdempotencyKey` and stores no
receipt: asking again returns the same package.

To send exports to a client, `narriflow_create_review_handoff` checks Review
Round rules and returns a Narriflow link that opens the composer with those
exports selected. It creates and sends nothing; a signed-in member sets
recipients and sends. Review read tools report status, per-clip decisions and
comment counts without access tokens, passcodes or emails.

Prepare the exact export variant, revision, destination, caption, provider
settings and time before scheduling. Preparation is not approval. Scheduling
requires an accepted MRTR form, App button or authenticated web confirmation
of that same intent, then rechecks review approval. Signed continuations bind
caller/workspace/tool/intent for ten minutes. Accepted scheduling retries can
replay after expiry; expired unaccepted intents require new preparation.
Continuations carry the originating credential kind and granted scopes;
OAuth continuations end no later than the access token that created them.
Recovery tools inspect/reconcile existing operations; publish-again requires
explicit duplicate-risk acknowledgement.

## Configuration

Use app-local environment files or deployment secret stores:

```dotenv
NEXT_PUBLIC_APP_URL=https://app.example.com
CLERK_OAUTH_ISSUER=https://clerk.app.example.com
CLERK_SECRET_KEY=<Clerk backend secret>
MCP_CONTINUATION_SECRET=<one shared secret with at least 32 bytes>

# Optional additions: hostnames for Hosts, full origins for Origins.
MCP_ALLOWED_HOSTS=app.example.com
MCP_ALLOWED_ORIGINS=https://trusted-client.example.com:8443
```

Continuation secrets must match across web/stdio instances that create or
accept state. Keep them out of tracked files and upload-helper environments.
Production URLs use HTTPS. Browser origins match scheme, host and port;
CORS headers appear only for accepted origins. MCP JSON is bounded to 1 MiB;
media bytes transfer directly to storage.

In Clerk, enable audience claims derived from RFC 8707 `resource`, require
PKCE S256, retain hosted user consent, and create all nine application scopes.
Set read defaults and configure each intended application's scope ceiling.
Advertising scopes alone does not grant them. Clients must send the exact
canonical resource matching `NEXT_PUBLIC_APP_URL` plus `/mcp`. Online
verification on every request enforces audience, expiry and Clerk's reported
revocation state. Immediate revocation requires opaque access tokens; Clerk's
JWT access tokens cannot be immediately revoked by calling that verifier.
See [Clerk's OAuth contract](https://clerk.com/docs/guides/configure/auth-strategies/oauth/how-clerk-implements-oauth).

OAuth upload-open and browser publication-confirmation continuations carry an
AES-256-GCM encrypted copy of the originating access token inside their signed
state. Admission decrypts it only on the server and calls the same online
verifier again, checks the acting user and OAuth client, and intersects the
current scopes with the signed grant. Revocation, expiration, removed scopes,
or an unavailable verifier refuse the write. The continuation expires at the
earlier of ten minutes and the original token's expiry. API-key continuations
recheck the current key. Already-open Upload Sessions continue under their
signed-in owner's current authority. Continuation version 3 replaces version 2;
prepare a new request if an earlier handoff is rejected.

Discovery documents are `/.well-known/oauth-protected-resource/mcp`, its root
alias, and the authorization-server mirror. The integration page verifies
discovery, PKCE/scopes advertisement and continuation-secret presence; it
does not establish actual consent or token resource binding.

The budget is 300 authenticated requests per credential/user per minute;
actual denials return 429. During Redis outages, reads/status and accepted
replay remain available; new mutations pause with retryable errors.
Credential/scope failures have standard Bearer challenges. Clerk outages
and throttling have retryable availability responses. Bounded diagnostics
exclude tokens, transcripts, grants and raw provider errors.

## Clients and upload

For installed Codex versions supporting these flags:

```bash
codex mcp add narriflow --url https://app.example.com/mcp --oauth-resource https://app.example.com/mcp
codex mcp login narriflow --scopes projects:read,exports:read,usage:read,autopilot:read,publishing:read
```

For Claude Code:

```bash
claude mcp add --transport http narriflow https://app.example.com/mcp
claude mcp login narriflow
```

Configure ChatGPT's remote connector with the public HTTPS endpoint and
complete its own OAuth consent. Record actual client versions/capabilities
in the [acceptance runbook](../runbooks/mcp-launch-acceptance.md).

The upload tool opens a capable assistant picker or authenticated web handoff.
They reuse Upload Sessions, multipart transfer/resume, exact-object verification
and atomic ingest handoff. The local helper supports Codex/Claude Code:

```bash
# Load NARRIFLOW_API_KEY and NARRIFLOW_URL through your environment/secret store.
bun run mcp:upload --file /absolute/path/video.mp4 --workspace <workspaceId> --key <UUID> [--brand <brandProfileId>]
```

Its key needs `processing:write`. Reuse the same UUID and unchanged file to
resume. The helper prints its idempotency key before networking, prints the
intake operation to follow when it finishes, and never sends
the Narriflow credential to storage. `--settings` accepts a JSON file matching
the MCP generation-settings contract, and `--finishing` one matching the
`finishing` object. Attachment adapters remain disabled
until their specific host file contract is tested.

Stdio runs with `bun --cwd apps/mcp run start`. Supply `NARRIFLOW_API_KEY` and
the existing service database/storage/Redis environment. Signed web handoffs
also require the canonical app URL and shared continuation secret. The upload
helper needs only its key and Narriflow URL, without service credentials.

## Extensions and verification

Versioned `ui://narriflow/v7/` resources use the standard MCP Apps bridge for
upload, progress, clip review and exact-post confirmation. App-only actions
use their public workflow's grants. Static templates can be public-cacheable;
private results use zero TTL. CSP explicitly declares app/storage/media origins.
Cards follow the host's light/dark theme. Clip review groups preview, scores and
Studio navigation; upload shows file selection and committed generation settings.
Signed handoff links and internal identifiers are not printed in the cards.
After a resource-version update, refresh the client's Narriflow tool catalog
before invoking a fresh card. Previously cached cards keep their original resource URI.

Tasks require verified modern per-request extension capabilities. Durable
handles support modern `tasks/get`, `tasks/update` and cooperative
`tasks/cancel`, with five-second suggested polling. Ownership, originating
operation, result contract and terminal snapshot persist for seven days.
Expiry does not cancel domain work; completed outcomes remain immutable.
Tasks read Operation Status, so intake Tasks follow import into generation.
Unsupported clients receive ordinary operation IDs/status guidance.
Task HTTP requests send `MCP-Name` equal to `params.taskId`.

Apply the `OperationReceipt` and `McpTask` migrations before running/deploying
their code. Verify both database URLs select the intended shared database.
Run lint, typecheck, tests, dependency audit, build, `test:mcp:integration`,
`test:integration-api:db` and lifecycle database gates. DB fixtures use disposable schemas.
The opt-in `test:mcp:e2e` checks an existing bearer credential read-only;
it does not establish assistant OAuth consent.

Launch requires actual OAuth workflows in Codex, Claude and ChatGPT plus a
live API-key upload-helper walkthrough. Keep those gates pending until the
[acceptance evidence](../runbooks/mcp-launch-acceptance.md) records them.
