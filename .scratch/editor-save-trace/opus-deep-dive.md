# OpusClip editor persistence, second pass

Observed in the owner's signed-in Chrome on 2026-12-05, approximately 12:45–12:57 UTC. Scope: the supplied clip, the current Starter account, and the loaded editor build. This pass used two research windows in the same profile and one isolated browser context. It did not change Narriflow application code. Exactly two Save clicks were used, including restoration. Export, Download and Publish were never clicked.

This extends [the first report](report.md). Its payload and initial-load findings are not repeated here. The main new findings are the immediate snapshot-driven local draft, an explicit restore prompt on re-entry, no persistence traffic during a five-minute idle, and acceptance of a stale window's later Save.

## How OpusClip's editor works

1. Opening the clip fetches the server's editing script and render preferences. The first pass identified those initial requests; this pass confirmed the saved first word was `I've`.
2. The loaded implementation holds editable tracks and preferences in Jotai atoms. Its `takeSnapshot` callback collects their current values into an in-memory snapshot list. The code caps this list at 30 entries.
3. The caption editing popover holds raw input before Apply. In this pass, 13 input events followed by 1.2 seconds of idle produced no write to the clip's draft key.
4. Apply commits the edit and takes a snapshot. The snapshot callback calls `storeDraft` directly unless `disableStore` is set. There is no debounce or interval in that call path.
5. `storeDraft` serializes the current editing script and preferences and writes `{editingScript, preference}` to `localforage` IndexedDB, store `keyvaluepairs`, key `editor-draft-P3112915CaAh.xFjiG4kSYU`. Two measured Apply actions reached `put` 77 ms and 120 ms after their pre-click markers. These are action-to-write bounds, not exact React commit latencies.
6. The edited preview and transcript update, Undo becomes available, and Save changes becomes enabled. The observed header kept the same button label. It showed no separate unsaved dot, badge or saved-on-device label.
7. Leaving the original window idle for 307.7 seconds sent no clip-save, history-checkpoint or draft-sync request. This included blur at about 50.9 seconds and visibility changing to hidden at about 52.0 seconds. Analytics traffic continued. No further original-window draft write appeared during that interval.
8. Undo restores an earlier snapshot. The source writes another draft when the restored state is still unsaved, or removes the draft when it is clean. A measured Undo to the baseline deleted the key 88 ms after its pre-click marker, completing 25 ms later.
9. Clicking the editor's own Back/title control returned to the clip list without a save/discard/keep prompt. That navigation did not submit the edited clip. The draft remained available for reopening.
10. Reopening with the clip list's Edit clip control displayed the saved version behind a modal: “You have an unsaved draft” and “Would you like to proceed with editing the draft?” Choices were Discard changes and Continue editing. Continue editing restored `DeepDraft123`; it was not silently restored during this re-entry test.
11. A second window in the same profile also found that shared local draft and showed the same prompt. After Continue editing, both windows could edit. Undoing the second window to the saved baseline did not update the first window's in-memory `DeepDraft123`. No editing lock or conflict warning appeared in these tests.
12. Save changes showed a spinner, disabled the button, posted a history record, and posted the complete clip to `save-and-render` with `VIDEO_PREVIEW` and `VIDEO_FILE` targets. Both tested Saves returned to the clip list. After the first Save, the shared local draft key was absent even though the second window still held its own unsaved in-memory state.
13. The second window had loaded before the first Save. Its later, already-prepared restoration Save was accepted with HTTP 200, without a conflict dialog. A subsequent fresh editor load showed `I've`, disabled Save and Undo, and no recovery draft. In this tested sequence, the later stale submission replaced the first saved test edit.
14. Recovery on a different signed-in device remains unverified. An isolated browser context was signed out and redirected to Google sign-in. The demonstrated recovery path uses the current Chrome profile's IndexedDB.

Steps 2, 4 and the conditional behavior in step 8 are bundle-code findings. The other steps describe browser observations, with the qualifications stated above. They are not claims about every account, feature flag, or OpusClip editor variant.

## Gap-by-gap evidence

