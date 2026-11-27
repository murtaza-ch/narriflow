import { z } from "zod";
import { contentPackSchema } from "./content-pack";
import { finishingSettingsSchema } from "./finishing";
import { sourceLanguageInputSchema } from "./language";

/**
 * A link or Drive import's Finishing while its settings are a draft (Configure).
 * `on` runs the settings once the clips are ready; `off` is the person skipping
 * it for this import, kept so a reload shows the switch and can turn it back on.
 * No Finishing at all (the Recipe had none) is null, never one of these.
 */
export const draftFinishingSchema = z
  .object({
    state: z.enum(["on", "off"]),
    settings: finishingSettingsSchema,
    /** The applied Recipe the settings came from; null for a starter. */
    recipe: z.object({ id: z.string().uuid(), revision: z.number().int().positive() }).strict().nullable(),
    /** The Recipe sends review rounds, which only Autopilot does: this import stops ready to review. */
    reviewRoundsOnlyInAutopilot: z.boolean(),
  })
  .strict();
export type DraftFinishing = z.infer<typeof draftFinishingSchema>;

/** Configure's settings: the Content Pack, the language, and the Finishing switch. */
export const generationDraftSchema = z
  .object({
    contentPack: contentPackSchema,
    languageCode: sourceLanguageInputSchema,
    finishing: draftFinishingSchema.nullable(),
  })
  .strict();
export type GenerationDraft = z.infer<typeof generationDraftSchema>;
export type GenerationDraftInput = z.input<typeof generationDraftSchema>;
/** A draft as a Project stores it: the language is the stored code, or null to detect it. */
export type StoredGenerationDraft = Omit<GenerationDraft, "languageCode"> & { languageCode: string | null };

/** The version Commit writes the first draft with. Every accepted draft save bumps it. */
export const FIRST_CONFIGURE_DRAFT_VERSION = 1;

/**
 * `ContentPack.configureDraft`: Configure's own record on a link or Drive
 * import's pack. While the pack is a draft it holds the draft version and the
 * Finishing switch; the commit keeps what it committed, so every finalize can
 * say what the import does with Finishing.
 */
export const configureDraftRecordSchema = z
  .object({
    version: z.number().int().min(0),
    finishing: draftFinishingSchema.nullable(),
  })
  .strict();
export type ConfigureDraftRecord = z.infer<typeof configureDraftRecordSchema>;
