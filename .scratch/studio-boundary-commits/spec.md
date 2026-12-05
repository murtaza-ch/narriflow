# Studio boundary commits (option D)

Owner decision 2026-12-05: stop autosaving Studio edits to the cloud. Edits live in memory and in the Device Draft (IndexedDB). The cloud (PUT /api/projects/:id/clips/:clipId/editor) gets one revision only at a real boundary. Owner rule: **no guesses — every claim and every behaviour must be backed by code you read or a test you ran.**

Evidence behind the decision: `.scratch/editor-save-trace/report.md`, `opus-deep-dive.md`, `sol-options.md`, `astra-options.md`. Do not re-research; build.

## Code map (verified)

All under `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`.

- `studio-editing-session.ts` — the session. Autosave lives in `markCloudDirty()` (~1230) → `scheduleCloudAutosave()` (~1270, `delay = min(1500, max(0, 5000 - dirtyFor))`). Other autosave entry points: `scheduleCloudAutosave()` after device-choice conflict resolution (~1194), after resume merge when `refreshPolicy.autosaveMergedDocument` (~1602/1740), on session start / ownership gain when dirty (~2949, ~3166). The tail of `startCloudCheckpoint()` (~1478) re-saves whenever still dirty+pending with no attempt (an autosave chain). The online handler in `initialize()` (~2835) calls `wakeCloudCheckpoint()` whenever dirty and state is offline/retrying.
- Boundaries that already exist and must keep working: `checkpoint-cloud` / `prepare-cloud-revision` operations (`waitForCloudCurrent` → `wakeCloudCheckpoint`), `close` with `reason: "unmount"` (awaited checkpoint, `CLOSE_CHECKPOINT_TIMEOUT_MS`), `close` with `reason: "pagehide"` (keepalive), `studio-leave.ts` (in-app leave waits ≤5 s), export via `prepare-cloud-revision` in `studio-shell.tsx` `handleExport` (~1900), emoji suggest via `checkpointCloud` (`emoji/studio-caption-emojis.tsx:60`).
- `handleSave` exists in `studio-shell.tsx` (~1865) and is put on the Studio context, but **nothing calls it** (grep). Cmd/Ctrl-S is not bound. Bare `S` is Split (keyboard-shortcuts-modal.tsx).
- Window fingerprint: `documentWindowFingerprint()` (~644) = clipStartSec:clipEndSec (+ highlight colour for audio-only). Proxy polling/adoption only runs when the working window equals the cloud window (~2545 `target === cloudTarget`). So a window-changing trim must commit, or the preview falls back to the full source until the next commit.
- Header status: `top-bar.tsx` `AutosaveIndicator`; `projectStudioSaveState()` in `studio-shell.tsx` (~248) maps cloud state `pending` → `"local"` → label "Saved on this device".

## Behaviour to build

Commit (one PUT of the current document) only when:
1. In-app leave (existing `checkpointBeforeLeaving` / unmount close). Keep.
2. Page hide (existing keepalive). Keep.
3. Export, emoji suggest, and any other Studio action whose server route reads the saved clip editor document (see Audit). Keep/add `checkpointCloud` / `prepare-cloud-revision` barriers.
4. A trim whose resulting window fingerprint differs from the cloud document's window fingerprint: in the `trim` operation, after applying, call `wakeCloudCheckpoint()`. Use the same `fingerprintOf` the proxy eligibility uses. A trim that leaves the window equal to the cloud window does not commit.
5. Explicit save: Cmd-S (mac) / Ctrl-S (win) anywhere in the Studio → `handleSave`. Always `preventDefault()` on that combo (so the browser "Save page" dialog never opens), even when clean or read-only. A small "Save" text button next to the status when there are unsaved changes. Add "Save" to the keyboard-shortcuts modal (General group).

Nothing else commits. In particular: ordinary edits, undo/redo, coalesced gestures, resume merges, conflict resolution choosing the device, take-over with a dirty draft, session start with a recovered dirty draft, and coming back online must **not** start a save on their own.

Retries: a commit that was requested (a waiter exists, or a boundary in 1–5 started it) keeps today's retry/backoff and online-resume behaviour until it reaches a terminal state. Introduce one explicit piece of state for "a commit is owed" (e.g. `cloudCommitRequested`), set by `wakeCloudCheckpoint()`, cleared when the cloud becomes current or a terminal/blocked state is reached. Use it to gate: the `startCloudCheckpoint()` tail re-save, the online-resume `wakeCloudCheckpoint()`, and retries. Edits made while a requested commit is in flight: if a waiter is still waiting (it waits for "current"), save again; if the commit came from trigger 4 or Cmd-S with no waiter left, do not chain another save — the document is simply dirty again.

