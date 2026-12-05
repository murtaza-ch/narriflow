# Editor save trace

Measured in the owner's signed-in Google Chrome on 2026-12-05, approximately 11:58–12:23 UTC. No application code was changed. Test edits were restored. This report distinguishes browser observations, repository evidence, and inference.

## Findings observed in Chrome

OpusClip kept the tested edits in the browser and wrote a local IndexedDB draft. Caption edits, a caption preset change, a 13-character burst, transcript-word deletion, Undo and Redo sent **zero edit-save HTTP requests during each 15.5-second idle window**. There was still substantial analytics traffic. Clicking **Save changes** sent two state writes, including a roughly 190 KB complete clip document, and returned to the clip list. The save endpoint explicitly requests preview and video rendering.

Narriflow automatically saved committed edits. A caption textarea held changes locally until blur. After blur, a preset change, Undo, or Redo, it generally sent **one full-document PUT after about 1.5 seconds**, not one PUT per keystroke. A rapid 16-character text entry also produced one PUT after blur. A trim drag produced one PUT. Narriflow also stores a local IndexedDB recovery draft.

HTTP requests cannot establish the number of database statements or transactions. No database statement logging was enabled. The claim that Narriflow writes to the database on every raw Studio interaction is not supported by these browser measurements.

## Side-by-side results

Counts below mean **edit-state persistence requests**, excluding analytics, media fetches, authentication, CORS preflights, and progress subscriptions. All requests and their field shapes within each measured window are in [evidence.json](evidence.json). Delays run from completion of the scripted UI action to `Network.requestWillBeSent`. The UI action itself usually took 40–250 ms, so these are not exact timestamps of the React state transition.

| Edit kind | OpusClip observed | Narriflow observed |
| --- | --- | --- |
| Caption text | Apply one changed word: 0 saves in 15.5 s, including after the editing popover closed. | While focused: 0 saves in 15.5 s. Blur: 1 PUT, 1,489 ms after action completion, 14,164 bytes, HTTP 200. |
| Caption preset | Select Simple: 0 saves in 15.5 s. Undo restored preset. | Select Glass: 1 PUT, 1,440 ms, 14,167 bytes, HTTP 200. |
| Rapid text burst | 13 separate `Input.insertText` calls, then Apply: 0 saves in 15.5 s. The applied word survived reload without a save-and-render call. A separate uncommitted textarea burst also sent 0 saves. | 16 separate `Input.insertText` calls: 0 saves while focused. Blur: 1 PUT, 1,488 ms, 14,186 bytes, HTTP 200. |
| Remove/trim | Delete the first transcript word: UI struck it through; 0 saves in 15.5 s. Undo restored it. | Drag end boundary from 90.95 to 90.54 s: 1 PUT, 3,228 ms, 14,074 bytes, HTTP 200. A token refresh request preceded the PUT. Undo restored 90.95 s. |
| Undo | Preset Undo: 0 saves in 15.5 s. Transcript deletion Undo: also 0 saves. | Preset Undo: 1 PUT, 1,427 ms, 14,164 bytes, HTTP 200. Trim Undo: 1 PUT, 1,487 ms, 14,162 bytes, HTTP 200. |
| Redo | Preset Redo: 0 saves in 15.5 s. | Preset Redo: 1 PUT, 1,466 ms, 14,167 bytes, HTTP 200. |
| Explicit Save | 2 state writes after button click: history POST at +891 ms from experiment start, then save-and-render POST at +905 ms. Relative to action completion: +806 and +820 ms. Bodies 31,192 and 189,647 bytes. | No ordinary Save button was present in the observed Studio. Header showed Saved / Saved on this device and editing-lease status. Export was not invoked. |
| Reload with pending edits | Reload raised a beforeunload dialog. The unsaved applied word returned after reload. No save-and-render request occurred during this test. | Reload 300 ms after caption blur raised a beforeunload dialog. After accepting, one PUT occurred before the newly loaded Studio returned the test text. This test therefore does **not** isolate IndexedDB-only recovery. |

The initial attempted Narriflow text edit was read-only because another tab held the editing lease. Those attempts are labeled `narri-word-focused` and `narri-word-blur` in the evidence and are excluded above. `narri-*-writer` measurements followed the explicit Take over action. An unsuccessful keyboard trim attempt left the boundary unchanged and is also excluded; the drag test changed it visibly.

## OpusClip save model

### Observed

