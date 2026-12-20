# Tracking plan

The catalog of product analytics events in PostHog. Change this file with the code. [Alerting](runbooks/alerting.md) covers errors and paging.

## Rules

- **Names:** `object_action`, lowercase, present tense, from a fixed verb list. Never put a value in a name: use a property.
- **Facts come from the server, intent from the browser.** Server events cannot be blocked and only exist if the work committed. They use different verbs from browser events, so nothing counts twice.
- **Identity:** `distinct_id` is the Clerk user ID on both sides. Never an email.
- **Properties:** IDs, plan and enums only. Never titles, captions, transcripts or links. Server events read named columns and never row `metadata`.
- **Workspaces:** every forwarded event carries `workspace_id` and `plan_tier`, the Workspace's tier when the event was forwarded. Browser events carry neither; join them through the person. PostHog group analytics is a paid add-on, so it is not used.
- **Person plan:** `plan_tier` on a person changes only on a billing event. Other events fill it in once, for a new person.

## How server events reach PostHog

`packages/services/src/product-events.ts` runs in the hourly cron and forwards ledger rows to PostHog, using each row's ID as the event `uuid`. Events appear up to an hour late.

- **Cursor.** One `ProductEventCursor` row holds the last row sent, ordered by write time then ID. Its migration writes it an hour before the migration ran, so a failed or skipped first run cannot move the start. Each run pages forward from it and stops two minutes before its scheduled time, leaving room for rows still committing. A missing row is logged and nothing is sent.
- **Write time.** Each ledger pages on its insertion time. A Project uses `insertedAt`, because upload handoff copies `createdAt` from the session's opening. The event keeps `createdAt` as its time.
- **Acceptance.** Each page goes to PostHog's `/batch/` endpoint in requests of 500 events. The cursor moves only when every request returns a 2xx. A rejection, a network error or a partly accepted page leaves the cursor, and the next run sends the whole page again with the same uuids. Without `POSTHOG_PROJECT_TOKEN` nothing is read and the cursor stays. Requests carry no `sent_at`, so a resent event keeps its stored timestamp.
- **Wrong token.** PostHog answers HTTP 200 to a well-formed token that belongs to no project, so a wrong `POSTHOG_PROJECT_TOKEN` silently drops forwarded events and still moves the cursor. After setting or rotating the token, confirm that server events arrive in PostHog.
- **Bounds.** A run sends at most 10 pages of 2,000 rows and logs `product_events_backlog` when it stops at that limit. The next run continues from the cursor.
- **Resends.** Two overlapping runs, or a cursor write that fails after PostHog accepted a page, can send a page twice. PostHog deduplicates by `uuid`, event, `distinct_id` and day.
- **Known gaps.** A row that commits more than two minutes after its write time, or is written with a backdated write time, can land behind the cursor and is never sent. Interactive transactions stop at 30 seconds, so only an unusually long transaction or a backdated write hits this. A Workspace or billing event resent after the Workspace changed owner carries the new owner's ID, so PostHog counts it twice.
- **Kept only.** The query reads only the rows it maps, so the run limit counts only events it sends. Same-tier billing transitions are filtered there too. To add an event, map its ledger row in that file.

## Funnel

| Stage | Event | Source |
| --- | --- | --- |
| Acquisition | `user_sign_up` | User |
| | `workspace_create` | Workspace |
| Activation | `import_submit` (`source`: `link`, `drive`, `rss` or `file`) | Browser |
| | `project_create` (`source_type`) | Project |
| | `import_fail`, `import_cancel` | Operation. An intake that stopped before a Project existed is attributed to its Upload Session's uploader |
| | `clip_generation_complete`, `_partial`, `_fail`, `_cancel` | Operation |
| | `clip_export_complete`, `_partial`, `_fail`, `_cancel` | Operation |
| Retention | `social_post_schedule`, `social_post_publish` (`publish_delay_sec`), both with `platform` | Ledger |
| Referral | `review_send`, `review_open`, `review_changes_request`, `review_item_approve` | Ledger |
| | `campaign_schedule`, `campaign_approve` | Ledger |
| Revenue | `upgrade_prompt_view` (`target_tier`) | Browser |
| | `checkout_start` (`target_tier`, `billing_interval`) | Browser |
| | `subscription_start`, `_upgrade`, `_downgrade`, `_cancel` | Billing |

Feature adoption: `brand_profile_create`, `brand_profile_apply`, `clip_dub_complete`, `social_copy_generate`, `generated_image_complete`.

### Kept in Postgres, not forwarded

These repeat per clip or per person and would dominate the PostHog bill. Read them from Postgres.

| Not forwarded | Read instead |
| --- | --- |
| `clip_render_complete` | `ClipRender`, `ProjectAnalyticsEvent` `render_completed` |
| `clip_export_create` | `ClipExport` |
| `clip_download_start` | `ProjectAnalyticsEvent` `download_opened` |
| `import_complete`, `import_partial` | A handed-off intake finishes with its generation, so `clip_generation_complete` and `_partial` already count it |
| `social_post_cancel`, `social_post_fail` | `SocialPost`, `PublicationAnalyticsIntent` |

### Browser

PostHog in the browser sends only `$exception`, the three intent events above, and `$pageview` on public pages: the landing page, `/pricing`, `/privacy`, `/terms`, `/connector`, `/docs` and `/blog`. Autocapture, `$pageleave`, web vitals and dead clicks are off. App pages send no pageview. Text stays masked and session replay is off. `utm_content` and `utm_term`, and their `$initial_` forms, are dropped: they are free text and can carry a recipient's name or a tracking token. `utm_source`, `utm_medium` and `utm_campaign` are kept unless a value holds an `@`, plain or encoded.

## Recommended definitions

These are starting points to confirm against real usage.

- **Activation:** `clip_generation_complete` within 24 hours of `user_sign_up`. It is the first time a person sees the product's value.
- **Retention:** a returning `project_create` within 7 and 30 days of activation. Check for a curve that flattens.
- **North star:** clips exported per active workspace each week (`clip_export_complete`), which sits closest to the value paying customers get.