Delete (no dead code, no flags): `scheduleCloudAutosave`, `cloudAutosaveTimer`, `cloudDirtySince` (unless still needed for something real — prove it), `autosaveMergedDocument` from `refreshPolicy`, and the automatic calls listed above. Update comments that describe autosave.

Keep unchanged: Device Draft writes (100 ms debounce) and recovery/merge, Web Locks lease + take-over, revision fencing, `retireDerivedAssetsForAcknowledgedChange`, beforeunload guard, keepalive, export barrier, revert-to-cloud, reset-to-original.

## Header copy

- cloud `current` → "Saved" (unchanged).
- cloud `pending` (dirty, nothing in flight) → label "Unsaved changes", with a small "Save" text button, and a tooltip: "Kept on this device. Saves when you leave, export, or press ⌘S" (Ctrl+S on Windows — use the platform detection the shortcuts modal already uses). Remove the "Saved on this device" wording for this state; the existing `idleButDirty` "Unsaved changes…" branch should collapse into this one state.
- Other states (saving, offline, error, blocked, degraded, read-only) unchanged.
- Follow existing SaveStatus styling and the Studio `studio.*` tokens; no borders, soft fills (see neighbouring buttons in top-bar.tsx).

## Audit (required, evidence-based)

List every call the Studio makes to the API (grep `studio-api.ts`, `tool-panels/*`, `transcript/*`, `emoji/*`, `studio-text-layers.tsx`, generated images, audio, censor, clip-from-selection, dubbing/title/AI tools if present). For each, open the API route + service it hits and decide whether the server reads the clip's saved editor document / `studioEdits` / clip window / editorRevision. Record the answer with file:line evidence in `.scratch/studio-boundary-commits/audit.md`. Where the server reads saved state and the call can run while the Studio has unsaved edits, add a `checkpointCloud` barrier before the call (pattern: `emoji/studio-caption-emojis.tsx:60`) — or explain why it is not needed. Do not add barriers on a hunch.

## Tests (empirical — counts, not vibes)

Use the existing fake runtime/clock in `studio-editing-session-cloud.test.ts` (it already controls timers). Rewrite the autosave-dependent tests there (≈22 references) to the new contract; do not leave tests asserting the old 1.5 s behaviour. Required assertions on the number of `cloud.save` calls:
- 20 edits + undo + redo, then advance the fake clock 10 minutes → 0 saves; state `pending`, `dirty: true`.
- `checkpoint-cloud` → exactly 1 save; result `cloud-current`.
- Edit during an in-flight requested commit with a waiter → exactly 2 saves, waiter resolves current. Same without a waiter (Cmd-S / trim path) → exactly 1 save, document dirty afterwards.
- `trim` changing the window → exactly 1 save; `trim` with the same window → 0 saves.
- `close` unmount while dirty → exactly 1 save; `close` pagehide while dirty → keepalive called once, 0 saves.
- `prepare-cloud-revision` while dirty → exactly 1 save.
- Resume merge leaving the document dirty → 0 saves. Take-over/start with a dirty recovered draft → 0 saves. Going offline→online while dirty with no requested commit → 0 saves; with a requested commit that failed transiently → it retries.
- A requested commit that fails transiently retries with backoff (existing behaviour).
Plus a shell/top-bar test (existing test style in this folder) that Cmd-S and Ctrl-S call save and `preventDefault`, and that the pending state renders "Unsaved changes" with a Save button.

## Docs

- `docs/adr/0002-studio-editing-session.md`: add a short dated amendment (2026-12-05) to Consequences: cloud convergence is boundary commits (leave, page hide, server reads, window-changing trim, explicit save), not timed autosave; why (measured trace, revision/render churn, write load).
- `docs/runbooks/studio-editing-session.md`: update any checks that assume autosave; add the checks: idle 15 s after edits → no PUT; leave → one PUT; export → one PUT first; window trim → one PUT and proxy returns; reload with keepalive blocked → draft recovered.
- `GLOSSARY.md`: update the entry if one describes Studio autosave/cloud checkpoint (grep first).

## Verification you must run and paste results of

- `bun run --cwd apps/web test` (or `bun test` scoped to the studio folder first, then the full web suite)
- `bun run typecheck`
- `bun run lint`
- `bun run check:web-split`
Do not run PostgreSQL gates, `next build`, or other heavy suites (AGENTS.md). Do not commit; leave changes in the working tree and list every changed file. Peers share this checkout: do not touch unrelated files or revert others' changes.

## Out of scope (separate follow-up)

Server path slimming in `apps/api/src/domains/studio/routes.ts` / `clip-editor-document-persistence.ts`. Do not touch the API in this change.
