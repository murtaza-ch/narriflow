// Stored obligations are parsed against these lists, so every producer's
// origin and class must appear here before it admits work.
export const MEDIA_CLEANUP_ORIGINS = [
  "clip_editor_document_persistence",
  "detected_clip_replacement",
  "clip_duplicate_compensation",
  "generated_media_publication",
  "thumbnail_frame_preparation",
  "upload_source_pinning",
  "upload_session_termination",
  "clip_preparation_input",
  "export_bundle_input",
  "dubbing_input",
  "selection_execution",
  "transcript_replacement",
  "publication_execution",
  "assigned_execution_artifact",
  "outbound_delivery",
  "project_retention",
  // An Asset Upload's PUT target and thumbnail key, admitted at the offer for after the signed URL has ended.
  "asset_upload_input",
  // A deleted library file's object and thumbnail, admitted by the delete. The hold reads the row's `deletedAt`, so
  // the obligation carries no deadline of its own (`ASSET_LIBRARY_DELETE_GRACE_MS`).
  "asset_library_delete",
  // A closed Workspace's inventory: a key its rows name that no producer admitted, or a key found under its owner
  // prefixes (`workspace-closure-inventory.ts`).
  "workspace_closure",
] as const;
export type MediaCleanupOrigin = (typeof MEDIA_CLEANUP_ORIGINS)[number];

/** A cleanup row held only because a live Project (or a Clip in it) still
 * references the object is asked again this often. Releases that carry a
 * deletion promise wake their own row (`wakeParkedMediaCleanup`); this check is
 * the backstop, not the schedule. Other holds keep their own, shorter revisit. */
export const PROJECT_HELD_REVISIT_MS = 30 * 24 * 60 * 60_000;

/** How long a render file must stay superseded (no row names it, nothing can still adopt it) before it is deleted.
 * It covers a Studio tab, a download or a copy that read the key just before the row moved on. */
export const SUPERSEDED_RENDER_GRACE_MS = 24 * 60 * 60_000;
/** The failure code of a row parked for that grace. Wakes move only `object_retained` rows, so they leave it alone; only a purge also asks it. */
export const OBJECT_SUPERSEDED = "object_superseded";

/** One provider delivery has this long to store its raw transcript, counted from before it
 * checks that the attempt still waits. */
export const RAW_TRANSCRIPT_WRITE_TIMEOUT_MS = 60_000;

/** When a raw transcript nothing names any more may be deleted. A second delivery of the same
 * result shares its key, and one that started before the first settled may still be storing it.
 * Storage can finish a write after its caller gave up and gives no limit for that, so the extra
 * hour is a cleanup policy, like the upload drains, and not a provider deadline. */
export function rawTranscriptWritesEndAt(now: Date): Date {
  return new Date(now.getTime() + RAW_TRANSCRIPT_WRITE_TIMEOUT_MS + 60 * 60_000);
}

export const MEDIA_CLEANUP_CLASSES = [
  "mutable_render",
  "preview_proxy",
  "preview_peaks",
  "dub_media",
  "generated_asset",
  "thumbnail_asset",
  "upload_source",
  "transcript_raw",
  "execution_input",
  "publication_private",
  "assigned_artifact",
  "notification_body",
  "retention_receipt",
  // A library file, a Workspace avatar, uploaded audio, or an object found by listing a closed owner's prefix.
  "owner_object",
] as const;
export type MediaCleanupClass = (typeof MEDIA_CLEANUP_CLASSES)[number];

export interface MediaCleanupObligationInput {
  origin: MediaCleanupOrigin;
  cleanupClass: MediaCleanupClass;
  projectId?: string | null;
  clipId?: string | null;
  objectKey: string;
  /** Earliest deletion time, for keys an outstanding grant could still write. */
  notBefore?: Date;
}

export interface MediaCleanupAdmissionStore {
  createMany(input: {
    data: Array<{
      origin: MediaCleanupOrigin;
      cleanupClass: MediaCleanupClass;
      projectId: string | null;
      clipId: string | null;
      objectKey: string;
      nextAttemptAt?: Date;
      claimId?: string;
      claimExpiresAt?: Date;
    }>;
    skipDuplicates: true;
  }): Promise<{ count: number }>;
}

export interface MediaCleanupAdmissionOptions {
  /** Proved restore metadata is planned while all normal dispatch is fenced. */
  deferDispatch?: true;
  heldClaim?: {
    claimId: string;
    claimExpiresAt: Date;
  };
}

