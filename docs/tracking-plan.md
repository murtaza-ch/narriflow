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

- **Cursor.** One `ProductEventCursor` row holds the last row sent, ordered by write time then ID. Each run pages forward from it and stops two minutes before its scheduled time, leaving room for rows still committing. The cursor moves only after PostHog accepts a page. A missed run or a failed send is caught up by the next run.
- **Bounds.** A run sends at most 10 pages of 2,000 rows and logs `product_events_backlog` when it stops at that limit. The next run continues from the cursor.
- **Resends.** Two overlapping runs can send one page twice. PostHog deduplicates it by `uuid`. The first run with no cursor starts one hour back.
- **Kept only.** The query reads only the rows it maps, so the run limit counts only events it sends. To add an event, map its ledger row in that file.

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

PostHog in the browser sends only `$exception`, the three intent events above, and `$pageview` on public pages: the landing page, `/pricing`, `/privacy`, `/terms`, `/connector`, `/docs` and `/blog`. Autocapture, `$pageleave`, web vitals and dead clicks are off. App pages send no pageview. Text stays masked and session replay is off.

## Recommended definitions

These are starting points to confirm against real usage.

- **Activation:** `clip_generation_complete` within 24 hours of `user_sign_up`. It is the first time a person sees the product's value.
- **Retention:** a returning `project_create` within 7 and 30 days of activation. Check for a curve that flattens.
- **North star:** clips exported per active workspace each week (`clip_export_complete`), which sits closest to the value paying customers get.
