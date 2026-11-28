# 01 — Studio transcript header: Vizard-style toolbar, find and replace, copy, download, settings

Status: done (2026-11-28; Opus-medium build, reviewed and live-checked in the Studio by the orchestrator)
Owner decision (2026-11-28): "Option 2" of the mockup
`/private/tmp/claude-501/-Users-murtaza-Documents-dev-narriflow/f7147bb1-206f-4f6e-a8fc-276dea0eb55b/scratchpad/transcript-header/options3.html`
(open it as text: the `O2` panels are the target). Reference: Vizard's Transcript tab.

## Rules

Read `AGENTS.md`. Shared checkout: other sessions edit this tree. Edit only the files below (plus new files beside them);
never commit, stash, reset, checkout, restore or clean. No dev server, no `next build`, no DB gates. Do the work yourself;
no subagents. Owner taste: no borders anywhere, soft filled controls, grey focus fill (no ring), shadowless menus, blue
`studio.accent` only for selected / current state, sentence case, short plain copy. Studio is dark (`studio.*` tokens).
RTL (Urdu) must work: logical spacing, `dir="auto"` on inputs.

Files: `apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/`
- `transcript/transcript-header.tsx` (rewrite), `transcript/transcript-panel.tsx`, `transcript/transcript-search.ts`,
  `transcript/row-text-field.tsx` (`SearchMarks`), `transcript/caption-rows.tsx`, `transcript/paragraph-rows.tsx`
- `subtitle-row-commands.ts` (+ test), `studio-shell.tsx` (only to expose a replace action, like `editCaptionRow` at ~1658)
- new: `transcript/transcript-export.ts` (+ test), `transcript/transcript-settings.tsx` if useful

## Layout (two rows, same height as today)

Row 1: full-width segmented switch Word | Sentence | Paragraph. Reuse `PanelSegmented` (`tool-panels/panel-ui.tsx:157`)
with `ariaLabel="Transcript editing view"`; the raised thumb replaces the underline tabs.

Row 2 at rest: on the left a quiet search (magnifier + input with placeholder "Search", no fill at rest, a fill step on
hover/focus). On the right three icon buttons (30 px targets, 15 px lucide icons, tooltip on hover via the Studio's
existing tooltip pattern): Copy (`Copy`, "Copy transcript"), Download (`Download`, "Download transcript"), Settings
(`SlidersHorizontal` or similar, "Subtitle settings"). In Word view the search is hidden (Word view has no search today)
and the three icons stay right-aligned.

Row 2 while finding (search focused or holding text): the row becomes one soft filled block (`studio.subtle`, radius
12, no border/shadow) holding `[search icon][input][count][up][down][Replace toggle][close]`. The count reads `2/7`
(current / total occurrences), `7` before the first navigation, "No results" when none (then up/down and Replace are
hidden, not greyed). Replace toggle (`Replace`/`ArrowLeftRight` icon, "Replace") opens a second line inside the same
block: `[swap icon][input "Replace with"][Apply][Apply to all]`. Apply buttons are disabled with no matches.