| Gap | What I did | Observed result | Evidence |
| --- | --- | --- | --- |
| 1. Longer idle and backgrounding | Applied `DeepDraft123`; captured the original window for 307.7 seconds. Opened another research window, causing real blur and hidden visibility events. | 15 request events total in the original window, all analytics or their preflights. Three POSTs to `dog-events`; no edit persistence endpoint, WebSocket edit channel or draft-sync heartbeat. One initial draft write, no periodic original-window rewrite. About 255.7 seconds of the capture was hidden. | [Idle summary](deep-idle-summary.json), [UI/IDB event log](deep-idle-ui.json), [full multi-window capture](deep-idle-network.json). Filter that full capture by `originalEditorSession` from the summary. |
| 2. Local draft timing | Patched only the research page's `IDBObjectStore.put/delete` to record call/success times. Tested Apply twice; separately typed 13 characters and waited before Apply, then undid. Read the writer bundle and callback wrapper. | No target-key write during raw popover input. Apply reached `put` at +77/+120 ms; success at +83/+128 ms. Snapshot callback directly invokes the draft writer, without a debounce. Undo to clean removed the key. Save also left it absent. | [Timing run](deep-draft-timing.json), [first timing log](deep-idle-ui.json), [source excerpts](deep-selected-source.json), [after-first-Save draft check](deep-after-first-save-local-draft.json). |
| 3. In-app leave and return | Used Back/title, then the target card's Edit clip button. | Back navigated to `/clip/P3112915CaAh` without a prompt or save. Re-entry showed the restore modal, initially with saved `I've` behind it. Continue editing restored the marker. | [Back result](deep-back-result.json), [Back traffic](deep-back-network.json), [re-entry result](deep-reopen-result.json), [re-entry traffic](deep-reopen-network.json), [restore screenshot](deep-14-reopen-restore-prompt.png). |
| 4. Second tab/profile | Opened the same clip in a second same-profile window. Continued its draft, edited there, then undid it to the baseline while inspecting the first window. Also tried an isolated browser context. | Shared-profile draft prompted for recovery; neither window had a lease warning. Second-window Undo did not alter first-window memory. Isolated context was signed out. No editor-specific BroadcastChannel implementation was found in the loaded-script search; the matches concerned OAuth or framework names. That search does not prove no synchronization code exists elsewhere. | [Second-window prompt](deep-second-tab-prompt.json), [prompt screenshot](deep-04-second-tab-restore-prompt.png), [Undo/baseline results](deep-second-baseline-undo.json), [source search](deep-all-source-snippets.json), [isolated context result](deep-isolated-context.json), [sign-in screenshot](deep-03-isolated-context.png). |
| 5. Save, dirty state, shortcuts and history | Compared clean/dirty header; opened keyboard help; inspected Save implementation and history APIs; used Save twice and inspected storage afterward. | Header Save was disabled when clean and enabled after Apply. Saving showed a spinner. Both operations recorded history, requested rendering, deleted the local draft and navigated away. No separate dirty badge was visible. Keyboard help listed no Save shortcut; no exact `mod+s`, `ctrl+s` or `meta+s` binding was found in loaded sources. Actual OS-level Cmd/Ctrl-S behavior was not tested. No version-history/restore UI was found in the inspected editor. Source includes feature-gated history checkpoints, so absence here is not product-wide evidence. | [Clean header](deep-01-initial.png), [dirty header](deep-02-unsaved.png), [spinner](deep-15-saving-main.png), [keyboard help](deep-keyboard-guidance.json), [keyboard screenshot](deep-05-keyboard-guidance.png), [Save 1](deep-save-main-network.json), [Save 2](deep-save-second-network.json), [selected source](deep-selected-source.json). |
| 6a. Timeline trim | Selected the first video section and dragged its left trim handle right by 35 CSS px; inspected the persisted draft before/after; undid. A prior 12 px attempt made no change and is excluded from the successful result. | Source start adjustment became 11,483 ms from an original start of 9,425 ms. First-section timeline duration changed from 4,495 to 2,437 ms; the next section shifted accordingly. Only `dog-events` calls reached the first-party API in the 8.3-second window. No transcript re-cut or persistence request appeared. Undo restored the timing object. | [Before/after timing](deep-trim-result.json), [restored timing](deep-trim-restored.json), [trim traffic](deep-trim-network.json), [trim screenshot](deep-12-trim-result.png). |
| 6b. Layout/reframe | Changed the current section from Fill to Fit; waited 8 seconds; undid. | UI changed to Layout: Fit, then back to Fill. Only analytics calls reached the first-party API in this window. No layout-analysis, edit-save or rendering request appeared. Manual crop/tracking drags were not tested. | [Layout result](deep-layout-result.json), [traffic](deep-layout-network.json), [Fit screenshot](deep-09-layout-result.png). |
| 6c. Text overlay | Opened Text and clicked Add Text; waited 8 seconds; undid. | Added an `Add Headings` overlay and opened its settings locally. API traffic included credit allowances, feedback-popup quota/event calls and analytics. No edit-save, render, asset-generation or AI-analysis call appeared. B-roll insertion was not tested. | [Overlay result](deep-text-result.json), [traffic](deep-text-network.json), [overlay screenshot](deep-10-text-overlay.png). |
| 6d. Aspect ratio | Opened the ratio menu and selected Square 1:1. Closed the resulting upsell. | This account was blocked by a Pro-plan upsell; the ratio stayed 9:16. Opening it made billing-estimate/payment-method-related requests. Proceed was never clicked. This is not evidence that an actual aspect-ratio edit is local or remote. | [Result](deep-ratio-result.json), [traffic](deep-ratio-network.json), [upsell screenshot](deep-07-ratio-result.png). |
| 7. Stale save conflict | Before Save 1, prepared the second window's original caption as an unsaved restoration, without reloading it. Saved marker in window 1; checked window 2 for warnings; saved its original-caption state as Save 2. | Both history POSTs returned 201 and both save-and-render POSTs returned 200. No conflict warning. Second window retained its own state after Save 1. A fresh editor load showed the original caption after Save 2. This demonstrates acceptance of a stale submission for this sequence, not every possible concurrent race. | [Prepared stale state](deep-stale-save-prepared.json), [state after Save 1](deep-after-first-save-local-draft.json), [Save 1 result](deep-save-main-result.json), [Save 2 result](deep-save-second-result.json), [final state](deep-final-state.json), [restoration comparison](deep-restoration-comparison.json). |

The additional edit captures are about eight seconds each. The longer 307.7-second observation applies to the caption edit in the original window. It should not be attributed to every edit category.

## Exact draft trigger and recovery code

The loaded [draft/snapshot chunk](https://clip.opus.pro/_next/static/chunks/2a0xbmt0f8ta6.js), module code around offsets 13,738–15,366, ends `takeSnapshot` with:

```js
t(P.u.editorSnapshots,et),
t(P.u.editorSnapshotIndex,et.length-1),
ee&&t(P.u.savedEditorSnapshot,et[0]),
f||J().catch(()=>void 0)
```

Here `f` is the `disableStore` option, default false, and `J` is returned as `storeDraft`. That callback builds a current editing script and ends with:

```js
await I.default.setItem(M,{editingScript:Y,preference:c})
```

This is an explicit call from a snapshot operation, not a draft writer scheduled by an atom subscription, React effect, interval, or debounce in this implementation. The `_.K` wrapper is defined in [the callback chunk](https://clip.opus.pro/_next/static/chunks/07i8z9zfr_4i-.js), module 257103. It uses React refs/callbacks and a Jotai write atom. No timer is added there. These findings do not establish when every possible tool chooses to take a snapshot.

The same snapshot chunk's restoration callback ends with:

```js
e(P.u.hasUnsavedChanges)?J().catch(()=>void 0):Z()
```

`Z` removes the draft. The key hook also memoizes its initial `getItem` promise in a module-local `Map`; `removeDraftStore` clears that cached promise and removes the IndexedDB item.

The recovery component in [the main editor chunk](https://clip.opus.pro/_next/static/chunks/1pg5u0de8sez6.js) reads the local draft after the initial tracks/preferences finish loading. Its initial-check effect has dependencies `[t,l,n,d,C]`: editing script, initial-data loading step, preference, draft promise, and current-script callback. It compares the draft against current data and opens the prompt when they differ. Continue editing initializes tracks/preferences from the draft and takes a snapshot. The Discard and dismiss handlers call `removeDraftStore`. Discard/dismiss were inspected in code but were not exercised on a differing recovery draft in this pass.

Full excerpts and offsets are in [deep-selected-source.json](deep-selected-source.json). Minified symbols above are quoted as loaded; the explanatory names come from the same module's returned object.

## Save and history qualifications

The visible header Save implementation requests preview/file targets and `backToHome: true`. Its successful shared save helper refreshes the initial data, clears history-collector state, removes the local draft, then navigates when `backToHome` is true. There is also a no-core-change branch that delays 300 ms and navigates without requesting a render. That branch was found in source, not exercised here; the ordinary clean-state Save button was disabled.

Other code uses the shared save-and-render helper with `backToHome: false`, including export-related flows. Those flows were not invoked. Thus the observed header Save leaves the editor, but it would be wrong to claim that every internal save-and-render call must leave it. No save-without-render control was found in the inspected UI.

The history collector builds diff/baseline data and Save sends it to `editor-history-records`. Loaded API wrappers also expose query-file-names, find-by-name and checkpoint endpoints. The editor includes a lazy component behind `editor_history_checkpoints`. These are source facts. They do not establish that this account has a user-facing version-history UI, that checkpoints run for it, or that all history records are user-restorable. No checkpoint request appeared in the five-minute capture.

## Restoration and cleanup

Fill/Fit, the added text overlay and the successful trim were undone. The first saved `DeepDraft123` caption was restored to `I've` with the second window's Save, which doubled as the stale-save test. The later `DeepTiming789` timing-only edit was undone without Save. Final inspection found the original first word, disabled Save and Undo, no test markers, and no draft key. [Final screenshot](deep-17-final-restored.png).

