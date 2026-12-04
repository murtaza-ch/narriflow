# Design: bind Clip Preparation to source, window and engine

Status: revised after Sol's two reviews (`review-sol-design-binding.md`, `review-sol-design-binding-2.md`), 2026-12-05. Ready to build. Nothing is implemented.
This replaces ticket 20 §A (the detached path), ticket 22 §1 and §4, and the unapplied migration `20261204150000_clip_preparation_input`.
Coordinate with ticket 24 (the policy version and `videoClock` bump, and the `clip-preview.ts` arg builders).

Owner decisions (settled):
- Part B ships with Part A.
- `analysis_unavailable` is retried on the next export; `detection_unavailable` stays reusable.
- The effective-window evidence-choice fix is bundled.
- Ticket 26's tie rule (wider evidence wins on equal rank) is unchanged.

---

## 1. Recommendation

1. **The preparation key leaves the document.** The key is:
   - the clip;
   - the committed source object, its revision and its probe;
   - the **padded window** (integer ms);
   - the source speech inside that window;
   - the engine hash;
   - for audio-only sources only, the waveform colour.

   The Clip Editor Document, `editorRevision`, `wholeSource` and `llmModel` leave both the key and the sealed input. They still decide the window, but only through the derived window.
2. **The row carries the parts of the key that are not live facts:** `windowStartMs`, `windowEndMs` and `audiogramColor`. Any command can then rebuild the exact sealed input from live Project, source and transcript state plus the row. It needs no render group and no stored copy of the input.
3. **Groups adopt by coverage, not by id equality.** A render group whose document D needs the effective window `N(D)` can use a live preparation P of the same clip, epoch, source and engine when P's window strictly contains `N(D)` (§2.1) and its key still recomputes from live facts. Admission searches in a fixed order (§3.2):
   - the completed preparation that produced the clip's current proxy;
   - the in-flight row with the exact new key;
   - other covering in-flight rows, as an efficiency step only.

   It inserts only when the exact key has no in-flight row.
