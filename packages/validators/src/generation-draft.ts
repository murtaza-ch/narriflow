import { z } from "zod";
import { type ContentPack, contentPackInputSchema, parseStoredContentPack } from "./content-pack";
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
    contentPack: contentPackInputSchema,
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
 * import's pack. While the pack is a draft it holds the draft version, the
 * language and the Finishing switch, so the pack row is the whole draft and
 * one read returns a consistent one. The commit keeps what it committed, so
 * every finalize can say what the import does with Finishing.
 */
export const configureDraftRecordSchema = z
  .object({
    version: z.number().int().min(0),
    /** As a Project stores it: null means detect the language. */
    languageCode: z.string().min(1).nullable(),
    finishing: draftFinishingSchema.nullable(),
  })
  .strict();
export type ConfigureDraftRecord = z.infer<typeof configureDraftRecordSchema>;

/** A Configure draft as the server holds it: the settings and the version the next save is made against. */
export type VersionedGenerationDraft = StoredGenerationDraft & { version: number };

/** The settings a generation starts with: the Content Pack and the language as a Project stores it. */
export type GenerationContentStart = { contentPack: ContentPack; languageCode: string | null };

/**
 * What a stored Content Pack row starts with: its settings and the language it
 * runs in. Configure's pack keeps its own language (null detects it); any
 * other pack runs in the Project's.
 */
export function storedPackStart(pack: { configureDraft?: unknown }, projectLanguageCode: string | null): GenerationContentStart {
  const record = configureDraftRecordSchema.safeParse(pack.configureDraft);
  return { contentPack: parseStoredContentPack(pack), languageCode: record.success ? record.data.languageCode : projectLanguageCode };
}