1. The editor starts with Save changes disabled. An applied caption edit enables it.
2. Small edits update the preview/transcript and local draft without a clip-save HTTP request during the tested idle periods.
3. IndexedDB database `localforage`, store `keyvaluepairs`, contains `editor-draft-P3112915CaAh.xFjiG4kSYU`. The sampled draft was 189,527 characters when serialized and had `{ editingScript, preference }`.
4. The unsaved test word `TraceWord12345` returned after reload. A beforeunload dialog appeared at +57 ms after starting reload. No clip-save request appeared. This demonstrates local recovery for the tested applied edit after 15 seconds of idle.
5. Save changes sent:
   - `POST https://api.opus.pro/api/editor-history-records`, HTTP 201.
   - `POST https://api.opus.pro/api/engine-clips/<fullClipId>/save-and-render`, HTTP 200.
6. The editor then navigated to `/clip/<projectId>`. Render-progress polling and many dashboard/bootstrap requests followed. The first Save experiment contained 422 HTTP request events across its entire window, including the dashboard navigation. Those are not 422 edit-save calls.

### Payloads

History POST shape:

```text
{
  projectId: string,
  clipId: string,
  contents: {
    version: string,  // observed "v1.1.0"
    baseline: string,
    diffs: string,
    props: string,
    before: string
  }
}
```

The first history body was 31,192 UTF-8 bytes. `diffs` was a 1,776-character string, and `before` was a 29,152-character string. The restoration history body was 30,368 bytes. Thus a diff/history record exists, but the principal save is not a small diff-only update.

Save-and-render POST shape:

```text
{
  targets: ["VIDEO_PREVIEW", "VIDEO_FILE"],
  clipBody: {
    editingScript: {
      tracks: [...],
      chapters: [...],
      captionTrackChapters: { chapters: [...], paragraphs: [...] },
      autoEditResult: { version, tools, runId }
    },
    renderPreferenceOverride: { layout, captions, font, emoji, overlays, ... },
    captionLayer: number
  },
  via: string
}
```

The first body was 189,647 UTF-8 bytes, with four editing tracks, one chapter, and a broad set of render preferences. The restoration body was 189,644 bytes. No `If-Match`, revision, or ETag request header was present on either state-write request. Response weak ETags were present; that alone does not establish optimistic concurrency control. The history version and analysis `autoEditResult.version` are not evidence of a clip revision guard. Details: [opus-save-details.json](opus-save-details.json).

### Inference

For the tested editor and account, the supported model is local editing plus a persistent browser draft, with an explicit Save changes operation that records history and submits the current clip for rendering. Longer autosave intervals, other edit categories, and other product variants remain unverified. Zero saves over 15 seconds is not proof that no automatic save could ever happen.

## Narriflow save model

### Observed

All successful edit saves used:

```text
PUT https://narriflow-api-dev.murtazach275.workers.dev
    /api/projects/<projectId>/clips/<clipId>/editor

{
  baseRevision: number,
  document: {
    version,
    clipStartSec,
    clipEndSec,
    captionPreset,
    transcriptSlice,
    studioEdits,
    brollUrl,
    deletedRanges,
    sceneBlocks,
    censorSegments,
    mediaMotions,
    emphasisWords
  }
}
```

These are complete documents, not field patches or keystroke operations. Response bodies expose `revision`, `document`, `original`, and `layoutEvidence`. The captured write sequence used increasing `baseRevision` values. No conflict was deliberately provoked.

The trim request started 3.23 seconds after the drag action completed. The trace also contains a Clerk token refresh starting around 1.46 seconds after the action. **Inference:** authentication latency likely contributed to the longer request delay. The network trace alone does not prove the complete cause.

A pending-edit reload raised a beforeunload dialog about 604 ms after the experiment began. The dialog was accepted at +37,059 ms. The first subsequent editor PUT started at +39,046 ms with a 14,184-byte body. The new Studio load returned `WrapReloadTrace`. Browser timers were interrupted by the modal dialog, so the 39-second duration must not be described as the normal save debounce. Details: [narriflow-reload.json](narriflow-reload.json).

### Corroborating repository evidence

These are facts about the checked-out source, not independently identified deployed bundle versions:

- [studio-editing-session.ts](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session.ts:1270) schedules cloud autosave using `min(1500, max(0, 5000 - dirtyFor))`. Changes can restart the idle timer; the dirty duration limits postponement to five seconds. A continuous five-second drag was not measured.
- [local-editor-draft.ts](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/local-editor-draft.ts:11) declares a 100 ms local-draft debounce and an 8-second lease with a 2.5-second heartbeat. The exact local write delay was not instrumented in Chrome.
- [studio-cloud-http.ts](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-cloud-http.ts:129) sends `{ baseRevision, document }` with PUT. It also defines a close-time keepalive path, limited to 48 KiB. The reload trace shows a PUT, but does not conclusively identify which code path sent it.
- [studio-editing-session-lifecycle-browser.ts](/Users/murtaza/Documents/dev/narriflow/apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/studio-editing-session-lifecycle-browser.ts:26) registers pagehide/pageshow/beforeunload handling.
- [clip-editor-document-persistence.ts](/Users/murtaza/Documents/dev/narriflow/packages/services/src/clip-editor-document-persistence.ts:1301) uses a Prisma transaction and guards `clip.updateMany` with the expected editor revision. This supports the revision-control interpretation; this investigation did not measure database statement counts.