Keys: Enter / Shift+Enter in the find input = next / previous (wrap, scroll the row into view, seek the video to the
row's start as `onNext` does now). Enter in the replace input = Apply. Esc closes the replace line first, then clears and
closes find. `stopPropagation` on both inputs' key events (Studio shortcuts, e.g. Space). IME composition must not
trigger Enter/Esc (`event.nativeEvent.isComposing`).

## Search behaviour change

Today `filterRows` hides non-matching rows and the count is rows (`transcript-panel.tsx` ~91, 125). Change to: every row
stays visible; matches are highlighted in place (others grey `rgba(255,255,255,.14)`-ish mark, the current occurrence
`studio.accent` with dark text). Count and navigation are per occurrence (two hits in one row = two). Extend
`SearchMarks` with an active range. Build occurrences once from the shown rows with `searchMatches` (keep the folding:
case, NFKC, Arabic/Urdu folds). Sentence and Paragraph views both search; only Sentence replaces.

## Replace (Sentence view only)

- In Paragraph view the Replace toggle switches to Sentence view, keeping the query (no greyed dead end). Under
  `editingElsewhere` (read-only) the Replace toggle is hidden; find, copy, download still work.
- Literal replacement of the matched original range (from `searchMatches`, which returns ranges in the original string).
  No case or whole-word options.
- Apply replaces the current occurrence, then moves to the next one. Apply to all replaces every occurrence in the clip.
- Engine: add a command to `captionRowCommandActions` (`subtitle-row-commands.ts`), e.g.
  `{ type: "replace"; rows: { row: CaptionRowAddress; text: string }[] }`: compute every row's new text from the
  pre-edit rows (splice ranges right to left), then fold `replaceCaptionRowText` over ONE working slice, re-resolving
  each address against the working slice and skipping addresses that no longer resolve; accumulate `movedKeys`, follow
  `captionMerges` per row (as the `edit` case does), and make ONE `transcriptEditActions` call. `runCaptionRowCommand`
  already gives one coalesce key, so Apply to all is ONE undo step. Do not loop `editCaptionRow` (each call is its own
  undo step). Expose it from `studio-shell.tsx` like `editCaptionRow`.
- Tests (subtitle-row-commands.test.ts or a new file): replace-all over several rows is one action batch and the result
  equals editing each row; equal word count keeps Word Keys, word timings and the row's emoji (`studioEdits.captionEmojis`
  keyed by Word Key); an Urdu folded match (Arabic yeh/kaf typed) replaces the right characters; replacing with an empty
  string; a merged caption row (`captionMerges`).

## Copy and Download

- New `transcript/transcript-export.ts`:
  - `transcriptPlainText(rows)`: the clip's edited caption rows (`captionRows`, which respect cuts and row edits) as
    prose; a new paragraph (blank line) where the gap between rows is ≥ `PARAGRAPH_PAUSE_SEC` (subtitle-lines.ts),
    otherwise rows joined with a space. No timestamps. Same text whatever the view.
  - SRT / VTT: `formatSubtitles(deriveCaptionCues(document, { ignoreVisibility: true, language }), format)` from
    `@narriflow/composition-plan` (the export's own subtitle path: edited time, inserted scenes, censor masks).
  - Filename: `<clip title, slugged>.<ext>`, fallback `clip-transcript.<ext>`. Save with `saveBlob` (`@/lib/download`).
- Copy: `navigator.clipboard.writeText(transcriptPlainText)`; on success the icon turns into a check for 1.2 s and an
  aria-live region says "Transcript copied"; on failure an error toast ("Couldn't copy the transcript").
- Download: a shadowless menu under the icon with "Text (.txt)", "SubRip (.srt)", "WebVTT (.vtt)". Use the Studio's
  existing menu component (look at how other Studio menus are built; Chakra v3 `Menu` from `@chakra-ui/react`).
- Disable Copy/Download when the clip has no caption words.
- Tests: plain text joins rows and breaks paragraphs at the pause; SRT/VTT output equals `formatSubtitles` of the
  derived cues for a fixture document; filename slugging and fallback.

## Subtitle settings popover

Shadowless popover, right-aligned under the icon, title "Subtitle settings", three rows label + switch (blue when on):
- "Show subtitles" → `captionPreset.visible !== false`, toggles `visible` (as `tool-panels/captions-panel.tsx:663-668`)
- "Punctuation" → `captionPreset.punctuation !== false`, toggles `punctuation` (captions-panel.tsx:669-674)
- "Emojis" → `captionPreset.emojis === true`, toggles `emojis` (as `emoji/use-caption-emojis.ts:147`; it only updates the
  preset, it does not start AI)
Write through `setCaptionPreset((p) => ({ ...p, ...patch }))` from `useStudio("setCaptionPreset")`, the same path the
Captions panel uses (one source of truth, no new state). Use an existing switch component if the Studio has one
(`EmojiSwitch` in `emoji/` or the app's Switch).

## Done when

- The header matches the O2 mockup states (rest, find typed, replace open, settings open) in the dark Studio.
- All tests above pass; existing transcript tests updated (filtering → highlighting).
- `bunx biome check` clean on changed files; `bun run --cwd apps/web typecheck`; `bun test` for the Studio folder
  (`apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio`).
- Final message: files changed, decisions you had to make, anything left out, test counts.
