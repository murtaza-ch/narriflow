# Studio Editing Session real-browser checklist

Use a signed-in Chromium profile and one real clip with source media and a
generated proxy. Record the clip URL, browser version, date, and outcome for
every release candidate. These checks complement the deterministic session and
adapter tests; they do not replace them.

## Boundary commits (no timed autosave)

Edits live in memory and the Device Draft; the cloud copy
(`PUT /api/projects/:id/clips/:clipId/editor`) changes only at a boundary. Watch
the network panel filtered to `/editor` for each check.

- **Idle**: make several edits, then wait 15 seconds. Confirm no `PUT` is sent,
  the header reads `Unsaved changes` with a `Save` button, and its tooltip says
  `Kept on this device. Saves when you leave, export, or press ⌘S` (`Ctrl+S` on
  Windows).
- **Explicit save**: press ⌘S / Ctrl+S, including with a text field focused.
  Confirm the browser's Save page dialog never opens, exactly one `PUT` is sent,
  and the header returns to `Saved`. Press it again with nothing to save and
  confirm no `PUT` and no dialog. The `Save` button does the same.
- **Leave**: make an edit, choose Back to project. Confirm one `PUT` finishes
  before the project page shows, and the project page shows the new revision.
- **Export**: make an edit, press Export. Confirm exactly one `PUT` is sent
  first and the export request carries that revision.
- **Window trim**: trim the clip window. Confirm one `PUT` is sent at once, the
  preview switches to source media, and the proxy returns when the replacement
  is ready. A trim that leaves the saved window unchanged sends nothing.
- **Server reads**: with unsaved edits, run Add emojis with AI, Create clip from
  selection, Duplicate (clip menu) and Generate image from a transcript
  selection or B-roll cue. Confirm each sends one `PUT` before its own request.
- **Typing then saving**: click into a caption row, type a change without
  leaving the field, press ⌘S / Ctrl+S. Confirm one `PUT` carries the typed text,
  the header reads `Saved`, and the caret is still in the field.
- **Undo a trim**: trim the clip window, wait for `Saved`, press Undo. Confirm one
  `PUT` with the restored window. Undoing an edit inside the same window sends
  nothing.
- **No Device Draft**: in a disposable profile block IndexedDB for the site, open
  the Studio. Confirm the toast says the browser could not open its recovery
  storage and edits are saved to the cloud every few seconds. Edit and wait:
  one `PUT` about 5 s after the last edit (never more than 30 s after the first
  unsaved edit while editing nonstop). While edits are unsaved the header reads
  `Unsaved changes` with `Save`, not `Cloud safety only`; when clean it reads
  `Cloud safety only`. A healthy profile sends no `PUT` while idle.
- **Reader tab**: with unsaved edits in tab A, press Export, Duplicate or Add
  emojis with AI in the read-only tab B. Confirm each refuses with `Unsaved
  changes in another tab. Take over here or save there.` and sends no `PUT`.
  After tab A saves (`Saved`), the same actions in tab B proceed.
- **Project page beside a Studio tab**: with the project page open in tab B and
  unsaved edits in the Studio in tab A, press Render, Render and share (when the
  clip has no export yet), Duplicate, Rename title (AI), Generate dub, batch
  render (selection or retry of failed renders) and Edit clip length for that
  clip in tab B. Confirm each refuses with `This clip has unsaved edits in the
  Studio. Open it and save, then try again.` and sends no request. After tab A
  saves (`Saved`), the same actions proceed. With IndexedDB blocked in tab B and
  the Studio still open in tab A, the refusal reads `This clip is being edited in
  another tab. Save there first, then try again.`; with the Studio closed, the
  actions proceed.
- **Writer answers over the channel**: with the Studio open and an edit made in
  tab A, press Duplicate on the project page in tab B; it refuses. Undo the edit
  in tab A (or save), and Duplicate in tab B proceeds, even if a stale draft
  lingers. With IndexedDB writes failing in tab A (quota), the refusal still
  holds.
- **Lingering draft, no Studio open**: leave a Device Draft that differs from its
  base (close a Studio tab with IndexedDB writes failing, then restore storage).
  On the project page Render refuses with `This clip may have unsaved edits in
  the Studio. Open it to check, then try again.` before it shows its confirm.
  Open the Studio, save, and the action proceeds.
- **Degraded writer**: in a disposable profile with Web Locks and localStorage
  blocked, edit in tab A and go offline; Duplicate in tab B must refuse as unsaved
  even though tab A registers no lock or lease.
- **Reader tab, draft unreadable**: block IndexedDB in the read-only tab B only,
  with tab A writing. Export in tab B refuses with `This clip is being edited in
  another tab. Take over here, or save there first.`
- **Leave with no recovery copy**: in a disposable profile block IndexedDB, open
  the Studio, go offline, make an edit and choose Back to project. Confirm the
  dialog `Your edits aren't saved yet` appears and the page does not change.
  `Stay` keeps editing (the header reads `Not saved`, tooltip `Not saved
  anywhere yet. Keep this tab open until you're back online.`); `Leave without
  saving` goes to the project. With a healthy Device Draft, or when the cloud is
  current, Back to project never shows the dialog.