## Browser storage

Storage inventories contain key names, character counts, and field/type descriptions only. Authentication values, cookies, signed URL queries, and headers were not included in the report artifacts.

| Storage | OpusClip | Narriflow |
| --- | --- | --- |
| localStorage | 29 keys at sampling. Primarily Statsig flag caches, analytics, Intercom, and onboarding preferences. Five Statsig caches were about 0.96–1.01 million characters each. No full clip draft found here. | Workspace hint, UI layout, color mode, analytics/Clerk environment cache, Studio lease/generation/signal keys, plus unrelated publishing drafts already in the owner's profile. No full editor document found here. |
| sessionStorage | 7 keys: Mixpanel/TikTok session metadata, debug flag, speech-cleanup exposure. No full clip draft found. | 5 keys at sampling: PostHog session/window metadata and `narriflow.settings-return`. No full editor document found. |
| IndexedDB | `editor-entry` v2: `entry_session` and blob-support store, sampled empty. `localforage` v3: `keyvaluepairs`, `device_based`, blob-support store. `mixpanelBrowserDb` v1 and `mixpanelFlagsDb` v1, sampled stores empty. | `narriflow-studio` v1, `editor-drafts`, key path `key`, no indexes. |
| Draft object | `keyvaluepairs` contains `editor-draft-<fullClipId>` → `{editingScript, preference}`. Other existing clip drafts were also present. | Target draft had `formatVersion,key,userId,projectId,clipId,baseRevision,baseDocument,document,updatedAt,writerId,ownershipGeneration`; sampled serialized size 28,687 characters. It stores the base and edited documents. |
| Other IndexedDB contents | `device_based` had 131 entries including `atom:editor.*` preferences. `keyvaluepairs` had 167 entries at the deeper scan, including clip drafts, media metadata and cached media parts. | Existing drafts for other clips were present and left untouched. |
| Cache Storage | `av-engine-wasm`. Cache entry URLs/bodies were not inspected. | Empty list. |
| Service workers | A worker registered under `/opusgt/_/service_worker`, script `/opusgt/_/service_worker/6c10/sw.js?path=%2Fopusgt`. Its code was not audited. | No registrations. |

OpusClip inventories: [opus-storage.json](opus-storage.json), [opus-idb-keys.json](opus-idb-keys.json). Narriflow inventory: [narri-storage.json](narri-storage.json). Initial three-entry IndexedDB sampling missed OpusClip's draft; the deeper full-key scan found it. The report uses the deeper result.

## Initial state fetches and channels

Initial request timestamps relative to each tab's first document request, status codes and query-field names are in [initial-loads.json](initial-loads.json).

### OpusClip

All listed state-fetching calls were GETs with no request body and HTTP 200. Query values were excluded from artifacts.

| Endpoint at `https://api.opus.pro/api` | Response shape observed |
| --- | --- |
| `/clip-projects/<projectId>` | Project fields including `sourceInfo`, `renderPref`, `curationPref`, source URI metadata, title, workflow/schema fields, transcript URLs and permissions. |
| `/engine-clips/<fullClipId>` | `{ data: { id, mediaUriMap, projectId, curationId, curation, reLayoutPlans, overlayPlans, renderPref, brolls, editingScript } }`. This is the primary fetched editing state. |
| `/exportable-clips/<fullClipId>` | Clip metadata, preview/export URI fields, `timeRanges`, `renderPref`, `text`, title, score, and timestamps including `engineClipUpdatedAt`. |
| `/source-media-groups?q=…&projectId=…` | `{ data: [...] }`. |
| `/exportable-clips?q=…` | `{ data: [...], total }`. |
| `/brand-kits`, `/brand-templates`, `/fancy-template-presets`, `/word-libraries` | Supporting editor/catalog fetches. |
| `/exportable-clips/<fullClipId>/eye-contact/active` | `{ task }`. |
| `/exportable-clips/<fullClipId>/speech-cleanup-analyses/latest` | `{ status }` in this trace. |

