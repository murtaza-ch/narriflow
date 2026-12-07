# Media Overlays share one geometry and one timing rule; animated images have one decoder; library deletes meet writers on one lock

**Status:** accepted, 2026-12-07, with the Asset Library (plan and tickets in `.scratch/asset-library/`). Builds on [ADR 0004](0004-clip-composition-plan.md) (the plan owns preview and render geometry), [ADR 0008](0008-clip-editor-document-persistence.md) (server mutation of the document) and [ADR 0030](0030-asset-library.md) (the library's tables and keys).

## Context

Asset Library images, animated GIFs and videos can float over a clip as **Media Overlays** that the person moves, resizes, rotates, crops and trims. The Studio preview and the FFmpeg export must draw them identically, including across Scene Blocks, cuts and trims, and including every frame of an animated GIF. Visual B-roll cannot carry this: it is a full-frame cutaway on the scene stack, and overlays are floating layers that overlap.

Library media can also be deleted. A file may be named by clip documents, Scene Templates, kit memberships, frozen Project snapshots and export snapshots, and the writers of those references run in many transactions. A delete must not commit while a writer is adding a reference to the same file, and must not remove a file an export can still read.

## Decision

- **A new layer, `studioEdits.mediaOverlays[]`.** Each overlay holds an asset reference, a base edited-time range, `sourceStartSec`, a centre, a `scale` (0.05 to 2; 1 fits the whole uncropped picture in the frame), a clockwise `rotationDeg` and a `crop` rect in fractions of the displayed picture. It stacks at `zIndex 28`: over the clip, B-roll and inserted scenes, under Text, Motion Graphics, captions and the logo. At most 20 per clip and 4 at one instant.
- **Geometry is defined once.** `mediaOverlayGeometry` in `packages/composition-plan` computes the crop window, the output size and the rotated bounding box in even integers from the canvas and the displayed (upright, square-pixel) source size. The contain fit is of the uncropped picture, the crop cuts a window from it, and rotation never changes the size. The export's filter chain and the preview's DOM boxes both read these numbers and never recompute them from the document. Overlay video is scaled to exactly the displayed size (`scale=sw:sh,setsar=1`) before `crop`, so the crop cuts the rectangle the plan computed.
- **One timing rule.** At overlay time `u` after `startSec`, the media time is `sourceStartSec + u`. A video shows that instant (a save guarantees it exists), an animated image shows the frame at that time modulo its loop, a still ignores it. Slicing around a Scene Block, cuts, trims and left-edge trims all follow from it: only removing the overlay's head advances `sourceStartSec`.
- **Overlay video is silent** (`audio: "none"`). Sound from a library video comes from adding it to the main track as a Scene Block.
- **One GIF decoder for validation, preview and export.** `@narriflow/composition-plan/animated-image` (`omggif` plus a small compositor with browser disposal rules) is the only GIF code. Delays under 2 cs become 10 cs, the rule browsers apply. The preview decodes in a Web Worker in every browser and paints only the newest requested frame. The export never lets FFmpeg read the GIF: the executor writes each scheduled frame once as a PNG and feeds FFmpeg a constant-rate sequence of links, one per output frame, chosen by `animatedFrameSchedule`, the same function the preview's frame lookup uses. All schedule arithmetic is in integer microseconds.
- **Media deletes are refused while in use.** A delete is refused while a live clip's current document, a live Scene Template or an unfinished export (an export-bound `ClipRender` that is `pending` or `rendering` and whose frozen snapshot names the file) uses it. Kit memberships are removed with the file. `Clip.editorOriginal` and Project brand snapshots do not block; their readers drop dead layers through one pure module (`removeLibraryMedia`). A finished export needs nothing. A deleted file's object is held for 24 hours, then cleaned up.
- **Reference writers and the delete meet on one Workspace library lock.** The advisory key `'asset-library-refs:' || workspaceId` is taken shared by every reference writer (`guardLibraryReferences`) as the first lock of its transaction, before any clip, receipt, run, asset or kit row, and exclusively by the delete before anything else. While the delete holds it, every writer that passed its guard has committed, so the delete's usage scan (a later Read Committed statement) sees every reference. While a writer holds it, the files it found live stay live. Writers do not block each other.

## Alternatives rejected

- **Reusing Visual B-roll.** It is a full-frame cutaway on the scene stack; overlays float and overlap.
- **Row share-locks taken in a fixed order** (Revision 2). The kit attach already locks the profile then the asset while the planned delete locked the asset then the profile, and every new writer would have to learn the order. One lock taken first by everyone leaves no order to get wrong.
- **A 24-hour age test for exports** (Revision 2). `ClipRender.createdAt` is not the age of the work: a failed row reset to `pending` keeps its `createdAt`, and a queued group has no deadline until admitted. Blocking on the row's status names exactly the rows a render can still execute.
- **Reviving a deleted row** when its file comes back. A re-upload is a new file with a new id; a draft that names the old id shows "Missing file" (ADR 0030).
- **WebCodecs `ImageDecoder` for the preview.** Safari and iOS lack it, so the animation would freeze there, and it would be a second decode path to keep in step with the export.
- **FFmpeg's GIF demuxer.** FFmpeg 7.1.5 plays a 1 cs delay for 10 ms where browsers show 100 ms, and an `fps` filter followed by `trim` picks the wrong frame. With the shared schedule feeding a frame sequence, six trials across 23.976 to 60 fps gave zero wrong frames.

## Consequences

- Only overlays near the playhead mount in the preview; an animated image decodes one frame per change of frame in a worker. A backward seek replays from frame 0, bounded by the 64-million-pixel limit.
- An animated image's frames are written once per render and linked per output frame; animated image Scene Blocks use the same sequence in place of `-loop 1`.
- An unavailable overlay asset emits no export layer (`media_overlay_unavailable`) and a preview placeholder from the dimensions its row still carries.
- Every new reference writer must call `guardLibraryReferences` first. A writer that skips it can race a delete; review new writers for it.
- The audio delete that removed its object with no usage check is gone: audio follows the same rule.
- Fonts keep their own rule: a font a kit uses can be deleted by choosing a replacement; one a Scene Template or Brand Template uses cannot until that template changes.
