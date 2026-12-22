import { type ClipExportOutputReason, type ClipExportResolution, MAX_4K_CLIP_SECONDS } from "@narriflow/validators";

/** Why 4K is off for a clip, in the words under the resolution choices. */
export const EXPORT_4K_REFUSAL_COPY = {
  source_resolution: "4K needs a source video in 4K.",
  clip_length: `4K works for clips up to ${MAX_4K_CLIP_SECONDS / 60} minutes.`,
} as const satisfies Partial<Record<ClipExportOutputReason, string>>;

/** What to tell a person whose export was accepted at another resolution than they chose, or null when it was not. */
export function deliveredResolutionNotice(output: {
  requested: { resolution: ClipExportResolution };
  granted: { resolution: ClipExportResolution };
  reason: ClipExportOutputReason | null;
}): { title: string; description: string } | null {
  if (output.granted.resolution === output.requested.resolution) return null;
  return {
    title: `Exporting in ${output.granted.resolution}`,
    description: output.reason === "source_resolution" || output.reason === "clip_length"
      ? EXPORT_4K_REFUSAL_COPY[output.reason]
      : `Your plan exports up to ${output.granted.resolution}.`,
  };
}