Details: [opus-response-shapes.json](opus-response-shapes.json). Some response-body reads for earlier navigations failed with "No resource with given identifier found"; the listed shapes came from a later successful load of the same clip.

No WebSocket or EventSource edit channel was observed in the OpusClip editor experiments. WebSockets to Intercom appeared after Save navigated to the dashboard. No EventSource message was captured. This is a statement about the captured tabs and intervals, not every OpusClip page.

OpusClip analytics included `/api/dog-events`, Mixpanel `/track/`, TikTok pixel endpoints, Meta/CAPI, and Statsig reporting. For example, the caption Apply window had 14 total HTTP events, the preset window had 10, Undo/Redo each had 9, and transcript deletion had 12. All had zero clip-save requests. Counts include preflights and incidental reporting; they should not be presented as causal API calls required to save an edit.

### Narriflow

Initial load fetched `/api/session/bootstrap`, `/api/billing/state`, and `/api/projects/<projectId>/clips/<clipId>/studio`. The Studio response includes `clipInfo,utterances,quietRanges,editor,source,preview,brandLogo,brandProfileId,brandAudio,visualAssets,sceneFonts,fonts,sceneTemplates,sceneWriteCapabilities,generatedImagesCapability,autoCensorPolicy,plan`. The `editor` contains revision and document state. Preview peaks, layout evidence and audio catalog requests followed.

`POST /api/projects/<projectId>/progress-ticket` had `{}` as its body. A WebSocket connected to `/api/progress/<projectId>` using a query credential, which has been removed from evidence. Captured frames were heartbeat traffic and messages shaped like `{type,projectId,cursor}` or `{type,control}`. The edit saves themselves traveled through PUT, not through these frames. Source identifies this as the progress channel. A frame-by-frame semantic audit was not performed. No EventSource message was captured.

Narriflow analytics went through same-origin `/ingest/i/v0/e/` and flag requests. Example: the committed caption blur window had 2 HTTP requests total, the editor PUT and one analytics POST. The preset window had 14 total, mostly image fetches, plus one editor PUT and analytics. Progress-ticket renewal can add an unrelated API call to an edit's 15-second window. Details: [narri-details.json](narri-details.json), [channels.json](channels.json).

## Loaded JavaScript evidence

OpusClip bundles contain an explicit Jotai **2.20.0** module path. This is stronger evidence than the Redux DevTools globals, which were present on both sites and may come from a browser extension. Jotai use in a bundle does not prove that every part of the application uses it.

Loaded chunk `2a0xbmt0f8ta6.js` constructs `editor-draft-${fullClipId}`, calls localforage `getItem`/`removeItem`, and writes `{editingScript, preference}` with `setItem`. Loaded API chunks contain the save-and-render POST wrapper. Relevant snippets and source URLs are preserved in [opus-draft-source.json](opus-draft-source.json) and [opus-bundles.json](opus-bundles.json). Searching for autosave/autoSave also encountered an HTML-property list, which is not autosave implementation evidence. An exact local-draft debounce interval was not established.

## Restoration and limitations

OpusClip's changed caption was saved once to test Save, then restored through the caption UI and Save. Its preset was restored with Undo. The later unsaved reload test word was replaced with the original `I've`, and transcript deletion was undone. Final DOM inspection showed `I've`, no deletion class, and no test marker. Save changes requested rendering as part of its normal operation; Export/Download/Publish were never clicked. Render outputs/history metadata may have changed even though the tested content was restored.

Narriflow's first load was revision 179. By takeover its head was revision 180 and `studioEdits` differed, so revision 180 is the restoration baseline. The reason for that prior difference was not established. All final document fields hash identically to the takeover baseline. The final save used base revision 191 and returned HTTP 200. Caption text is `Wrap` and trim end is 90.95 s. See [restoration.json](restoration.json).

The final Narriflow window became hidden again. Normal clicks and keyboard selection stopped working. Restoration used DOM focus and textarea selection, Chrome `Input.insertText` to enter the original text, then DOM blur to commit through the existing UI handler. No direct persistence API was used to restore it.

The browser comparison does not establish database query counts, crash-safe durability, multi-device draft recovery, conflict behavior under concurrent saves, OpusClip's exact draft-write timing, or draft behavior after clearing site data. Narriflow's five-second maximum postponement and 100 ms local debounce are source findings rather than measured intervals. The immediate OpusClip reload case before its local draft write was not tested; its successful reload followed 15 seconds of idle. The Narriflow reload test allowed a cloud PUT before the new load, so local-only recovery remains unverified.

Only separate test tabs/windows were operated. Existing owner tabs were not opened or edited. Narriflow's Take over action necessarily changed which tab held its edit lease. Test tabs were closed at the end.
