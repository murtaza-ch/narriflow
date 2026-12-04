# 30 - Bind Clip Preparation to source, window and engine

**Spec:** `../design-preparation-binding.md`. Sol signed it off "correct and valid" in `../review-sol-design-binding-4.md` after four rounds. The owner approved building it on 2026-12-05, and it ships in the same single quiet deploy as tickets 24–29.

**What to build:** the whole design, with no deviations unless the code proves one is required. If it does, stop and report with evidence before diverging. This covers:
- Part A, the key, adoption and the single command path
- Part B, the editor retain rule with its atomic guard and retries
- the dedicated stale wake
- restore representative choice
- the effective-window evidence choice
- audiogram colour invalidation
- the migration in its unapplied-history variant: delete `20261204150000_clip_preparation_input` and add the new migration. Before deleting it, the orchestrator confirms it is absent from `_prisma_migrations`; assume absent.
- the deletions the design lists
- policy version 10

**Also in scope:** the Studio waveform follow-up the design leaves out. On an audio-only clip, the Studio must re-acquire the proxy after a colour change retires it, so the user doesn't see the old-colour waveform until a reload.

**Tests:** every pure test in the design's §8, including:
- the eight-rejected-rows-plus-ninth-in-flight candidate search
- the Part B intervening-publication race on the field, replace and reset paths
- the lost-response no-op test kept
- the stale wake with an errored driver and no hourly recovery
- the declined-settlement caller test
- the restore selection
- the effective-window evidence choice

Then do the design's §8.2 SQL reading checklist and record the result in Comments, statement by statement.

**Blocked by:** none, but see the coordination rule in the delegate brief about ticket 29's media files.

**Status:** done

## Comments

Built per `../design-preparation-binding.md` with no deviation that changes behaviour. The small differences are listed last, each with the reason.

### Commits (dev, not pushed)

| SHA | What |
|---|---|
| `7f6237b6d` | Core: validators, services, db, generated migrations json, docs, tests |
| `8576ff926` | Part B: editor retain rule, atomic `expectedPreview` guard, retries |
| `e6a85c10c` | Media: prepare over the bound window; renderer reads the frozen `edit` |
| `8cf374326` | Studio: an audio-only clip re-acquires its proxy after a colour change |

The media colour parameter (`highlightColor` in `tasks/clip-preview.ts`) was in the working tree when ticket 29 committed that file, so it landed in `742c2c1b0`. `e6a85c10c` carries the rest of the media change. `composition-ffmpeg-adapter.ts`, `source-frame-grid.ts`, `layout-evidence-runtime.ts` and `tasks/clip-render-attempt.ts` carry other work (ticket 31) and were not touched. `clip-composition-plan.ts` was NOT touched.

### Behaviour change per file

- `packages/validators/src/clip-preparation.ts`: input v2 holds `window {startMs,endMs}`, `speech` in the window and `audiogramColor`; the `document`, `editorRevision`, `wholeSource` and `llmModel` fields are gone. `clipPreparationInputFields` is the bare object (use it for `.omit`); the schema adds the positive-window and audio-only-colour refine. `render-execution.ts`: the capsule carries a frozen `edit` and `prepared: {result, layout}`, with no `prepared.preview`.
- `clip-preparation-window.ts` (new): `preparationNeed`, `preparationWindow` (padded, integer ms, always contains the need), strict ms `preparationContains`, `previewWindowOf`, `preparationAudiogramColor`.
- `clip-preparation-authority.ts`: `preparationBindingHash` over the document-free key, `serves`/`unusable`, `linkedPreparationAdmission`, `selectPreparationAdoption` (a, b1, b2), `stalePreparationWakeKind`, and `liveInput` as the single completion authority.
- `clip-preparation.ts`: admission query (a), exact and covering reads, the dedicated `stale_<hash>` wake, `unusableWithinTransaction`, `readLiveFacts`, input built from live state, no stored input copy.
- `render-group-lifecycle.ts` / `render-group-execution.ts`: a declined recheck in `failPreparation` throws retryable `render_input_unavailable`; terminal is returned only after a real settlement; `capsuleMatchesWork` compares the frozen edit.
- `render-input-snapshot.ts`: fence reads `p."sourceProbe"` and `source."sourceVideoBinding"`, plus the transcript read; the capsule is built from `edit`.
- `execution-preparation-restore.ts`: usable rows only, the `Clip` join, `engineHash`, no `editorRevision`, no failed rows, an in-flight row yields to a usable completed one; the group pick no longer reads the export identity; the link phase uses `adoptableForRestore`.
- `clip-preparation-policy.ts`: version 10; `clipPreparationPreviewWindow` is deleted.
- `clip-editor-document-persistence.ts`: `previewEffect` (window change, judged on the effective window, or an audio-only colour change) decides retain or retire; `commit` guards on the observed preview tuple; `mutateProjectSelection` guards per clip in its locked select. A guard miss re-plans.
- `apps/media/src/prepare-clip.ts`: window from `input.window`; audiogram colour from `input.audiogramColor`. `render-group.ts` / `render-group-cli.ts`: read the frozen `edit`; `previewStorageKey: null`.
- Studio: `documentWindowFingerprint(document, audioOnly)` adds the lower-case highlight colour for an audio-only clip, so the proxy is dropped and re-fetched after a colour change.
- Migration `20261205000000_clip_preparation_window_binding` replaces the deleted `20261204150000_clip_preparation_input`; `database-migrations.json` regenerated. Docs: GLOSSARY, ADR 0019 and 0027.