- **Caption field then save**: type in a caption row, press ⌘S / Ctrl+S. Confirm
  the playhead does not move to the row's start. Clicking into a row still seeks.
- **Undo a trim during its save**: throttle the network, trim the window, press
  Undo while the `PUT` is pending. Confirm a second `PUT` carrying the restored
  window follows the first and the preview returns to the proxy.
- **Offline server reads**: go offline with unsaved edits and press Duplicate.
  Confirm it stops with an error after about 6 s rather than waiting for the
  network to return.
- **Reload with keepalive blocked**: make an edit, block `keepalive` requests
  (or go offline), reload the tab. Confirm the Device Draft is recovered and the
  recovery notice appears.

## Device Draft recovery

- Make a visible edit and press ⌘S / Ctrl+S; wait for the save indicator to
  leave `Saving`.
- Disable the network, make a second visible edit, then close the tab without
  restoring connectivity.
- Reopen the same Studio URL in the same browser profile.
- Confirm the Device Draft is recovered, the offline edit is visible, and the
  recovery notice appears without an editable cloud/device conflict.

## Cooperative multi-tab takeover

- Open the same Studio URL in two tabs in the same browser profile.
- Confirm the first tab is writable and the second is readable but cannot edit.
- Make an edit in the writer, then choose **Take over editing** in the reader.
- Confirm the outgoing tab checkpoints and becomes read-only, the incoming tab
  reloads device and cloud state before becoming writable, and the outgoing
  edit is present in the new writer.

## Forced multi-tab takeover

- Open the same Studio URL in two tabs and make the first tab the writer.
- In browser developer tools, pause JavaScript execution in the writer so it
  cannot answer a handoff request.
- Choose **Take over editing** in the reader and wait longer than two seconds.
- Confirm the reader becomes the writer through forced takeover, refreshes the
  cloud/device baseline, and the paused tab cannot overwrite the new writer
  after execution resumes.

## Disabled storage and coordination

- In a disposable browser profile, block IndexedDB/local storage for the site
  and disable Web Locks/BroadcastChannel with developer-tool overrides.
- Open Studio and confirm it remains editable through degraded coordination.
- Confirm the save UI communicates degraded local recovery and cloud revision
  fencing still prevents a stale writer from silently winning.

## Offline sync

- With Studio writable and initially current, switch the browser network to
  Offline and make several edits.
- Confirm the Device Draft becomes durable and the UI reports offline state.
- Restore the network and confirm no `PUT` is sent by itself and the header
  returns to `Unsaved changes`.
- Press ⌘S / Ctrl+S offline: confirm the header reports offline, then restore the
  network and confirm exactly the latest Clip Editor Document is checkpointed
  without overlapping or out-of-order visible saves.

## Proxy replacement

- Start from a clip with an eligible proxy, then commit a boundary trim that
  changes the window. It saves at once, with no other action.
- Confirm the proxy is rejected immediately, source media becomes active, and
  playback remains usable while a replacement is pending.
- When the matching replacement arrives, confirm Studio adopts it without
  jumping to a different source frame; stale proxy/layout responses stay
  ignored.

## Source-anchored playback

- Seek to a recognizable source frame, play, pause, change rate, and trim around
  the playhead.
- Confirm the same kept source frame is preserved across source/proxy swaps.
- Delete the current frame and confirm playback moves to the next kept frame;
  delete at the tail and confirm it parks on the final kept frame.
- Confirm play/pause state and playback rate survive an eligible media swap.

## Verification record

Record each run as a dated table with columns `Scenario`, `Result`, and `Notes`.
Do not mark a scenario passed unless every confirmation in that section was
observed in the real browser.

### 2026-08-15 — ticket 07

URL: `http://localhost:3000/projects/4279f13d-5341-45ab-b164-69d65dd3362b/clips/094d664c-d838-4a99-8d66-7e82e4455443/studio`

| Scenario | Result | Notes |
| --- | --- | --- |
| Cooperative multi-tab takeover | Pass | The second tab opened read-only, takeover made it the sole writer, and the outgoing tab immediately showed read-only safety mode. |
| Forced multi-tab takeover | Pass | JavaScript was paused in the writer; the reader acquired ownership after the two-second timeout. Resuming the old writer left it fenced and produced a structured `stale` handoff diagnostic with project, clip, session, document, cloud-revision, and ownership identifiers. |
| Read-only playback | Pass | The fenced tab started and paused playback while remaining read-only. |
| Browser console | Pass | No application errors. Only Clerk's expected development-key warning was present. |
| Device Draft recovery | Not run | Covered by the checklist above and deterministic session tests; this ticket's live run was scoped to multi-tab takeover. |
| Disabled storage and coordination | Not run | Covered by the checklist above and deterministic adapter/session tests. |
| Offline sync | Not run | Covered by the checklist above and deterministic session tests. |
| Proxy replacement | Not run | Covered by the checklist above and deterministic session tests. |
| Full source-anchored playback matrix | Not run | Read-only playback was exercised; cut/tail/media-swap cases remain in deterministic session tests. |
