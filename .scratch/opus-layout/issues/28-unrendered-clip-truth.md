# 28 - A clip with nothing preparing says so

**Source:** ticket 27, point 3. A clip can have no evidence with no render or preparation queued: it was never rendered, or every render failed before preparation. The Studio now shows "Finding the best layout…" forever for such a clip. That is false.

**What must hold:**
- The Studio's layout read (`GET .../layout`, first-party; find the route and service) also returns whether a preparation for this clip is queued or running.
  - Use one boolean or one small enum, computed from durable state: render groups or preparations for this clip that are queued or running. No clock.
  - Keep the query narrow and indexed. Say which index it uses.
- Status mapping in `layout-menu-model.ts`:
  - evidence missing + something in flight → pending, with today's "Finding the best layout…"
  - evidence missing + nothing in flight → a distinct state whose copy says layouts are chosen when the clip is exported (or rendered; match the button the user has)
  - Both states plan the same way (ticket 25's rule) and offer no picker.
- The settle refetch from ticket 27 re-reads the new field too, so an export started from the Studio flips the state to pending.
  - If nothing fires when an export is queued, also re-read once when the Studio itself starts an export.
- The api-client domain type, the admission declaration (if one is needed) and the OpenAPI document (only if the route is public) are updated.

**Tests:**
- [x] The service query: in flight vs. not, as pure or SQL-shape tests. No DB suites.
- [x] Status mapping: the four combinations of evidence present/missing × in flight/not.
- [x] The Studio flips from "chosen when exported" to pending after an export starts, then to available when it settles. Use fake timers.
- [x] `bun run --cwd apps/api test:inventory` and `openapi:check` pass.

**Scope:** `packages/services` (the layout read), `apps/api` (the route), `packages/api-client`, and the Studio layout model and session.

**Blocked by:** 27 (done)

**Status:** done

## Comments

**What changed**
- `GET /api/projects/:id/clips/:clipId/layout` (first-party Studio route, not in the public OpenAPI document, admission unchanged) returns `{ evidence, preparing }`. `ClipService.getClipLayoutEvidence` became `getClipLayout`; the old name is gone.
- `preparing` is true when a render or export of this clip is queued or running (`packages/services/src/clip-layout-in-flight.ts`). It reads durable state only.
- `layout-menu-model.ts`: `LayoutEvidenceStatus` is `pending | unprepared | available | failed`. `layoutEvidenceStatusFromNotices(codes, preparing)`: `layout_analyzing` is `pending` while `preparing`, else `unprepared`. Copy: `LAYOUT_STATE_COPY.unprepared` = "Layouts are chosen when this clip is exported." Both states plan the same (same `layout_analyzing` notice, ticket 25's rule) and offer no picker, tiles or crop. The preview's notice text follows the same flag (`compositionNoticeText` context `layoutPreparing`).
- Session: `fetchLayoutEvidence` is now `fetchLayout() -> { evidence, preparing }` (api-client `queries.layoutEvidence` is `queries.layout`). The snapshot gains `layoutPreparing` (true until the first read, so a clip never flashes "chosen when exported" before the server answered) and `layoutEvidenceStatus` can be `unprepared`. Any read adopts the new flag, so the existing 2 s -> 5 s -> 30 s poll and the settle read from ticket 27 both carry it.
- `studio-shell.tsx`: after the Studio queues an export it dispatches `preview.refresh-layout-evidence` once (nothing else fires at queue time: the progress stream settle only fires on completion).
- ADR 0027 and `studio-layouts.mdx` describe the state.

**The query and its index**

Prisma (`clipLayoutInFlightWhere`):

```ts
prisma.clipRender.findFirst({
  where: {
    clipId,
    status: { in: ["pending", "rendering"] },
    OR: [{ workflowRunId: null }, { workflowRun: { status: { in: ["queued", "running", "waiting"] } } }],
  },
  select: { id: true },
});
```

Equivalent SQL:

```sql
SELECT cr."id"
FROM "ClipRender" cr
LEFT JOIN "WorkflowRun" wr ON wr."id" = cr."workflowRunId"
WHERE cr."clipId" = $1
  AND cr."status" IN ('pending', 'rendering')
  AND (cr."workflowRunId" IS NULL OR wr."status" IN ('queued', 'running', 'waiting'))
LIMIT 1;
```

- Index: `ClipRender_clipId_aspectRatio_idx` on `("clipId", "aspectRatio")`, used on its `clipId` prefix. A clip has one ordinary row per ratio plus one row per export, so the range is a handful of rows; `status` and the run join (`WorkflowRun` primary key) filter within it. No new index or migration.
- A variant admitted but not yet bound has `workflowRunId` null (`workflow-run-lifecycle.ts` binds it, or fails it past its deadline), so it counts as in flight.
- No clock appears in the query.
- I used `ClipRender` joined to its run, not `RenderGroup`: `RenderGroup` has no index led by `clipId` (its unique key starts with `workflowRunId`), so a group query would scan every queued or running group. `ClipPreparation` is not needed either: a preparation only exists inside a live render group, whose variants are still pending or rendering, and `ClipRender` also covers the gap before the preparation row is created.

**Tests**
- `clip-layout-in-flight.test.ts` (3): the where shape (clipId-led, no time) and in flight vs. not against a fake reader. No DB suites.
- `layout-menu-model.test.ts`: the 2 x 2 status table (evidence present or missing x in flight or not, plus failed), and pending/unprepared planning the same with no choices, tiles or pins, differing only in copy.
- `studio-editing-session-preview.test.ts` (ManualRuntime, fake time): unprepared -> an export starts (settle/refresh intent) -> pending -> available; a typed failure stays failed whether or not anything is in flight.
- `composition-preview-adapter.test.ts`: the `layout_analyzing` notice reads "Layouts are chosen when this clip is exported." when nothing is in flight.
- `studio-api.test.ts`, `routes.test.ts`: the `{ evidence, preparing }` payload.

**Deviations / notes**
- The route is first-party, so `openapi:check` is unaffected (still 32 operations) and `admission.ts` is unchanged.
- The Studio navigates to the export page right after queuing, so the dispatch after queueing mostly matters for a slow route change; a Studio reopened later reads fresh anyway.
- A render or export started elsewhere (another tab, the Project page) flips an open Studio on its next poll (at most 5 s in the first six minutes, then 30 s). The poll runs while evidence is missing, whichever of pending or unprepared it is.
- `studio-transcript-invariants` "base-verified exemption list" test fails on the shared tree: it hashes the cue model, and `packages/composition-plan/src/clip-composition-plan.ts` (the cue derivation) carries someone else's uncommitted edit (`crops && measured`). It is not in my diff.
