# An Editor Package is a Clip Export of its own kind, drawn by the clip renderer and stored for a day

**Status:** accepted, 2026-12-23.

## Context

People want to finish a clip in Premiere Pro. The first answer was four downloads: a Premiere timeline, an FCPXML timeline, an EDL and the source video. They described only the cuts. Titles, graphics, captions, layouts, transitions, music and speed were missing, and a one-minute clip needed the whole source, matched by hand.

## Decision

- **One ZIP replaces all four.** It holds the finished picture, every title, graphic, caption, logo and fade as its own transparent piece, separate voice, music and sound tracks, and the original shots on switched-off tracks underneath. A Premiere project file (FCP7 XML) puts them in place. Media paths are relative, so nothing has to be linked by hand.
- **The clip renderer draws every layer.** Pieces come from the same Clip Composition Plan and the same FFmpeg adapter as the MP4, fed with plans that hold one element each. A second drawing path would drift from the export. Transparency comes from drawing a piece on black and on white.
- **It is a `ClipExport` with `kind = 'editor_package'`,** made from one finished format and holding a copy of that format's frozen snapshot. That gives it the render input, the preparation, the retries and the recovery of any export. Every read of exports for people filters on `kind = 'video'`, and `clip-export-reads.test.ts` lists each read, so a new one has to choose.
- **It never delays videos.** It has its own Modal function, takes no render permit, and has its own limits per Workspace and overall. Its run is known by its key (`render-run-kind.ts`): it takes no Processing Capacity, holds back no fresh generation and sends no notification.
- **It lives for 24 hours.** The expiry is fixed when the ZIP is ready. Every read compares it with the database clock, and no download link outlives it. The hold rule in `media-cleanup-holds.ts` releases the file three hours later, so a download that has started can finish. A daily phase removes the rows; nothing depends on when it runs.
- **All or nothing.** A piece that cannot be drawn fails the package. A ZIP with a missing layer would look finished.

## Alternatives

- **Better timelines without media.** They cannot carry anything Narriflow draws.
- **Titles and captions as native Premiere text.** The XML has no way to describe Narriflow's templates, and fonts would differ. The SRT gives editable words instead.
- **The whole source in the ZIP.** Gigabytes for a one-minute clip. The shots carry up to 30 seconds spare on each side.
- **A job type of its own.** It would copy the snapshot, preparation, retry and recovery code that a Render Group already has.
- **Longer storage.** A package can be made again in minutes from the same snapshot, and it is far larger than the video.

## Consequences

- The Worker and the Modal app must be deployed together: a render input now says what it makes, and each side refuses an input without it. Close admission and let running renders finish first.
- Push last. A push to `dev` deploys the web app at once, and its export page needs the new Worker. Deploy the Worker and Modal from the commit first.
- A clip over 10 minutes and a source without a picture have no package.
- Packages are always 1080p and never carry the Free plan's mark, because the feature is on Pro and Business.
- Another editor is named in the app only after a package has been opened in it.