4. **One completion authority.** Every preparation command uses the run-status cancel fence (today's "detached" locks and live read) plus recomputation of the key. These are deleted:
   - the group-validation loop in `currentInput`;
   - the stored `input` column;
   - the stored-input checks in `preparationBindingHolds`;
   - the "null input" branch.
5. **The render capsule freezes its own document.** A new capsule field `edit = { editorRevision, wholeSource, llmModel, document }` comes from the group's validated state. Today the render borrows the document from the preparation input, and that is the only reason the document was ever in the key.
6. **Preview validity is strict interval containment.** A proxy is valid for a document when its media interval contains the document's effective window, allowing only ms quantization. For audio-only sources the colour must also match. Three decisions use this rule:
   - publication at completion, which replaces the exact match on revision and document;
   - adoption;
   - the editor's retain decision (Part B), which is made atomic with the commit.

   The 50 ms tolerance applies to layout-evidence classification only.
7. **Ended rows never block a new group.** A failed or superseded preparation fails only the groups already linked to it, and those groups settle at once (§3.4). A new admission ignores it. This also fixes an existing defect (§9.1).

**Effect.** These edits all export with zero preparation work, saving the ~60 s proxy-and-detection pass (2026-11-05 baseline):
- caption, style, layout, B-roll, music, cut, silence and filler edits;
- trims whose new effective window stays inside the prepared padded window.

A trim past the window prepares once, as it does today.

---

## 2. What the outputs depend on (Q1)

Read from `apps/media/src/prepare-clip.ts`, `tasks/clip-preview.ts`, `layout-evidence.ts` and `clip-preparation-policy.ts`. Sol's review confirmed this table.

| Output | Reads | Document involvement today |
|---|---|---|
| Preview proxy, video source | source bytes, probe (frame rate, anamorphic geometry, VFR clock), window, `policy.preview` | window only |
| Preview proxy, audio-only source | source audio, window, `policy.preview`, **`document.captionPreset.highlightColor`**. `buildAudiogramPreviewArgs` bakes the colour in, and the Studio plays this proxy for the audiogram layer. | window + colour |
| Peaks | the proxy file, window, `policy.peaks` | window only |
| Layout evidence | source frames over the window, display geometry from the probe, `speech` (project transcript utterances overlapping the window, `clipPreparationSpeech`), `sourceIdentity = compositionAssetRef("source", projectId)`, `policy.observations`. `clip.id` is only a log field. | window only |
| Manifest | `preparationId`, `bindingHash`, preview window, peaks state, layout | none |

The document reaches the outputs in only two ways.
- **The window.** `computeClipPreviewWindow(resolveClipRenderTiming({ llmModel, utterances: document.transcriptSlice, startSec, endSec }), 4 s, probe duration)`. `getEffectiveClipTiming` expands to sentence boundaries, so the window depends on `llmModel` and the transcript-slice timings. **Key on the derived window, never on those inputs.**
- **The audiogram colour**, on audio-only sources.

The render never reads the proxy bytes. It reads the original source (`render-group.ts:50`) and `prepared.layout`.

### 2.1 The key and the window predicates

```
PreparationKey = canonicalJson({
  version: 2, kind: "prepare_clip",
  projectId, clipId,
  sourceRevision,
  source: { storageKey, etag, byteLength, sha256 },   // committed source_video artifact
  sourceProbe,                                         // proved equal to sourceVideoBinding.probe
  toolchainFingerprint, engineHash,                    // engineHash = sha256(toolchain + CLIP_PREPARATION_POLICY)
  window: { startMs, endMs },                          // W, integer ms, endMs > startMs
  speech,                                              // clipPreparationSpeech(project transcript, W)
  audiogramColor,                                      // sourceProbe.video === null ? captionPreset.highlightColor : null
})
bindingHash = sha256(PreparationKey)
```

`ClipPreparationInput` v2 is that object plus `preparationId` and `bindingHash`. A refine enforces `(sourceProbe.video === null) === (audiogramColor !== null)`.

The new pure module `packages/services/src/clip-preparation-window.ts` defines:
- `preparationNeed(document, llmModel) → { startMs, endMs }`. It takes the bounds of `resolveClipRenderTiming(...)` (the effective window the render renders, `render-input-snapshot.ts:96`) and rounds each to the nearest ms with `Math.round(sec * 1000)`. This rounding is the only quantization allowance (≤ 0.5 ms).
- `preparationWindow(need, probeDurationSec) → { startMs, endMs }`. This is `computeClipPreviewWindow` in ms. It already rounds to 3 decimals, so the conversion is exact, and `preparationContains(preparationWindow(n), n)` always holds, including at the 0 and source-duration clamps.
- **`preparationContains(window, need)` = `window.startMs <= need.startMs && window.endMs >= need.endMs`.** This is strict containment. It is used for adoption, preview publication and Part B retention.
- `storedProxyWindow(clip)` = `{ startMs: round(previewStartSec·1000), endMs: round((previewStartSec + previewDurationSec)·1000) }`.
- Evidence keeps its own rule. `layoutEvidenceCoverage` (ε = 50 ms), `shouldPublishLayoutEvidence` (ticket 26 tie rule) and `chooseRenderLayoutEvidence` are unchanged, except that the render passes the effective window (§3.6). A strict preparation predicate composes safely with the looser evidence rule.

### 2.2 Preview proxy validity rule

Old rule: publish only if the live clip's revision, `wholeSource`, `llmModel` and decoded document equal the admitted ones.

New rule: a proxy cut for window W (and colour c) is valid for document D on clip C iff `preparationContains(W, preparationNeed(D, C.llmModel))`, and, for an audio-only source, `c === D.captionPreset.highlightColor`. Studio seeks `source − previewStartSec` directly on the media element (`studio-editing-session.ts:2232`, `…-media-browser.ts:144`). Strict containment is what guarantees a proxy frame exists for every played source instant.

---

## 3. How render groups adopt a preparation (Q2)

### 3.1 The predicate

`serves(P, G, live)` is pure. It replaces `preparationId === clipPreparationIdentity(...)` everywhere and holds when all of these hold:
- `P.projectId === run.projectId`, `P.clipId === G.clipId` and `P.deploymentEpoch === G.deploymentEpoch` (lineage);
- `P.sourceRevision === live.project.sourceRevision` and `P.engineHash === service.engineHash`;
- `P.bindingHash === bindingHash(keyFor(live, P.window, P.audiogramColor))` (the live key);
- `preparationContains(P.window, preparationNeed(G.document, G.llmModel))`;
- for an audio-only source, `P.audiogramColor === G.document.captionPreset.highlightColor`.

`inputForGroupIdentity` already validates G's document: the frozen, digest-equal snapshot for an export, or the live clip at the configured revision for an automatic group. A valid group's document never changes, so coverage and colour are decided once. Only the live-key half can turn false, when the source, engine or transcript changes.

Also define `unusable(P, live)` = `P.status ∈ {failed, superseded}`, or `P.status === completed` and the live key ≠ `P.bindingHash`. It is pure and needs no group document (§3.4).

### 3.2 Choosing a preparation at admission (P1 fix)

All reads run after admission's locks, in tx1 and again in tx2. None of them uses an arbitrary prefix to prove absence. In order:

**(a) The usable completed preparation is at most one row.**
```sql
SELECT p.* FROM "ClipPreparation" p
WHERE p."clipId" = $clip AND p."projectId" = $project AND p."deploymentEpoch" = $epoch
  AND p."sourceRevision" = $rev AND p."engineHash" = $engine AND p.status = 'completed'
  AND p."readyObjects" #>> '{preview,storageKey}' = $clipPreviewStorageKey      -- the clip's current proxy
  AND (p."result" #>> '{layout,reason}') IS DISTINCT FROM 'analysis_unavailable' -- transient failure is retried
ORDER BY p.id LIMIT 2
```
- Skip the query when `clip.previewStorageKey` is null.
- Proxy storage keys are unique per producing attempt, so the current proxy names one preparation per epoch. The `LIMIT 2` only detects a broken invariant: on two rows, log at error level and treat it as no match.
- Both filters run before the limit, so rejected history can never hide the usable row.
- TS then requires `serves` (containment, live key, colour). If that fails, (a) yields nothing.

**(b1) The exact-key in-flight row.** Compute `K = bindingHash(keyFor(live, preparationWindow(N(D)), colour(D)))`. Then `findFirst({ clipId, deploymentEpoch: epoch, bindingHash: K, status: { in: ["queued","running"] } })`. The partial unique index makes this at most one row, and it serves G by construction.

**(b2) Other covering in-flight rows** with a different, wider key: `status in (queued, running)`, same clip, project, epoch, revision and engine, `windowStartMs <= N.startMs AND windowEndMs >= N.endMs`, ordered by `createdAt` then `id`, `take: 8`, then TS `serves`. This is an efficiency step only. A miss costs one extra preparation and can never cause a constraint violation, because only (b1) proves the absence the insert depends on.

**(c) Insert** a new row for `W(D)` only when (a), (b1) and (b2) all yield nothing. The (b1) absence was proven in the same transaction under the exclusive project advisory lock, so `ClipPreparation_in_flight_key` cannot be violated. The index remains the final invariant.

Rules for completed rows are admission preferences, not validity. They apply only in (a):
- current proxy (the Studio keeps a proxy);
- not `analysis_unavailable` (settled: retried on the next export);
- `detection_unavailable` stays reusable.

Once a group is linked, only `serves` and `unusable` are evaluated.

### 3.3 Identity

- A new admission uses `id = uuidV5(ns, ["admit", epoch, groupId])`. A group inserts at most one preparation, and the insert and the link happen in the same transaction.
- A restore uses `id = uuidV5(ns, ["restore", newEpoch, oldPreparationId])`.
- `clipPreparationIdentity(epoch, clipId, bindingHash)` and `UNIQUE (clipId, bindingHash, deploymentEpoch)` go away. A partial unique index (§6.2) keeps the real invariant: at most one in-flight row per key and epoch.

### 3.4 Admission flow and linked rows (`admitForGroup`) (P2 fix)

tx1 and tx2 take today's locks: workspace usage, project advisory (exclusive), `Project`, `WorkflowRun`, `RenderGroup` and `Clip`, all `FOR UPDATE`. Then they read the snapshot statement and the transcript, unchanged.

**If the group is linked** (`group.preparationId` set), check in this order:
1. **Lineage.** `P.projectId`, `P.clipId` and `P.deploymentEpoch` must equal the group's, or `clip_preparation_input_invalid` (corruption, as today).
2. **Ended.** If `P.status ∈ {failed, superseded}`, return `{ kind: "failed", code: "clip_preparation_failed" }`. This happens **before** `serves`.
3. **Usable.** If `serves(P, G, live)`, call `admission(P)`, which returns ready or wait as today.
4. **In flight, live key broken.** P is `queued` or `running` and `serves` fails. That can only be the live-key half, because coverage and colour were fixed at link time. Two things happen in the same transaction:
   - **Ordinary registration, unchanged.** Call `admission(P)`, which returns `wait` and appends the ordinary registration with its usual identity and due time.
   - **A dedicated preparation wake.** Also append, and return in `dispatchIds`:
     ```
     appendExecutionDispatch(tx, { deploymentEpoch: P.deploymentEpoch, kind: "operation_driver",
       subject: { kind: "clip_preparation", id: P.id }, generation: P.generation, inputHash: P.inputHash,
       dueAt: P.createdAt,                                   // immutable (trigger-protected): retry-stable, already due
       wakeKind: `stale_${liveBindingHash.slice(0, 32)}` })  // non-null; 38 chars, matches the wakeKind pattern
     ```
     - The identity is the subject, epoch, generation and `wakeKind`, and the due time never varies. Repeated admissions for the same broken state therefore append the same row: no `dispatch_conflict` (`execution-dispatch.ts:169`) and no second identity.
     - A different broken state (another live hash) or a new P generation gets its own wake. This covers a later breakage after an earlier wake ran while the key had recovered.
     - The one uncovered case is a recurrence of a byte-identical broken key within one generation after its wake was acknowledged; hourly recovery covers it.
   - **Delivery.** The caller registers the returned id like any admission dispatch (the `dependency_wait` `dispatchIds`). The scheduler's wake path registers an independent continuation (`scheduler.ts:100`), so the wake re-enters authority even when P's original driver has errored. No attempt, lease, watchdog or hourly recovery is needed.
   - **Execution.** A wake is an ordinary `operation_driver` command for P. `prepareExecution` → `lockPreparation` → `liveInput` finds the key broken, revokes any attempt, marks P `superseded` and returns `wakeGroups` dispatches (`clip-preparation.ts:461–466`). `stale_` does not match the `groups_` cursor pattern, so no handler change is needed. The group's next admission reaches step 2 and fails with `clip_preparation_failed` well before its deadline.
   - **If the key recovered before the wake runs,** the wake is a harmless ordinary command: P continues.
   - This path never returns ready and never silently unlinks the group.
5. **Completed, live key broken.** P is `completed` (immutable) and `serves` fails. Return `{ kind: "failed", code: "clip_preparation_stale" }`.

**If the group is not linked:** in tx1, run §3.2.
- If (a), (b1) or (b2) yields a row, call `admission(row)`, which links it.
- Otherwise build input v2 under the group-derived id and admit the cleanup obligation.

Then write the R2 object. Then tx2:
- If the group was linked meanwhile, follow the linked steps above.
- Otherwise run §3.2 again. A hit links it, and the R2 object stays ordinary cleanup work.
- If the fresh key or id differs from tx1's, throw `clip_preparation_input_invalid` so the driver retries.
- Otherwise `lockPlannedExecutionObject`, insert, and call `admission(row)`.

**Group settlement on a failed admission.** `render-group-execution.ts:74` calls `domain.failPreparation(reference, preparationId, { code, unusable })`:
- `unusable` is a callback supplied by `ClipPreparationService`.
- After its own locks, `failPreparation` evaluates `unusable(P, live)` in its own transaction from plain reads (P row, Project source tuple and probe, transcript). This replaces the current status check at `render-group-lifecycle.ts:721`.
- If it holds, the group settles with `code` (`clip_preparation_failed` or `clip_preparation_stale`).
- If it no longer holds (for example, a later serialized transcript replacement restored the original speech), `failPreparation` throws the existing retryable `render_input_unavailable`, as its status check does today. The transaction settles nothing, `prepareExecution` never reaches its `return { kind: "terminal" }`, and the driver retries the command, so the next admission runs before the deadline. `prepareExecution` returns terminal only after `failPreparation` returns normally. That happens when this call settled the group, or when the group was already terminal through the existing early return. Both are safe.

The live-key rule is evaluated in the same transaction that settles, so a completed row is never declared stale on a stale read, and a usable row is never failed.

`readReadyForGroup` requires `serves`. If `serves` fails (it raced the admission that returned ready), it returns null, `render_input_unavailable` is thrown, and the retry reaches step 4 or 5.

### 3.5 Cancel fence (unchanged constraint)

A preparation stays wanted iff at least one run, linked to it through a group at the preparation's epoch, has a status other than `cancelled` or `failed`. This is Sol 05, ticket 20 A.3 and Sol 07 P2. Completed, partial and running runs count.

- The SQL is unchanged:
  1. `eligibleAdmittingRunsSql` (status filter inside the `LIMIT 100` statement);
  2. `WorkflowRun … ORDER BY id FOR SHARE`;
  3. `Clip FOR UPDATE`;
  4. a separate live-read statement (READ COMMITTED);
  5. the bounded re-search.
- Linking G2 to P makes G2's run a fence candidate.
- Admission (exclusive project advisory lock) and preparation commands (shared) are serialized per project. Either the supersession comes first and admission never picks P, or the link comes first and the command sees G2's run.
- Transcript replacement is serialized too. The STT workflow executor takes workspace usage, the exclusive project advisory lock and the Project/run locks (`workflow-run-lifecycle.ts:420`) before replacing the transcript (`:2270`). The live-key rebuild in a preparation command (shared advisory lock) therefore never interleaves with it. **This writer contract is required.** Any future transcript writer must take the exclusive project advisory lock.

### 3.6 What the capsule still freezes per export

`readReadyForGroup` runs under `inputForGroup`'s locks and returns:
- `preparation`: input v2 rebuilt from live facts plus P's row. `bindingHash` equality pins it, and it replaces the R2 read at `render-group-execution.ts:83`.
- `edit = { editorRevision: configuration[2], wholeSource, llmModel, document }` from the group's validated state. Frozen-export variant agreement and automatic revision and member validation (`clip-preparation.ts:209–227`) are kept unchanged.
- `result` and `readyObjects`. `validateClipPreparationManifest` checks against `input.window`.

The capsule sealed in `adoptInput` freezes:
- from the group: `edit`, the variants, the watermark, the export ids, and the dub (`verifyRenderDub` takes `edit.editorRevision`);
- from the export snapshot or the clip: clip metadata and the evidence choice;
- from the project: the brand snapshot, assets and B-roll;
- from P: `preparation` and `prepared.result`;
- `prepared.layout = chooseRenderLayoutEvidence(...)`.

`prepared.preview` leaves the capsule, and media passes `previewStorageKey: null`. The render never reads the proxy, and with adoption the reference can name a retired object. `resolvePackageWithinAuthority` keeps every check but reads the revision from `edit`:
- `input.edit.editorRevision === configuration[2]`;
- for automatic groups, `work.editorRevision === input.edit.editorRevision`.

**Bundled fix (settled).** `chooseRenderLayoutEvidence` gets the effective `timing` window (`render-input-snapshot.ts:96`) instead of the raw `clipStartSec/EndSec` (`:103`). Its 50 ms "full" rule and ticket 26's tie rule are unchanged.

### 3.7 Supersession

A queued or running P is superseded at its next command when any of these holds:
- the epoch changed;
- the project is inaccessible, the workspace inactive or the ingest not ready;
- the source revision, tuple or probe changed;
- the transcript changed `speech` in P's window;
- the engine changed;
- the clip is gone;
- every admitting run is `cancelled` or `failed`.

A document edit never supersedes. A completed P never changes; when its live key breaks, linked groups settle `clip_preparation_stale` (§3.4 step 5), and (a) never adopts it again. `wakeGroups` is unchanged.

### 3.8 Lock order

| Path | Order |
|---|---|
| Admission / `readReadyForGroup` | workspace usage → project advisory (excl.) → `Project` → `WorkflowRun` → `RenderGroup` → `Clip` (all `FOR UPDATE`) → snapshot statement → transcript read → candidate reads (plain) |
| Preparation command (`lockPreparation` → `liveInput`) | epoch `FOR SHARE` → workspace usage (shared) → project advisory (shared) → `Project FOR KEY SHARE` → `ClipPreparation FOR UPDATE` → candidate runs `FOR SHARE` (by id) → `Clip FOR UPDATE` → live read → transcript read |
| `failPreparation` | its existing render-group locks (`prepareInputWithinTransaction`) → plain reads for `unusable` |
| Editor commit (Part B) | `Clip` row lock taken by the guarded `updateMany` (§5.2) |
| Render group command | unchanged |

The preparation command no longer takes `RenderGroup FOR SHARE`. That is the lock set Sol 07 reviewed for the detached path, which is now the only path.

### 3.9 Walkthrough: export D2 after D1

1. Generation: G1 (D1) admits P1 with W1. P1 completes and publishes proxy K1 and the evidence.
2. A caption edit and a layout pin produce D2. The window is unchanged, so the editor does not retire the proxy, and `clip.previewStorageKey = K1`.
3. Export G2 (D2): (a) finds P1, the completed row whose proxy is K1. `serves` holds (`N(D2) ⊆ W1`, live key equal), so `admission()` returns `ready`. The capsule renders `edit = D2` with the clip's or P1's evidence. **No preparation runs.**
4. Trim D2 → D3 with `N(D3) ⊆ W1`. Part B keeps K1, so the export behaves as in step 3. Trim D3 → D4 past W1: Part B retires K1, (a) finds nothing, and the export prepares W(D4) once.

---

## 4. What gets deleted (Q3)

| Deleted | Reason |
|---|---|
| Migration dir `20261204150000_clip_preparation_input` and its manifest line | Never applied (verified in §6.1 step 1). Its column only rebuilt a document-bound input after an edit. The window columns rebuild the new input from live facts. |
| `ClipPreparation.input` and its writes in `admitForGroup` and the restore `create` | Same reason. It also avoids a multi-MB JSONB copy of the document and speech per row. |
| `ClipPreparation.editorRevision`, its CHECK term, its trigger term | A preparation no longer belongs to a revision. Restore's two uses are rewritten (§8.2). |
| `UNIQUE (clipId, bindingHash, deploymentEpoch)` | It encoded "one row per document binding". It now blocks legitimate rows: a fresh row after a failed or superseded one, the transient-failure retry, and a re-cut once the old proxy is retired. A partial unique index on in-flight rows replaces it. |
| `currentInput`'s group loop (`clip-preparation.ts:342–370`) | It existed to rebuild the document-bound input from a linked group. Groups now matter only for the run-based fence. |
| `detachedInput` as a fallback, the `job.input === null` branch, `preparationBindingHolds`' stored-input parsing | The fallback's locks and live read become the single `liveInput`. Live-key recomputation proves more (probe, speech, engine) than equality with a stored copy. |
| `clipPreparationIdentity(epoch, clipId, bindingHash)` | Identity comes from the admitting group or the restored row (§3.3). |
| `preparationPublication`'s exact document comparison and its local `canonicalJson` | Replaced by strict containment plus colour (§2.2). |
| `ReadyClipPreparation.input` and the R2 read in `render-group-execution.ts:83` | The rebuilt input is pinned by `bindingHash`, so this was redundant I/O on every adoption. |
| `RenderExecutionInput.prepared.preview` | Never read, and after adoption it can name a retired object. |
| `clipPreparationTiming` and `clipPreparationPreviewWindow(input)` | The window is an input field; media and manifest validation read `input.window`. |
| Failed and stale-completed rows as restore candidates | Ended rows never block, so restoring them only hides usable rows of the same key (§6.3). |
| DB tests for the null-input row and the detached commit (`clip-preparation.db.test.ts`) | They test deleted paths. They are replaced by the pure tests in §8; DB tests are never run. |
| ADR 0027 bullets 41–42 (stored-input wording), ADR 0019 ¶68 ("immutable source/editor/engine binding"), GLOSSARY "Clip Preparation" (editor revision binding) | These statements become false; amend them in place (§7). |

No dual path remains: v1 inputs, rows without a window and the old binding have no reader.

---

## 5. Window changes (Q4)

### 5.1 The rule

Let P be prepared for `W = [Ws, We]` ms, and let `N(D) = [Ns, Ne]` ms be the edited document's effective window, rounded to ms.

> **A group with document D reuses P iff `Ws ≤ Ns` and `We ≥ Ne`**, plus the live-key, colour and §3.2 conditions. Otherwise it prepares `W(D) = pad(N(D), 4 s)`, clamped to the source.

- A shrinking trim always qualifies.
- An extension qualifies while it stays inside P's padded window. The comparison is against P's window, not against the old clip.
- A trim that leaves `N` unchanged (sentence expansion snaps to the same boundaries) is the same case.
- Even 1 ms past an edge prepares a new window.
- Evidence keeps its own looser rule. A reused P's evidence is chosen by `chooseRenderLayoutEvidence` (50 ms "full"), with ticket 26's wider-evidence tie rule, exactly as stored clip evidence is today.

### 5.2 Part B: retention atomic with the commit (P2 fix)

Today every window change retires the proxy (`clip-editor-document-persistence.ts:637–654`). The commit guards only `editorRevision` (`:1251`), and a preparation can replace the proxy without bumping that revision (`clip-preparation.ts:611`).

Design: the retain-or-retire decision stays in the pure planner, and the tuple it was decided on becomes part of the optimistic guard.
- **State.** `ClipEditorDocumentStoredState` gains `llmModel` and `sourceAudioOnly` (the committed source probe's `video === null`, from the source binding the store already selects for `sourceStorageKey`). `state.preview` already carries `{ storageKey, startSec, durationSec }`.
- **Planner.** One pure function, `previewEffect(state, next)`, serves both editor commit paths:
  ```
  colourChanged = state.sourceAudioOnly && state.document.captionPreset.highlightColor !== next.captionPreset.highlightColor
  affected      = windowChanged || colourChanged
  retire        = state.preview.storageKey !== null && (colourChanged ||
                  (windowChanged && !preparationContains(storedProxyWindow(state.preview), preparationNeed(next, state.llmModel))))
  ```
  - The proxy bakes the audio-only colour (`clip-preview.ts:363`), so a colour change on an audio-only clip always retires it, including when the same save also trims.
  - A caption-colour edit on a video clip never affects the proxy.
  - Cleanup intents name `state.preview.storageKey` only when it is retired.
  - `retirePreview` is `retire`. When there is no proxy, nothing is retired, which matches today's effect of setting null over null.
- **Guard.** Whenever `affected`, the commit input gains `expectedPreview: state.preview`.
  - The store's guarded `updateMany` adds `previewStorageKey`, `previewStartSec` and `previewDurationSec` equality to its `where`. Prisma `null` means `IS NULL`. The `editorRevision` guard is kept.
  - `commitProjectSelection` (project-wide caption preset and patches, `clip-editor-document-persistence.ts:789`, store `:1315`) does the same per clip. Each entry carries `retirePreview` and `expectedPreview` from `previewEffect`. The locked `SELECT … FOR UPDATE` also reads the three preview columns, and a mismatch throws the existing `ProjectSelectionRevisionChanged`, which its `fieldRetryLimit` loop already retries.
  - Commits that leave `affected` false add no proxy guard, so ordinary caption edits never contend with preparation publication.
- **Retry budget (all intents).** `mutateDocument` uses `fieldRetryLimit` attempts for every intent, including `replace` and `reset`, where today it uses 1 (`:507`).
  - **Order inside every iteration** (today's order at `:616` then `:622`, kept):
    1. read the state;
    2. plan `next`;
    3. **no-op acknowledgement first**: if `next` equals the stored document, return `noop: true` without a commit, even when an explicit `baseRevision` is stale (the lost-response case);
    4. **then the explicit base check**: for `replace` and `reset`, if `state.revision !== baseRevision`, throw `ClipEditorRevisionConflictError`;
    5. only then plan `previewEffect` and commit the changed document.

    A real document change therefore conflicts on the first iteration that sees it. A repeated successful `replace` is still acknowledged. No check is hoisted to the top of the loop.
  - On `null` from `commit`, the planner re-reads. If the revision is unchanged (only the proxy tuple moved), it `continue`s and re-plans against the new tuple. Otherwise the next iteration applies steps 3–4: no-op if its document already landed, conflict for explicit-base intents, re-plan for field intents.
  - When the attempts run out, it ends in `retryable_contention`.

The decision, the retained tuple and the cleanup obligations are then one atomic fact. Preparation publication updates the same Clip row under its own `FOR UPDATE` lock, so the guarded write serializes against it. Publication also checks colour against the live document (§2.2), so a proxy of the old colour can never publish after the colour commit. In Sol's sequence (a late 16..34 proxy publishes between the editor's read and its commit) the guard fails, the planner re-reads 16..34, finds that 10..40 is not contained, and retires it.

Studio: it drops its local proxy on a window-fingerprint change, and `pollProxy` re-acquires whatever proxy the server still holds. For window changes, that proxy contains the new window by construction. Studio's retained proxy is keyed by window only (`studio-editing-session.ts:637`). After an audio-only colour edit, it keeps showing the old-colour waveform until it reloads, which is today's behaviour. The server now retires that proxy, so a reload no longer re-acquires it. Folding the audio-only colour into Studio's proxy fingerprint is a one-line client follow-up, kept out of this server design (§9.2).

---

## 6. Migration and deploy (Q5)

### 6.1 Steps (cutover fence per `docs/runbooks/serverless-cutover.md` steps 3–5 and 9)

1. Verify that the old migration was never applied: `SELECT migration_name FROM _prisma_migrations WHERE migration_name LIKE '20261204150000%'` on the shared Neon branch must return nothing.
   - If it does, delete `packages/db/prisma/migrations/20261204150000_clip_preparation_input/` and its manifest line.
   - If it returns a row, keep that migration in history and add the drops below as a forward migration instead.
2. Add `20261205xxxxxx_clip_preparation_window_binding` (§6.2), and update `schema.prisma` and `apps/api/src/generated/database-migrations.json`. Ticket 24 already moved `CLIP_PREPARATION_POLICY.version` to 9 (`source-frame-grid-v1`), so this change advances it to 10.
3. **Close admission (runbook step 3).**
   - Close render, export and generation intake.
   - Stop or fence every producer that can create render groups: API mutations, autopilot and RSS rules, the follow-up render runs.
   - Drain or cancel active runs.
   - Observe both counts at zero and record them as the stop/drain proof (runbook step 4):
     ```sql
     SELECT count(*) FROM "ClipPreparation" WHERE status IN ('queued','running');
     SELECT count(*) FROM "RenderGroup"     WHERE status IN ('queued','running');
     ```
4. **Maintain quiescence through steps 5–7** (runbook steps 4–5). Review both migration URLs and the deployed Hyperdrive target.
5. Apply the migration. From this point the old Worker fails every `ClipPreparation` read and write that names `editorRevision`, including Prisma reads that select all columns, not only the create. That is acceptable only because admission is closed.
6. Rebuild the Modal image, and update `MEDIA_*_TOOLCHAIN_FINGERPRINT`.
7. `wrangler deploy` the Worker. Confirm that the Worker's toolchain fingerprint and the image agree.
8. **Reopen admission once (runbook step 9).** Smoke-test: one export, one caption edit and re-export (no preparation call), one inner trim and re-export (no preparation call, proxy kept), one outer trim and re-export (one preparation).

Fix forward. Do not roll the Worker back across the migration: a rollback restores old secrets, and the old code cannot read the table anyway.

**If the fence was broken anyway.** Pre-cutover rows carry the old engine hash, so live-key recomputation supersedes queued and running ones. Linked groups settle `clip_preparation_failed` or `clip_preparation_stale`. v1 inputs fail schema parse, and old capsules fail `edit` validation. Everything fails closed, but this is not a substitute for the fence.

**Data.** No reset is needed. Existing proxies stay valid, because they never depended on the document. Each clip prepares once at its first export after the deploy, because old completed rows are dead by engine hash and ineligible in (a).

### 6.2 Migration SQL

The migration runs in one explicit transaction, with the order: add columns, replace the function, drop columns.

There are two variants, chosen by the §6.1 step 1 check:
- **Unapplied history** (expected): the old migration directory is deleted and never ran, so there is no `input` column. Use the SQL below as written.
- **Forward variant** (the old migration is in `_prisma_migrations`): the same SQL plus `ALTER TABLE "ClipPreparation" DROP COLUMN "input";` directly after the `DROP COLUMN "editorRevision"` line. It comes after the function replacement, so the dropped column is no longer named by the trigger.

Neither variant updates or deletes `ClipPreparation` rows.

```sql
BEGIN;
-- A preparation is bound to source, padded window and engine, not to an editor revision.
ALTER TABLE "ClipPreparation"
  ADD COLUMN "windowStartMs" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "windowEndMs"   INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "audiogramColor" VARCHAR(7);
ALTER TABLE "ClipPreparation" ALTER COLUMN "windowStartMs" DROP DEFAULT, ALTER COLUMN "windowEndMs" DROP DEFAULT;
-- Pre-cutover rows keep [0,0]: dead by engine hash and binding, never read as reusable.
ALTER TABLE "ClipPreparation" ADD CONSTRAINT "ClipPreparation_window" CHECK (
  "windowStartMs" >= 0 AND "windowEndMs" >= "windowStartMs"
  AND ("audiogramColor" IS NULL OR "audiogramColor" ~ '^#[0-9A-Fa-f]{6}$'));

CREATE OR REPLACE FUNCTION protect_clip_preparation_input() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW."projectId",NEW."clipId",NEW."sourceRevision",NEW."windowStartMs",NEW."windowEndMs",NEW."audiogramColor",
         NEW."bindingHash",NEW."engineHash",NEW."inputHash",NEW."inputStorageKey",NEW."inputEtag",NEW."inputByteLength",
         NEW."inputChecksumSha256",NEW."deploymentEpoch",NEW."operationDeadlineAt",NEW."createdAt") IS DISTINCT FROM
     ROW(OLD."projectId",OLD."clipId",OLD."sourceRevision",OLD."windowStartMs",OLD."windowEndMs",OLD."audiogramColor",
         OLD."bindingHash",OLD."engineHash",OLD."inputHash",OLD."inputStorageKey",OLD."inputEtag",OLD."inputByteLength",
         OLD."inputChecksumSha256",OLD."deploymentEpoch",OLD."operationDeadlineAt",OLD."createdAt")
  THEN RAISE EXCEPTION 'ClipPreparation input is immutable'; END IF;
  -- every remaining IF block copied verbatim from 20261031020000_clip_preparation
  ...
END $$;

ALTER TABLE "ClipPreparation" DROP CONSTRAINT "ClipPreparation_positive";
ALTER TABLE "ClipPreparation" ADD CONSTRAINT "ClipPreparation_positive"
  CHECK ("sourceRevision">0 AND "generation">0 AND "deploymentEpoch">0 AND "chargedAttempts" BETWEEN 0 AND 3);
ALTER TABLE "ClipPreparation" DROP COLUMN "editorRevision";

ALTER TABLE "ClipPreparation" DROP CONSTRAINT "ClipPreparation_clipId_bindingHash_deploymentEpoch_key";
CREATE UNIQUE INDEX "ClipPreparation_in_flight_key" ON "ClipPreparation"("clipId","bindingHash","deploymentEpoch")
  WHERE status IN ('queued','running');
CREATE INDEX "ClipPreparation_adoption_idx" ON "ClipPreparation"("clipId","deploymentEpoch","status","windowStartMs");
COMMIT;
```

Notes:
- `ADD COLUMN … DEFAULT <constant>` is metadata-only and fires no row trigger, so terminal rows are untouched.
- The INSERT-only lineage trigger (`20261101040000`) and the `RenderGroup.preparationId` FK (`ON DELETE CASCADE`) are untouched. **Never delete old rows: the cascade would delete historical render groups.**
- Prisma cannot express the partial unique index. `schema.prisma` drops `@@unique` and gains `@@index([clipId, deploymentEpoch, status, windowStartMs])`, with a comment naming the SQL-only partial index.
- Query (a) filters on JSON paths of a single clip's rows, which `ClipPreparation_adoption_idx` already narrows. No expression index is needed.

### 6.3 Restore (minor fix)

- **Candidates are usable rows only.** The candidate SQL (`execution-preparation-restore.ts:20–25`) joins `Clip c ON c.id = job."clipId" AND c."projectId" = job."projectId"` and admits:
  - `job.status IN ('queued','running')`, or
  - `job.status = 'completed' AND job."readyObjects" #>> '{preview,storageKey}' = c."previewStorageKey" AND (job."result" #>> '{layout,reason}') IS DISTINCT FROM 'analysis_unavailable'`.

  `'failed'` leaves the status list.
- **Usable representative first.** An in-flight candidate is skipped when a usable completed row of the same `clipId`, `bindingHash` and `deploymentEpoch` exists:
  ```sql
  AND NOT (job.status IN ('queued','running') AND EXISTS (SELECT 1 FROM "ClipPreparation" better
        WHERE better."clipId"=job."clipId" AND better."bindingHash"=job."bindingHash" AND better."deploymentEpoch"=job."deploymentEpoch"
          AND better.status='completed' AND better."readyObjects" #>> '{preview,storageKey}' = c."previewStorageKey"
          AND (better."result" #>> '{layout,reason}') IS DISTINCT FROM 'analysis_unavailable'))
  ```
  At most one completed row is usable per clip (the current proxy), and at most one row is in flight per key. The existing same-key `NOT EXISTS … current."deploymentEpoch" = newEpoch` suppression therefore only ever suppresses a duplicate of a row already chosen as the best. Paging stays `(createdAt, id)`.
- **Other filters.** Add `job."engineHash" = ${service.engineHash}`. This also fixes a pre-existing hang where, after any policy bump, `desired.bindingHash !== job.bindingHash` throws on every restore page. Drop both `exportIdentity->>2 = editorRevision` terms.
- **Still wanted.** The first queued group (by id) on the clip in the new epoch must be served by the job (§3.1). Otherwise `desired = null`: an in-flight old job is superseded and nothing is created. That is safe, and the group re-admits after resume.
- **Input identity (Sol check).** Rebuild the restored input from the **old row's** window and colour plus live facts, and change only `preparationId` to the restore id. Never derive a smaller window from the selected group. The existing sealed-input equivalence proof (`:80–81`) keeps proving exactly that transformation, and the result and object verification stays.
- **Link restore** (`createPreparationLinkRestore`) runs §3.2 (a)/(b1)/(b2) in the new epoch under the same recovery locks. It never inserts; an unlinked group follows normal first admission after resume.

---

## 7. File-by-file changes

**validators**
- `clip-preparation.ts`: input schema v2 (`version: 2`, `window: { startMs, endMs }` int with `endMs > startMs`, `audiogramColor: hexColor | null` plus the refine). Drop `editorRevision`, `document`, `wholeSource` and `llmModel`. The result schema is unchanged.
- `render-execution.ts`: add `edit: { editorRevision, wholeSource, llmModel, document: editorDocumentSchema }` and drop `prepared.preview`.

**services**
- `clip-preparation-window.ts` (new, pure): `preparationNeed`, `preparationWindow`, `preparationContains`, `storedProxyWindow`, `preparationAudiogramColor(document, probe)`.
- `clip-preparation-input.ts`: `clipPreparationBinding` over the v2 fields, and the duration check uses `window.endMs`.
- `clip-preparation-authority.ts`:
  - `preparationLiveInput(facts)` replaces `preparationBindingHolds`. It returns the rebuilt input when the live key equals `row.bindingHash` and the fence holds.
  - New: `serves`, `unusable`, `chooseAdoption(a, b1, b2, …)` (the pure ordering and filter half of §3.2) and `linkedAdmission(P, serves) → failed | stale | wait-and-dispatch | admit` (§3.4 steps 2–5).
  - `preparationPublication` uses strict containment and colour for the preview. Evidence is unchanged.
  - Extract `liveSource(...)` from `inputForGroupIdentity:202–208` for both paths.
- `clip-preparation.ts`:
  - `inputForGroupIdentity` returns `{ group state, edit, liveFacts }`; its locks and SQL are unchanged.
  - `admitForGroup` follows §3.2–§3.4. The admission result gains `code`, and step 4 appends the `stale_<hash>` preparation wake into its `dispatchIds`.
  - `currentInput` and `detachedInput` become one `liveInput`.
  - `readReadyForGroup` follows §3.4 and §3.6.
  - `validateClipPreparationManifest` reads `input.window`.
  - `commitArtifactExecution` uses the new publication rule.
  - New: `unusableWithinTransaction(tx, preparationId)` for `failPreparation`.
  - `clipPreparationAdmissionId` and `clipPreparationRestoreId` replace `clipPreparationIdentity`.
- `clip-preparation-policy.ts`: bump the version, and delete `clipPreparationTiming` and `clipPreparationPreviewWindow`.
- `clip-preparation-runs.ts`: text unchanged; the wording changes from "detached" to "fence".
- `render-group-lifecycle.ts`: `failPreparation(reference, preparationId, { code, unusable })`. The status check at `:721` becomes `await unusable(tx)`, which still throws `render_input_unavailable` when false. The settlement code comes from `code`. Nothing else changes.
- `render-group-execution.ts`: pass `code` and the `unusable` callback. `return { kind: "terminal" }` stays after a normally returning `failPreparation`; a throw propagates to the driver's retry. Delete the R2 input read; the snapshot receives `ready.preparation` and `ready.edit`. Extract `capsuleMatchesWork(input, work, configuration)` with the revision read from `edit`.
- `render-input-snapshot.ts`: the document comes from `edit`, the evidence choice gets the `timing` window, `prepared.preview` is dropped, and the dub takes `edit.editorRevision`.
- `execution-preparation-restore.ts`: §6.3. The create writes the window columns, `audiogramColor` and the restore id, and no `editorRevision` or `input`.
- `clip-editor-document-persistence.ts` (Part B), per §5.2:
  - state gains `llmModel` and `sourceAudioOnly`;
  - `previewEffect` is shared by `mutateDocument` and `mutateProjectSelection`;
  - both stores take the `expectedPreview` guard;
  - `fieldRetryLimit` attempts for every intent, with the per-iteration base-revision check kept.

**media**
- `prepare-clip.ts`: the window comes from `input.window`, and the audiogram call passes `highlightColor: input.audiogramColor`.
- `tasks/clip-preview.ts`: `buildAudiogramPreviewArgs` takes `highlightColor?: string | null`. Ticket 24 edits this file too, so coordinate.
- `render-group.ts`: read `doc`, `editorRevision`, `wholeSource` and `llmModel` from `input.edit`; pass `previewStorageKey: null`.

**docs**
- ADR 0027 bullets 41–42, ADR 0019 ¶68 and GLOSSARY "Clip Preparation": the new key, adoption by strict containment, one run-fenced authority, preview validity by containment, and the transcript-writer lock contract (§3.5).

---

## 8. Tests (Q6, pure only) and SQL review

### 8.1 Pure tests

- **Key:**
  - Equal across D1 and D2 when they differ in captions, `studioEdits`, `deletedRanges`, `sceneBlocks`, `editorRevision` or `wholeSource` and share a window (the headline case).
  - Differs for each key component.
  - Stable under nested key reorder.
  - The colour refine holds both ways.
- **Window:**
  - A caption text edit leaves `N` and `W` unchanged; a boundary-moving timing edit changes them.
  - `preparationContains(preparationWindow(n), n)` holds at the 0 and duration clamps, including when `N.end` exceeds the duration by < 0.5 ms.
  - **Containment table:** exact, inside, start 1 ms early, end 1 ms late, and Sol's 5.96..34.04 versus 6..34 (rejected) while `layoutEvidenceCoverage` still says "full" for the same pair.
  - Head and tail cases check the playable proxy interval `[previewStartSec, previewStartSec + previewDurationSec]`.
- **Candidate search (P1).** A fake candidate store implements the three reads and the insert with the real `where` semantics:
  - eight completed rows for key K with stale proxies or `analysis_unavailable`, plus a ninth in-flight exact-K row: the result adopts the in-flight row, and no insert happens;
  - the same eight plus a ninth usable completed row whose proxy is current: the result adopts that row;
  - (b2) misses but no exact-key row is in flight: insert;
  - the same with an exact-key row in flight: never insert;
  - two rows sharing the current proxy key: no match, error logged.
- **Linked rows (P2):**
  - superseded or failed linked row: `failed` before `serves` is evaluated (assert `serves` is not called);
  - in flight with a broken live key: `wait`, never ready.
  - **Dedicated wake (round 3), a non-DB integration test.** It uses a fake dispatch store with the real identity and `dueAt` conflict rule, the real scheduler wake-delivery logic over a fake Workflow binding, and the real `prepareExecution` over a fake preparation store.
    - P is `queued` with no attempt and no watchdog. Its ordinary registration is already acknowledged to a Workflow instance in `errored` state. Hourly recovery is absent.
    - Break P's live key and run the linked group's admission three times. Assert:
      - every call appends the identical ordinary registration and the identical `stale_<hash>` wake, with no conflict and one wake identity;
      - the wake is delivered through the wake path to a newly registered continuation, not to the errored instance;
      - the delivered command runs `liveInput`, supersedes P and returns `wakeGroups` dispatches for the group;
      - the group's next admission returns `failed` before the group's operation deadline.
    - Variant: the key recovers before the wake runs. The wake leaves P queued, and a later distinct breakage appends a new wake identity.
    - The manually invoked retry and commit cases stay as extra coverage of P's own paths.
  - completed with a broken live key: `stale`.
  - Sequence: link P → replace transcript speech in P's window → `liveInput` supersedes P → wake → admission `failed` → `failPreparation` with `unusable` true settles `clip_preparation_failed`.
  - Completed variant: settles `clip_preparation_stale`.
  - **Declined settlement (round 2), a non-DB caller/driver test.** Build `RenderGroupExecution.prepareExecution` with a fake domain and preparation service.
    - Admission returns `failed`, then `unusable` is false inside `failPreparation`. Assert that it throws `render_input_unavailable`, that `prepareExecution` does not return `terminal`, and that the driver's next attempt runs admission again before the deadline.
    - With `unusable` true, assert that it returns `terminal` after the group settles with `clip_preparation_stale`.
- **`serves` and `preparationLiveInput`:**
  - Every supersession cause returns null, and a document edit is not an input.
  - Completed and partial runs keep the preparation wanted (composes with the existing >100-runs SQL-shape test).
  - The rebuilt input's sealed sha equals the original.
- **Publication:**
  - The preview publishes for an inner trim, not for 1 ms past an edge.
  - An audio-only colour mismatch blocks the preview.
  - Every evidence case is unchanged, ticket 26's tie rule included.
- **Part B.** A fake store with a guarded commit honouring `expectedPreview`:
  - `previewEffect` table:
    - no proxy;
    - inner trim;
    - 1 ms outside;
    - no window change;
    - sentence snap;
    - audio-only colour change alone (retire);
    - audio-only combined trim and colour change, with the window contained (retire);
    - video caption-colour change (no effect, no guard).
  - Sol's sequence for a field mutation, an explicit-base `replace` and a `reset`: read a 6..54 proxy, plan a trim to 10..40, a 16..34 proxy publishes, the commit returns null, re-plan. Assert:
    - the second commit succeeds and retires 16..34;
    - the obligation names 16..34's key;
    - no revision conflict is thrown.
  - Explicit-base `replace` where the editor revision changes between read and commit: it conflicts with `ClipEditorRevisionConflictError` and does not retry into success.
  - Explicit-base no-op `replace`: `noop: true` and no commit, unchanged. Keep the existing lost-response test (`clip-editor-document-persistence.test.ts:245`): a `replace` with base revision 3 whose document already landed at revision 4 is acknowledged, not conflicted.
  - Audio-only combined trim and colour change with an intervening publication of a contained blue proxy: the guard fails, the re-plan retires the newly published proxy, and publication of a blue proxy after the red commit is refused by the colour rule.
  - `mutateProjectSelection` sets a new caption preset across an audio-only clip and a video clip. The audio-only clip's proxy is retired under the guard and the video clip's proxy is kept. A publication on the audio-only clip between read and commit makes the batch retry and retire the new proxy.
  - A commit that leaves `affected` false carries no proxy guard.
- **Capsule:**
  - Round trip with `edit` and without `prepared.preview`.
  - `capsuleMatchesWork` revision checks.
  - The snapshot renders `edit.document`.
  - Evidence choice over an expanded effective window, with distinct frozen, live and preparation evidence (A/B/C) where the raw bounds are covered but the effective window is not.
- **Restore selection (minor).** Old failed and stale-proxy completed rows followed by the current completed row of the same key: only the current one is a candidate, and an in-flight same-key row is skipped. Assert that the restored input keeps the old row's window.
- **Media pure:** the audiogram colour arg; the `render-group` handoff reads `edit`.
- **SQL text guards:**
  - Query (a) contains both JSON filters before `LIMIT`.
  - The restore candidate SQL has the `engineHash` filter, no `editorRevision` and no `'failed'`.
  - The migration's function lists exactly the §6.2 columns, and its order is `ADD COLUMN` < `CREATE OR REPLACE FUNCTION` < `DROP COLUMN`, inside `BEGIN…COMMIT`.
  - If the forward variant is used, it also contains `DROP COLUMN "input"` after the function, and neither variant contains `UPDATE` or `DELETE`.

Verification: `bun run lint`, `bun run typecheck`, `bun run test`, `bun run --cwd apps/api test:inventory`, `openapi:check` and `build:worker`. Never run `*.db.test.ts`.

### 8.2 Every SQL statement that changes, and how to review it without Postgres

| # | Statement | Change | Review by reading |
|---|---|---|---|
| 1 | Migration (§6.2) | new | `prisma migrate diff --from-schema-datamodel <old file> --to-schema-datamodel packages/db/prisma/schema.prisma --script` needs no database; its column, index and unique-drop DDL must match. Diff the function against `20261031020000`: only the first `ROW(...)` lists differ. Check the order inside one transaction. The CHECK must accept `[0,0]`. There must be no `UPDATE` or `DELETE` on `ClipPreparation`. |
| 2 | Fence live read (`clip-preparation.ts:401–410`) | adds `p."sourceProbe"` and `source."sourceVideoBinding"` | Still a separate statement after both lock statements; same scope; plain selects. |
| 3 | Fence transcript read | new `tx.transcript.findUnique({ where: { projectId } })` | Same call as `inputForGroupIdentity:229`, placed after `Clip FOR UPDATE`. |
| 4a | Admission query (a) | new raw SQL (§3.2) | Both JSON filters sit before `LIMIT 2`. `#>>` returns text and NULL when the path is missing. `IS DISTINCT FROM` keeps rows whose layout is null or measured. It runs after admission's locks. |
| 4b | Admission (b1) | new Prisma `findFirst` | Includes `bindingHash = K` and in-flight statuses; at most one row by the partial unique index. |
| 4c | Admission (b2) | new Prisma `findMany`, `take: 8` | Efficiency only; nothing concludes absence from it. |
| 5 | `failPreparation` | the status check becomes plain reads (P, Project source tuple and probe, transcript) inside its existing transaction | Placed after `prepareInputWithinTransaction`'s locks; read-only. |
| 4d | Broken-key wake | new `ExecutionDispatch` insert through `appendExecutionDispatch` (`wakeKind = stale_<hash>`, `dueAt = P.createdAt`) | Same helper and table as every wake; identity excludes `dueAt`, and `dueAt` is immutable, so retries are idempotent. Inside admission's transaction. |
| 5b | `failPreparation` caller | unchanged SQL; a declined recheck throws inside the transaction | The transaction rolls back and settles nothing. |
| 6 | Editor commit guard | `updateMany.where` gains three preview columns when `previewEffect.affected` (window change, or audio-only colour change) | Prisma `null` is `IS NULL`; the `editorRevision` guard is kept; one statement, so it is atomic with the row lock. |
| 6b | Project-selection commit (`:1315`) | the locked `SELECT … FOR UPDATE` also reads `previewStorageKey`, `previewStartSec` and `previewDurationSec`; mismatch throws `ProjectSelectionRevisionChanged`; retired clips null the three columns | Same lock statement and order as today; per-clip update stays inside the same transaction. |
| 7 | Restore candidates (`execution-preparation-restore.ts:20–25`) | `Clip` join, usable-row filter, usable-representative `NOT EXISTS`, `engineHash`, no `editorRevision`, no `'failed'` | Paging columns unchanged; the JSON filters are the same as 4a. |
| 8 | Restore group pick (`:29–32`) | drop the `exportIdentity->>2` term | An unserved first group gives `desired = null`, which is safe. |
| 9 | Admission and restore `create` | Prisma data: `+window*`, `+audiogramColor`, `−editorRevision`, `−input`, new ids | Typecheck. |
| 10 | Link restore (`:107–119`) | the per-group `findUnique(desired id)` becomes 4a/4b/4c in the new epoch | Same recovery locks; never inserts. |

Confirm these are unchanged: `eligibleAdmittingRunsSql`, both fence lock statements, the `inputForGroupIdentity` lock CTE and snapshot statement, `admission()`'s `updateMany`, `lockPreparation`, `wakeGroups` and every other `render-group-lifecycle.ts` query.

---

## 9. Risks, and what I would refuse

### 9.1 Risks

- **Pre-existing cancel-and-re-export defect.** Today a cancelled export's preparation becomes `superseded`. Re-exporting the same revision computes the same id and gets `failed`. I read this from code and did not reproduce it. A document-free key would make it far more common, so "ended rows never block" is required.
- **Transcript writers.** Live-key publication relies on every transcript writer taking the exclusive project advisory lock, as the STT executor does today (§3.5). A new writer without it could interleave a speech change between a command's live read and its publication. The ADR records this contract, and a reviewer should check it for any new transcript mutation.
- **Overlapping completions.** Publication order decides which proxy is current, and either proxy is valid when published. Part B's guard makes the editor see the actual tuple, and adoption (a) follows the current proxy.
- **Adopting an in-flight P near its deadline.** The group inherits P's deadline and fails if P fails; the user re-exports and the failed row no longer blocks. A deadline-margin filter on (b1)/(b2) is cheap if this shows up. It is not added now.
- **Hashing cost.** The live key hashes `speech` per candidate and per command. That is a few MB at worst for whole-source clips, within the 16 MiB input cap, and candidates number at most 1 + 1 + 8. Measure on a whole-source clip before optimizing.
- **Part B contention.** A window edit, or an audio-only colour edit, that races a publication now retries instead of committing. The retry is bounded by `fieldRetryLimit` for every intent.
- **Broken-key wake reach.** The `stale_<hash>` wake covers every in-flight P, including one whose first driver errored. It misses only a byte-identical broken key recurring after its own wake ran; hourly recovery covers that.
- **Studio audio-only colour.** Studio shows the old-colour waveform after an audio-only colour edit until reload, as it does today. The fix is a one-line client fingerprint follow-up (§5.2).
- **Restore efficiency.** Restore checks one group per job, so some restorable work is recomputed. That is acceptable for disaster recovery.
- **The migration drops `editorRevision` and cannot be reversed.** That is fine pre-production; fix forward under the fence.
- **Ticket 24 overlap.** Both changes touch `clip-preparation-policy.ts` and `tasks/clip-preview.ts`. Share one deploy and one policy bump, or serialize them.
- **No automated DB gate.** Statements 2–10 have reading review and pure tests only; statement 1 also has the schema-to-schema diff.

### 9.2 What I would refuse

- **A compatibility layer of any kind:** a v1 input reader, null-window handling, keeping `input` "just in case", or a dual binding.
- **Sharing preparations across clips.** Publication, FK lineage, cleanup and evidence identity are all per clip. YAGNI.
- **Keying on raw document fields.** Only the derived window enters the key.
- **Proxy publication at adoption.** Admission never writes the Clip's preview.
- **The 50 ms layout tolerance for proxies.** It proves evidence classification, not media coverage.
- **Weakening the fence.** It stays existential over linked runs with the bounded re-search, and is never replaced by group status.
- **Proving absence from a bounded prefix.** Only the exact-key read can authorize an insert.
- **Silently unlinking a group or returning stale readiness** when its linked row's key breaks.
- **Client Studio changes in this design**, and running or recreating DB suites.

---

## 10. Changes after Sol review

| Sol finding | Fix | Where |
|---|---|---|
| **P1:** `take: 8` before rejecting completed rows hides the in-flight row and blocks admission | The candidate search is split into (a) the usable completed row (current-proxy and transient-failure filters before the limit, at most one row by the unique proxy key), (b1) the exact-key in-flight row, read without a limit and unique by the partial index, and (b2) other covering in-flight rows, efficiency only. The insert happens only when (b1) is absent. A fake-store test covers eight rejected rows plus a ninth in-flight row and plus a ninth usable row. | §1.3, §3.2, §8.1, §8.2 #4a–c |
| **P2:** Part B retains a proxy from an unguarded read | The observed preview tuple is added to the commit's optimistic guard whenever the window changes, and the `editorRevision` guard is kept. On a guard miss with an unchanged revision, the planner re-reads and re-plans instead of reporting a conflict. Cleanup intents name only the guarded tuple. The intervening-publication sequence is tested through a fake store. | §5.2, §8.1, §8.2 #6 |
| **P2:** 50 ms tolerance does not prove proxy coverage | `preparationContains` is strict ms-interval containment with only ≤ 0.5 ms rounding, and it is used for adoption, publication and retention. The 50 ms ε stays for `layoutEvidenceCoverage` and the evidence choice only. Head and tail tests use the playable proxy interval. | §1.6, §2.1, §2.2, §5.1, §8.1 |
| **P2:** linked superseded rows fail `serves` before the failed admission | Linked-row order: lineage, then ended → `failed`, then `serves` → admit, then in flight with a broken key → `wait` plus a driver dispatch (P supersedes itself and wakes the group), then completed with a broken key → `stale`. `failPreparation` re-checks `unusable` in its own transaction and settles `clip_preparation_failed` or `clip_preparation_stale`. There is no stale readiness and no silent unlink. The speech-replacement sequence is tested. | §3.1, §3.4, §3.7, §8.1, §8.2 #5 |
| **Minor:** cutover quiescence fence not explicit | Steps cite runbook steps 3–5 and 9: close admission, stop producers, drain, record both zero counts, keep quiescence through the migration, Modal and Worker deploys, and reopen after the fingerprint matches. Old-Worker reads also fail, not just the create. | §6.1 |
| **Minor:** restore suppresses all same-key history after copying one unusable row | Restore candidates are usable rows only. An in-flight row yields to a usable completed row of the same key. Failed rows are no longer restored, and the restored input keeps the old row's window. Selection is tested. | §6.3, §8.1, §8.2 #7 |
| Sol check: transcript serialization claim too broad | Replaced by the actual writer contract (STT takes the exclusive project advisory lock), made a requirement and recorded in the ADR. | §3.5, §9.1 |
| Sol check: migration order | Add columns, replace function, drop `editorRevision`, all in one `BEGIN…COMMIT`. | §6.2 |
| Sol check: unapplied-migration assumption | Delete only after the live `_prisma_migrations` check returns nothing; otherwise use a forward migration. | §6.1 step 1 |
| Owner decisions | Part B ships with Part A; `analysis_unavailable` is retried and `detection_unavailable` reused; the effective-window evidence fix is bundled; ticket 26's tie rule is unchanged. | header, §3.2, §3.6, §5.1 |

### Round 2 (`review-sol-design-binding-2.md`)

| Sol finding | Fix | Where |
|---|---|---|
| **P2:** the broken-key wake reuses the registration identity with a new due time, so it raises `dispatch_conflict` | **Simpler alternative, taken instead of a dedicated wake.** Step 4 calls `admission(P)` unchanged and writes no extra dispatch. P's own next command (its retry registration, the attempt's commit or failure, or its lease or deadline watchdog) runs `liveInput`, supersedes P and wakes the group, which then fails at step 2. **Why:** the wake only shortened latency in a rare race (source, engine or transcript changed while an export waits), and the wait is bounded by P's lease and deadline and by the group's deadline dispatch. Other supersession causes already work this way. With no new dispatch there is no new identity to keep stable, and no new wake kind. A dedicated wake stays a recorded option (§9.1). Tested against an enforcing fake dispatch store with an acknowledged registration. | §3.4 step 4, §8.1, §9.1 |
| **P2:** `replace` and `reset` have one attempt, so the proxy-only retry never runs | `fieldRetryLimit` attempts for every intent. The explicit base-revision check runs on every iteration, so real revision changes still conflict, and no-op acknowledgement is unchanged. Race tests cover field, `replace` and `reset`, plus a real-conflict case. | §5.2, §7, §8.1 |
| **P2:** a declined stale settlement still makes the caller return terminal | When the recheck is false, `failPreparation` throws the existing retryable `render_input_unavailable`. Today's status check already does that, so no new result type is needed. Terminal is returned only after a real settlement. A caller/driver test covers both branches. | §3.4, §7, §8.1, §8.2 #5b |
| **P2:** Part B retention ignores the baked audiogram colour | A shared `previewEffect` retires an audio-only proxy on any highlight-colour change, including combined trim and colour saves, under the same `expectedPreview` guard. It applies to `mutateDocument` and to `mutateProjectSelection` (per-clip guard in its locked select). The planner state gains `sourceAudioOnly`. Video caption-colour edits still keep their proxy. Publication's colour rule refuses a late old-colour proxy. The Studio fingerprint is a recorded one-line client follow-up. | §5.2, §7, §8.1, §8.2 #6/#6b, §9.1 |
| **Minor:** the forward migration never drops `input` | The forward variant adds `DROP COLUMN "input"` after the function replacement. The unapplied variant omits it. Neither updates or deletes rows. A SQL text guard is added. | §6.2, §8.1 |
| Sol note: policy version | Ticket 24 is already at version 9, so this change advances it to 10. | §6.1 step 2 |

### Round 3 (`review-sol-design-binding-3.md`)

| Sol finding | Fix | Where |
|---|---|---|
| **P2:** a queued P whose first driver exhausted its retries before any attempt or watchdog existed has no next command, so the round-2 "no extra dispatch" route fails | Adopted Sol's dedicated wake and withdrew the round-2 alternative. Step 4 keeps `admission(P)`'s ordinary registration unchanged and also appends an idempotent preparation wake: `operation_driver`, `wakeKind = stale_<first 32 hex of the observed live hash>` (non-null), `dueAt = P.createdAt` (immutable, so retry-stable). It is delivered through the scheduler wake path's independent continuation, so it re-enters `liveInput` even after the original driver errored, then supersedes P and wakes the group. Repeated admissions append the same row. A non-DB test covers P queued with no attempt or watchdog, its registration acknowledged to an errored driver, and hourly recovery absent. | §3.4 step 4, §7, §8.1, §8.2 #4d, §9.1 |
| **Minor:** retry-loop order between no-op acknowledgement and the explicit base check | Every iteration: read, plan, no-op acknowledgement first (a stale-base repeat still returns `noop: true`), then the explicit base check before any changed-document commit, then `previewEffect` and commit. Nothing is hoisted to the loop top. The existing lost-response test (`clip-editor-document-persistence.test.ts:245`) is kept beside the new proxy-contention tests. | §5.2, §8.1 |
| Sol note: settlement wording | "Returns normally" now means settled by this call, or already terminal through the existing early return. | §3.4 |
