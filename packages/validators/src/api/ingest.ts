import { z } from "zod";
import { type ContentPack, contentPackInputSchema } from "../content-pack";
import { driveIngestSchema, rssImportSchema } from "../ingest";
import { sourceLanguageInputSchema } from "../language";
import { detectLinkProvider, linkIngestSchema } from "../link-providers";
import { finishingSettingsSchema } from "../finishing";
import { type DraftFinishing, generationDraftSchema, type StoredGenerationDraft, type VersionedGenerationDraft } from "../generation-draft";

// Commit token: the browser mints one per import before its first attempt. It is the
// intake's native idempotency identity (a repeated submit collapses on the Project),
// so the first-party routes require it instead of accepting an unprotected create.

// Commit carries the full Configure draft, so the first draft is written with
// the Project: a reload right after Commit reopens Configure as it was set.

/** `POST /api/ingest/link`: Step 1 (Commit) of a pasted link. */
export const linkCommitRequestSchema = linkIngestSchema.required({ commitToken: true }).extend({ draft: generationDraftSchema });
export type LinkCommitRequest = z.infer<typeof linkCommitRequestSchema>;

/** `POST /api/ingest/drive`: Step 1 (Commit) of a Google Drive Picker file. The access token is request data only. */
export const driveCommitRequestSchema = driveIngestSchema.required({ commitToken: true }).extend({ draft: generationDraftSchema });
export type DriveCommitRequest = z.infer<typeof driveCommitRequestSchema>;

/** `GET /api/ingest/link/metadata`: the link whose title the Commit step shows. */
export const linkMetadataQuerySchema = z
  .object({
    url: z
      .string()
      .url()
      .max(2048)
      .refine((value) => detectLinkProvider(value) !== null, {
        message: "That link is not from a supported provider.",
      }),
  })
  .strict();
export type LinkMetadataQuery = z.infer<typeof linkMetadataQuerySchema>;

/** `PUT /api/projects/:id/generation/draft`: a Configure draft save, made
 * against the draft version this tab last saw. The Project is the path. */
export const generationDraftSaveSchema = generationDraftSchema.extend({ expectedVersion: z.number().int().min(0) }).strict();
export type GenerationDraftSaveInput = z.input<typeof generationDraftSaveSchema>;

/** What a draft save did. `stale`: another save landed first; `closed`: the settings are committed. */
export type GenerationDraftSaveResult =
  | { saved: true; version: number }
  | { saved: false; reason: "stale"; version: number }
  | { saved: false; reason: "closed" };

/** `POST /api/projects/:id/generation/finalize`: Configure's settings,
 * committed once, made from the draft version this tab last saw. */
export const generationFinalizeSchema = generationDraftSchema.extend({ expectedVersion: z.number().int().min(0) }).strict();
export type GenerationFinalizeInput = z.input<typeof generationFinalizeSchema>;

/** `POST /api/ingest/rss/import`: the feed episode plus the generation settings chosen with it. */
export const rssImportRequestSchema = rssImportSchema
  .required({ commitToken: true })
  .extend({
    contentPack: contentPackInputSchema,
    languageCode: sourceLanguageInputSchema,
    finishing: finishingSettingsSchema.optional(),
  })
  .strict();
export type RssImportRequest = z.infer<typeof rssImportRequestSchema>;

/** Ingest states the Configure step can resume in; any other state resumes as `queued`. */
export const RESUMABLE_INGEST_STATUSES = [
  "queued",
  "downloading",
  "normalizing",
  "ready",
  "failed",
] as const;
export type ResumableIngestStatus = (typeof RESUMABLE_INGEST_STATUSES)[number];

/** The draft a returning person's Configure step (Step 2) rehydrates. */
export interface LinkResumeData {
  projectId: string;
  title: string;
  sourceProvider: string | null;
  sourceMediaUrl: string;
  /** The link as pasted; a stored media URL doesn't always say which video it is. */
  sourceInput: string | null;
  languageCode: string | null;
  /** Where the source ends: its probed length once imported, until then the length it declared; null while neither is known. */
  sourceDurationSec: number | null;
  /** The Brand Profile and look the Project froze at Commit; Configure keeps them. */
  brandProfileId: string | null;
  brandTemplateId: string | null;
  ingestStatus: ResumableIngestStatus;
  ingestErrorCode: string | null;
  /** The ingest is a Google Drive Picker import, which can't be retried. */
  ingestFromDrivePicker: boolean;
  contentPack: ContentPack;
  /** The draft's Finishing switch, on or off; null when the import has none. */
  finishing: DraftFinishing | null;
  /** The version the next draft save is made against. */
  draftVersion: number;
  /** Only the person who started the import commits its Finishing. */
  canCommitFinishing: boolean;
  /** Set once the settings are committed but their generation was not started
   * (the start was refused): Configure shows them read-only with Try again. */
  committed: { finishing: FinalizeFinishingOutcome } | null;
}

/** What the committed import does with Finishing, whoever committed it. */
export type FinalizeFinishingOutcome =
  /** It runs once the clips are ready. */
  | "applied"
  /** Someone other than the person who started the import committed it, so it runs without Finishing. */
  | "dropped_not_creator"
  /** The person switched it off for this import. */
  | "skipped"
  /** The import has no Finishing. */
  | "none";

/** A start refused after the settings were committed, as the API's failure body states it. */
export interface FinalizeStartFailure {
  code: string;
  message: string;
  details?: Record<string, unknown>;
  retryAfterSeconds?: number;
}

/**
 * What finalizing Configure answers, on the first call and on every replay:
 * the settings the import committed (which can be another finalizer's), what
 * it does with Finishing, and whether the generation started. `startFailure`
 * is a refusal of the start itself; the settings stay committed and a retry
 * starts them.
 */
export interface FinalizeSetupResult {
  started: boolean;
  ingestStatus: string;
  workflowRunId?: string;
  committed: StoredGenerationDraft;
  finishing: FinalizeFinishingOutcome;
  startFailure?: FinalizeStartFailure;
}

/** A finalize made from an older draft than the server holds (another tab
 * saved since): nothing was committed, and this is the draft to show instead. */
export interface FinalizeStaleDraft {
  stale: true;
  draft: VersionedGenerationDraft;
}

/** What finalizing answers: the committed settings, or the newer draft it was not made from. */
export type FinalizeAnswer = FinalizeSetupResult | FinalizeStaleDraft;

/**
 * `GET /api/ingest/:projectId/resume`. `resume` carries the draft;
 * `open_project` means Configure already finished; `restart` means there is
 * nothing to resume and the person starts a fresh import.
 */
export type LinkResumeResult =
  | { outcome: "resume"; data: LinkResumeData }
  | { outcome: "open_project" }
  | { outcome: "restart" };
