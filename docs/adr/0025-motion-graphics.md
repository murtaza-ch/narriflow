# Motion Graphics are Caption Scene programs, stored as a template id with resolved-at-use content

**Status:** accepted, 2026-11-29, with the Motion Graphics specification.

The Studio gains a Graphics library of animated, editable overlays (big numbers, charts, comment replies, tweet cards, subscribe bars, chats), about 300 templates. Each must look the same in playback, scrubbing and export, carry one placement across 9:16, 1:1 and 16:9, and survive templates being edited, renamed or retired without making a stored clip unreadable.

## Decision

- **Third consumer of the Caption Scene engine (ADR 0021).** A family program outputs pieces with keyframe tracks; `evaluatePiece` is the one evaluator; the Studio paints them with the scene painter and the worker writes them as ASS events into one `ass=` stage above Text Layers and below captions and the logo. No headless browser or Remotion export path.
- **Families × variants.** A Motion Graphic Family is one parametric program; a Motion Graphic Template is a catalogue row naming a family and a variant that differs in layout or motion. Colours and fonts are user-editable, so a palette is never its own template. Catalogue data (families, fields, colour and font slots, defaults, categories) lives in `@narriflow/validators` (`motion-graphic.ts`, `motion-graphic-catalog/<family>.ts`) so the web panel and services read it without program code; programs live in `@narriflow/motion-graphics`.
- **Stored shape.** `studioEdits.motionGraphics[]` (at most 20) holds a template id, edited-timeline `startSec`/`endSec`, a centre in canvas percent, a uniform scale (0.3–2.5, no width, height or rotation: templates do not reflow, and `u = min(w, h) / 1080 × scale` carries one placement across aspects), Hide captions, and records of fields, images, fonts and colours. Template ids are opaque, append-only slugs guarded by `ids.snapshot.json`.
- **Resolved at use, never at parse.** The schema checks shape and bounds only; `resolveMotionGraphic` applies the template: unknown keys ignored, missing values from the template then the family, text cut to `maxChars` graphemes, numbers parsed leniently, unknown fonts and colours replaced by defaults, images passed only to image fields. An unknown template id resolves to null; the plan skips that graphic with a notice and the Studio lets the user delete it.
- **Timing follows footage.** Cuts and trims rebase a graphic edited → source → edited in the reducer (undoable). A partly cut graphic shrinks to no less than 1 s, a fully removed one is dropped, and clip-from-selection starts without graphics.
- **Plan feature.** `editor.motionGraphics` (Creator and above) gates adding graphics and exporting them; saves are not gated, so a downgrade keeps the graphics in the document.

Rejected: a headless-browser or Remotion render path (a second renderer to keep in step with the Studio, and a costlier export), one template per palette (300 rows of colour swaps instead of distinct motion), and strict per-template schemas inside the document (a template change would make stored clips fail to parse).

## Consequences

A new family is one data file and one program file plus conformance tests over the whole catalogue (piece and blur budgets, bounds per aspect, determinism, every slot changing the output). A new template is one catalogue row and one appended id. Graphics never carry their own fonts beyond the vendored text-layer faces.
