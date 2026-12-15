import { z } from "zod";
import { contentPackInputSchema } from "./content-pack";
import { sourceLanguageCodeSchema } from "./language";

export const generateProjectRequestSchema = z.object({
  contentPack: contentPackInputSchema,
  forceRegenerate: z.boolean().default(false),
  languageCode: sourceLanguageCodeSchema.default(null),
});

export type GenerateProjectInput = z.infer<typeof generateProjectRequestSchema>;