The restoration Save's entire render-preference object exactly equals the initially fetched server object. Its editing script equals that initial script after excluding generated `id` values, chapter/paragraph anchors and `modelVersions`, which the save serializer omitted. All remaining content and timing fields match. This is a semantic restoration check, not a claim of byte-identical server state. Saves also changed history/render metadata. [Comparison and hashes](deep-restoration-comparison.json).

Both research windows were closed and the isolated context disposed. Existing owner tabs were not operated. [Cleanup evidence](deep-window-cleanup.json).

## Still unverified

- Signed-in recovery on another device/profile, browser restart, a browser crash before the IndexedDB transaction finishes, and behavior after clearing browser storage.
- Autosave beyond the measured five-minute interval or under different feature flags/accounts.
- Actual Cmd/Ctrl-S browser/OS behavior. The UI/source search found no editor Save binding, but that is narrower than an executed shortcut test.
- A working aspect-ratio change on a Pro account; manual crop/tracker adjustments; right/end trim; B-roll insertion, stock searches, uploads and AI generation.
- Save failures, render failures, simultaneous overlapping Saves, and whether other stale-save combinations are rejected. Only the described sequential stale-save case was tested.
- The checkpoint feature's configuration, timing, version-history UI and restore behavior when enabled.
- Actual recovery-modal Discard/dismiss behavior. Its deletion handler was read, while clean-state Undo and successful Save deletion were observed.

## Research operation notes

The session reused one Chrome browser WebSocket through a local relay, without a first-connect timeout. Own targets were created with `newWindow: true, background: false`. Network artifacts retain endpoint paths, timing, method/status and body sizes, not cookies, Authorization headers or request bodies. Public-source webhook URLs and analytics event identifiers were redacted.

For repeatable pointer interactions, CDP mouse presses needed `buttons: 1` and releases `buttons: 0`. Omitting them allowed ordinary buttons to work but made the Radix ratio/layout menus unreliable. Failed clicks and the no-change 12 px trim attempt are not counted as successful edits.
