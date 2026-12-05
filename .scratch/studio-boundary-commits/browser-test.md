# Studio boundary commits browser test

Tested 2026-12-05, approximately 17:00–17:17 UTC, in the owner's signed-in Chrome. Read `spec.md` and `fable-fixes.md` before testing. Used one CDP WebSocket connection to `ws://127.0.0.1:9222/devtools/browser`, created a separate visible window with `newWindow: true, background: false`, and closed that window afterward. No existing tabs were operated. Servers were left running. No source code was edited.

Target: `http://localhost:3000/projects/e1fb3684-1e8a-49f3-bfa3-9c2dd95c3fbc/clips/3f4f41fc-7261-4d4b-a469-5161cb3ac532/studio` (API on port 4000).

Counted actual `Network.requestWillBeSent` events with method PUT and URL ending `/editor`, restricted to the test target's CDP session. Counts include aborted attempts and retries; they are not counts of successful revisions. Request bodies were inspected in memory for typed text and restoration equality. No tokens, cookies, or auth headers are included here.

| Check | Exact editor PUT counts | Observed result |
| --- | --- | --- |
| 1. Five ordinary edits, then idle 20 s | **0** | Toggled Show subtitles off, Punctuation off, Emojis off, Show subtitles on, Punctuation on. After 20.004 s idle, header showed **Unsaved changes** and **Save**. Initial Studio load also produced 0 PUTs. |
| 2. Cmd-S, then Cmd-S while clean | Dirty: **1** (HTTP 200). Clean: **0**. Repeated clean writer check: **0**. | Dirty save reached **Saved**. A bubbling key observer recorded `defaultPrevented: true` for Cmd-S while clean. No browser Save-page dialog appeared. |
| 3. Cmd-S while typing in a caption | First run: **2** attempts (first aborted, retry HTTP 200). Repeat: **1**, HTTP 200. | Without clicking away, replaced the first caption with `AND we're gonna` and pressed Cmd-S. The repeat's single PUT contained the typed text; header reached **Saved**; focus remained in textarea **Caption at 00:00.25**, with the typed value intact. First run used `And we are testing`; both its attempts contained that text and focus was retained. |
| 4. Header Save after an edit | **1**, HTTP 200. Repeat: **1**, HTTP 200. | Undid the caption edit, then clicked the header Save button. Save submitted the restored document and reached **Saved**. |
| 5. Edit, reload, recover draft | On load: **0**. Pagehide: **1 intercepted attempt**, deliberately blocked before transmission. | Turned Punctuation off. Verified this clip's current document was stored in `narriflow-studio` / `editor-drafts` with `captionPreset.punctuation: false`. Blocked the outgoing pagehide PUT with CDP Fetch interception to ensure cloud persistence could not explain recovery. After reload, Punctuation remained off and the header showed **Unsaved changes** plus **Save**. No editor PUT fired on load. Removed interception after reload. |
| 6. In-app Back to project after an edit | **1**, HTTP 200 | Turned Show subtitles off, then clicked **Back to project**. The PUT occurred while still in Studio; navigation subsequently reached `/projects/e1fb3684-1e8a-49f3-bfa3-9c2dd95c3fbc`. |
| 7. Trim changing the clip window | First drag: **2** attempts (first aborted, retry HTTP 200). Repeat drag: **1**, HTTP 200. | Dragged the **Trim clip end** handle. First window: 51.16–90.24584527220631 s. Repeat window: 51.16–90.54 s. Both changed from 51.16–90.95 s and reached **Saved**. |

The intercepted pagehide request in check 5 was observed through `Fetch.requestPaused`; Chrome did not emit a corresponding `Network.requestWillBeSent` event before it was failed. It is reported separately rather than hidden in the zero load count.

Undoing each acknowledged trim also issued exactly **1** PUT, restoring the end to 90.95 s (HTTP 200 both times), covering the window-changing undo path from the Fable packet.

Network evidence, in chronological order:

| # | UTC | CDP request ID | Purpose | Result |
| --- | --- | --- | --- | --- |
| 1 | 17:02:35.917 | 9549.361 | Dirty Cmd-S | 200 |
| 2 | 17:04:40.538 | 9549.731 | Focused text, first run | `net::ERR_ABORTED` |
| 3 | 17:05:11.622 | 9549.735 | Focused text retry | 200 |
| 4 | 17:05:48.171 | 9549.743 | Header Save / undo text | 200 |
| 5 | 17:07:54.550 | 9549.1088 | In-app leave | 200 |
| 6 | 17:11:01.008 | 9549.1511 | First trim | `net::ERR_ABORTED` |
| 7 | 17:11:32.047 | 9549.1519 | Trim retry | 200 |
| 8 | 17:12:12.895 | 9549.1524 | Undo first trim | 200 |
| 9 | 17:13:07.238 | 9549.1543 | Restore all original settings, Cmd-S | 200 |
| 10 | 17:13:53.663 | 9549.1553 | Focused text repeat | 200 |
| 11 | 17:14:21.965 | 9549.1558 | Header Save / restore text | 200 |
| 12 | 17:15:08.250 | 9549.1565 | Trim repeat | 200 |
| 13 | 17:15:54.250 | 9549.1579 | Undo final trim / restore baseline | 200 |

Observed limitations: API saves and Studio loads were slow, often taking 20–40 seconds. Two saves aborted at roughly 30 seconds and retried about one second later. These extra attempts are consistent with the specified retained retry behavior; both affected checks were repeated successfully with exactly one PUT. The preview frequently showed **Connection stalled — waiting to resume…**; visual playback was not certified. One early session switched to **Editing in another tab**; Take over did not restore editing in that session, but a clean reload did. Tests requiring writer ownership were then completed as a writer. No step remained stuck for five minutes.

No Export, Publish, Generate image, AI generation, or other credit-spending action was invoked. Degraded-storage timer behavior and reader-tab server-read barriers were outside the seven requested browser checks and were not tested.

Restoration: original subtitle values were Show subtitles=true, Punctuation=true, Emojis=true. Original clip window was 51.16–90.95 s. Exploratory text edits were undone before the first cloud save. The final submitted editor document was compared in full against the baseline (including transcript, caption preset, scene blocks, studio edits, and clip window) and matched exactly. Final restoration received HTTP 200 and showed **Saved**. Pressed Cmd-S afterward: **0** additional PUTs, still **Saved**. Closed only the test window and disconnected CDP.

VERDICT: correct and valid
