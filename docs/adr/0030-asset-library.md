# The Asset Library is three tables behind one intake; storage is a sum with reservations bound to the validation job

**Status:** accepted, 2026-12-07, with the Asset Library (plan and tickets in `.scratch/asset-library/`). Builds on [ADR 0010](0010-media-cleanup.md) (cleanup deletes exact keys), [ADR 0019](0019-serverless-execution.md) (validation runs as a fenced execution) and [ADR 0029](0029-brand-kit-lock.md) (the upload entitlement gates new selections only).

## Context

A Workspace's uploaded fonts and media (images, animated GIFs, videos, audio) become one **Asset Library** on Pro and Business, with a byte quota (`libraryStorageBytes`: Pro 100 GB, Business 250 GB) and a font cap (`brandFonts`: Pro 3, Business 20). Before this change the files lived in three tables with three presign/finalize pairs: `VisualAsset` (validated, deduplicated by fingerprint), `BrandFont` (validated, capped at publication) and `AudioAsset` (no validation, no size, deleted with no usage check). Nothing counted bytes. Each table is already wired into document references, the render snapshot, Media Cleanup holds, the Workspace Closure inventory, kit memberships with `Restrict` keys and generated images. There is no Postgres gate, so every change to those paths is reviewed by hand.

A quota has to be exact under concurrency: two uploads that each fit alone must not both be admitted when together they do not, and a file must never be counted as neither reserved nor used while it moves from upload to library row.

## Decision

- **Keep the three tables; add one intake.** `VisualAsset`, `BrandFont` and `AudioAsset` stay. Every library upload goes through one **Asset Upload** (`AssetUpload` row, one service, one offer endpoint), and the three old presign/finalize pairs are removed. One helper (`assetLibraryScope`) gives each table's owner filter: a personal Workspace's fonts and visuals are keyed by its owner's `userId`, a team Workspace's by `workspaceId`; audio stays keyed by `workspaceId`.
- **Storage is a sum, computed on demand, under one lock.** Library Storage is live uploaded visuals, live fonts and live user audio plus open reservations, read by one SQL statement so all four come from one snapshot. Offer, `complete` and cancel take the Workspace storage lock (`pg_advisory_xact_lock(hashtextextended('asset-library-storage:' || workspaceId, 0))`) first. Nothing stores a running total.
- **A reservation is the `AssetUpload` row, bound to its validation job.** It is open until `expiresAt` while it has no job, then until its job is terminal. `complete` re-checks expiry under the storage lock, creates the validation job from the object facts it read with `HEAD` before the transaction, and sets `jobId` in the same transaction; that is the linearisation point. Publication sets the job `completed` and inserts the library row in one transaction, so the bytes are always counted once, as reserved or as used. Publication never takes the storage lock, so the lock order (storage lock, validation request lock, Workspace row) has no cycle.
- **Validation makes thumbnails and conversions.** The validation executor writes every image and video thumbnail (WebP, at most 480 px and 256 KB) as a third sealed output with the existing `thumbnail` role and its own immutable key. An SVG (inside a stated, reference-free subset, without live text) and a still GIF are stored as their PNG conversion only; the original is not kept. `storedContentTypesFor(inputType)` is the one rule for what a job may store, read by the work package, the signed command and publication.
- **A library row keeps its keys for life.** `storageKey` and `thumbnailStorageKey` are written when the row is created (a null thumbnail key may be filled once, on promotion) and never replaced. A deleted `VisualAsset` or user `AudioAsset` is never revived: uploading the same bytes again creates a new row. Fingerprint uniqueness covers live rows only (partial unique indexes). Fonts keep their revival in place, because any `BrandFont` row, deleted or not, holds its key.
- **One publication rule for visuals.** `publishVisualAssetRow` is the only code that chooses between reuse, promotion (a live generated or extracted row becomes `uploaded`, keys unchanged) and create. Its three callers already serialise on the `native-validation-owner:<owner>` advisory lock, so the find and the create cannot interleave.
- **Each file is stored once.** The uploaded input is deleted by a cleanup obligation admitted at the offer. A validation job holds only its probe; its binary and thumbnail are held by the library row that names them and by nothing else.

## Alternatives rejected

- **One `LibraryAsset` table.** It would rewrite references, the render snapshot, cleanup holds, the closure inventory and kit memberships with no Postgres gate, to get a list, a byte total, an upload path and a delete rule that can be built once over three tables.
- **A stored running total.** Every writer would have to keep it right, and the delete, the publication and the expiry of an abandoned upload would each be a place to drift. One statement under one lock is exact.
- **Reviving a deleted row on re-upload** (Revision 2). The cleanup obligation for the old object has only a mutable `nextAttemptAt`, so re-keying a revived row loses the old key's deadline, and a revived row can hand a key's history to a new object. Never reviving means a row is a complete record of its keys.
- **A unique-violation retry at publication.** It cannot run inside the failed transaction, and it is unnecessary: the publishers already share one owner lock.
- **Browser-made thumbnails.** They need their own routes, can be overwritten by a later PUT and can be reused across rows. A validation output with its own key has none of those problems.
- **Keeping the SVG original.** It would need a second stored object and a second download type for a file every painter draws from the PNG.

## Consequences

- One Prisma migration adds `AssetUpload`, audio size/type/fingerprint (with a `NOT VALID` CHECK that a one-time cutover script validates), `VisualAsset.thumbnailStorageKey`, the partial fingerprint indexes and `audio_asset` in the validation job's kind check.
- Audio uploads now go through validation and the upload entitlement, and the Creator plan's 10 uploaded audio files move behind Pro. Curated music and sound effects stay free. `audioAssets` leaves the catalog with the old audio upload path.
- Uploads are one presigned PUT; a 2 GB file on a poor connection restarts. Multipart is out of scope.
- A downgraded Workspace keeps its library read-only with no deadline for now; folding it into the 28-day paid-ended deadline ([ADR 0028](0028-project-retention.md)) belongs to the data-retention work.
- Deleting media and the reference rules are in [ADR 0031](0031-media-overlays.md).