### Verification (exact counts)

- biome on every changed file: clean (41 files).
- `tsc --noEmit`: validators, services, media, api-client, api, web, composition-plan all exit 0.
- `bun test`: services 1982 pass / 1572 skip (PostgreSQL) / 1 fail; validators 1593 pass; api-client 246 pass; api 1026 pass / 60 skip / 1 fail.
- The two failures are not mine and fail without my files: services `review guest security primitives > PBKDF2` (5 s timeout under load average 30 to 45); api `scripts/gates/deployed-http-acceptance.test.ts` (`errorName: 'TypeError'` vs `'unknown'`, a script outside this change).
- Web: the Studio preview file passes. Targeted web files `social-accounts-panel` and `one-time-credentials` pass alone; `recipe-editor-interactions` spawns a browser fixture and times out at 5 s under this load; `motion-graphic-previews` timed out at 37 to 103 s. None import a file this ticket changed.
- `bun test apps/media/src`: 1631 pass / 1 skip / 10 fail in the full run (1497 s). Three of the ten were my `prepare-clip.test.ts` using `.omit` on the refined schema; fixed, and `prepare-clip.test.ts`, `render-group-evidence.test.ts` and `clip-preview-audiogram.test.ts` now pass (5 tests). The other seven are outside this change: `camera-cut-timing` padded-cut-inserted (ticket 31's uncommitted frame-grid work), `worker-process` memory sampling (negative RSS on macOS) and descendants reaping, `real probes` and `font collections` (5 s timeouts), the 64-scene transport (120 s under load), and the Motion Graphic tweet-card parity (9.8 s).
- `test:inventory`, `openapi:check`, `build:worker`, `check:web-split`: pass.
- `prisma migrate diff` from the schema before the `input` column (`eab1c8f60~1`) to the current one: drop the old unique, drop `editorRevision`, add `windowStartMs`, `windowEndMs`, `audiogramColor`, add `ClipPreparation_adoption_idx`. It matches the migration; the partial unique index and CHECKs exist only in SQL, as Prisma cannot express them.

### Tests added or rewritten

- Services: `clip-preparation-authority.test.ts` (33): headline same-hash case, every key component, strict containment and the 50 ms contrast, candidate search (eight rejected rows plus a ninth in-flight, plus a ninth usable), the exact in-flight row never inserts, linked rows, the stale wake with a queued P, no attempt, no watchdog and an acknowledged-but-errored driver (no hourly recovery), publication, restore. `render-group-preparation-settlement.test.ts`: the declined-settlement caller test, both branches. `clip-editor-preview-retention.test.ts` (14): the intervening-publication race on the field and replace paths, the project-selection path, the lost-response no-op kept, audio-only trim plus colour, no guard when the proxy is untouched. `clip-editor-document-persistence.test.ts` (69), `clip-preparation-sql.test.ts` (text guards), plus updated input, policy, manifest, runs, snapshot and execution-input tests.
- api: `scheduler.test.ts` stale wake. Media: `clip-preview-audiogram.test.ts` and the updated prepare/evidence tests. Web: `studio-editing-session-preview.test.ts`.

### §8.2 SQL reading checklist (no PostgreSQL run; read in the committed code)

1. **Migration.** `prisma migrate diff` above matches the column, index and unique-drop DDL. The trigger function differs from `20261031020000` only in the two `ROW(...)` lists (window and colour in, editor revision out); `CREATE OR REPLACE` instead of `CREATE`. Order inside the one `BEGIN … COMMIT`: add columns, drop defaults, add CHECK, replace function, replace `ClipPreparation_positive`, drop `editorRevision`, drop the full unique, create the partial unique and adoption index. The CHECK is `"windowStartMs" >= 0 AND "windowEndMs" >= "windowStartMs"`, so `[0,0]` passes. No `UPDATE` or `DELETE`. `clip-preparation-sql.test.ts` pins all of this. The unapplied variant never created `input`, so no `DROP COLUMN "input"`.
2. **Fence live read.** The snapshot statement adds `p."sourceProbe"` and `source."sourceVideoBinding"`. It is still a separate statement after both lock statements (`run_lock`, `group_lock`, `Clip FOR UPDATE`); same scope; plain selects.
3. **Fence transcript read.** `readUtterances` is `tx.transcript.findUnique({ where: { projectId } })`, called after the Clip lock and the snapshot.
4a. **Admission query (a).** Raw SQL: `#>> '{preview,storageKey}' = clip.previewStorageKey` and `#>> '{layout,reason}' IS DISTINCT FROM 'analysis_unavailable'` both sit before `ORDER BY p.id LIMIT 2`. `#>>` is NULL on a missing path and `IS DISTINCT FROM` keeps null or measured layouts. It is skipped when the clip has no proxy. Runs inside admission's locks.
4b. **(b1).** `findFirst({ where: { projectId, clipId, deploymentEpoch, bindingHash, status in queued|running } })`; at most one row by the partial unique index.
4c. **(b2).** `findMany` with `windowStartMs lte`, `windowEndMs gte`, in-flight, same source revision and engine, `take: 8`, ordered `createdAt, id`. Efficiency only; nothing concludes absence from it.
4d. **Broken-key wake.** `appendExecutionDispatch` with `kind: operation_driver`, `wakeKind: stale_<32 hex>`, `dueAt: row.createdAt`; the identity excludes `dueAt` and `createdAt` is immutable, so a repeat appends the same row. It runs inside admission's transaction after the group lock.
5. **`failPreparation` recheck.** `unusableWithinTransaction`: plain `findUnique` reads of P, the Project source tuple and probe, the source artifact and the transcript, inside its existing transaction after `prepareInputWithinTransaction`'s locks. Read-only.
5b. **Caller.** The SQL is unchanged; a declined recheck throws inside the transaction, so it rolls back and settles nothing. `render-group-preparation-settlement.test.ts` covers both branches with the real `prepareExecution` and `failPreparation`.
6. **Editor commit guard.** `updateMany.where` gains `previewStorageKey`, `previewStartSec`, `previewDurationSec` only when `expectedPreview` is set; Prisma `null` is `IS NULL`; the `editorRevision` guard stays; one statement, atomic with the row lock a publication takes.
6b. **Project selection.** The locked `SELECT … FOR UPDATE` now also reads the three preview columns; a mismatch throws `ProjectSelectionRevisionChanged` (the caller's retry loop re-plans); retired clips null the three columns in the same transaction. Lock statement and order unchanged.
7. **Restore candidates.** Joins `Clip`, filters `engineHash`, in-flight or the completed row producing the current proxy with `analysis_unavailable` excluded, a usable-representative `NOT EXISTS` (in-flight yields to a usable completed row of its key), no `editorRevision`, no `'failed'`. Paging columns (`createdAt`, `id`) are unchanged. The same JSON filters as 4a.
8. **Restore group pick.** The `exportIdentity->>2` term is gone; an unserved first group gives `desired = null`, which is safe.
9. **Admission and restore `create`.** Data adds `windowStartMs`, `windowEndMs`, `audiogramColor` and drops `editorRevision` and `input`; typecheck passes.
10. **Link restore.** The per-group lookup is now `adoptableForRestore` (4a, 4b, 4c in the new epoch); it never inserts and the recovery locks are unchanged.

Unchanged and untouched: `eligibleAdmittingRunsSql`, both fence lock statements, the `inputForGroupIdentity` lock CTE and snapshot statement, `admission()`'s `updateMany`, `lockPreparation`, `wakeGroups` and every other `render-group-lifecycle.ts` query.

### Deploy steps

1. Same single quiet deploy as tickets 24 to 29 (and 31 if it ships with them). Policy version 10 needs no separate bump.
2. Apply `20261205000000_clip_preparation_window_binding` only under the cutover fence (`docs/runbooks/serverless-cutover.md` steps 3 to 5 and 9: admission closed, `ClipPreparation` and `RenderGroup` drained). The migration deletes no row (`RenderGroup.preparationId` cascades). Old rows keep `[0,0]` and are dead by engine hash.
3. Deploy the API Worker (`wrangler deploy`; the dev push deploys web only). It carries the generated migration list.
4. Rebuild the media image and update the Worker `MEDIA_*_TOOLCHAIN_FINGERPRINT` values to the new runtime id.
5. Before applying, the orchestrator confirms `20261204150000_clip_preparation_input` is absent from `_prisma_migrations`. If it was applied, the forward variant (`DROP COLUMN "input"` after the function) is needed instead.

### Deviations and caveats

- `previewEffect.windowChanged` is judged on the effective window (after sentence snapping), so a raw trim that snaps back is no change. Reason: the render renders the snapped window, so judging the raw trim would retire a still-valid proxy.
- `preparationWindow` is widened to always contain the need, including at the 0 and duration clamps (tested at 0.5 ms past the duration).
- `ReadyClipPreparation` is trimmed to `{preparationId, bindingHash, preparation, edit, result}`.
- Some constants were renamed `FENCE_*`.
- The wake and settlement integration tests compose the real pure authority, dispatch identity, scheduler wake path and the real `prepareExecution` and `failPreparation` over stubbed transactions. The real `ClipPreparationService` cannot run without Postgres, so its SQL has reading review and text guards only.
- The four `*.db.test.ts` files were adjusted mechanically and never run (the gates are disabled), so their edit-retention semantics are unverified.
- The Python media tests were already stale against the current layout schema and were not touched.
- The Studio colour follow-up is covered by a unit test of the fingerprint; no browser check was run.
