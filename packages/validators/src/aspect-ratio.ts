import { z } from "zod";

/** Output aspect ratios. A leaf module so layout schemas (imported by
 * studio-edits.ts, which clip.ts imports) can use it without a cycle;
 * clip.ts re-exports it. */
export const clipAspectRatioSchema = z.enum(["9:16", "1:1", "16:9", "4:5"]);
export type ClipAspectRatio = z.infer<typeof clipAspectRatioSchema>;
