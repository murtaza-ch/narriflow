/** Failure codes in words: "Clip selection · Lease expired". The raw pair stays on hover. */

/** `kind` as `platform-metrics.ts` names failures: `render`, `workflow:<stage>`, `execution:<function>`. */
const KINDS: Readonly<Record<string, string>> = {
  render: "Render",
  publish: "Publishing",
  dub: "Dubbing",
  upload_finalize: "Upload",
  link_import: "Link import",
  rss_import: "RSS import",
  drive_import: "Drive import",
  zoom_import: "Zoom import",
  stt: "Transcription",
  moment_detection: "Moment detection",
  clip_selection_window: "Clip selection",
  clip_rendering: "Clip rendering",
  dubbing: "Dubbing",
  export_bundle: "Export bundle",
};

const ACRONYMS: Readonly<Record<string, string>> = {
  api: "API",
  id: "ID",
  mcp: "MCP",
  rss: "RSS",
  url: "URL",
  r2: "R2",
  youtube: "YouTube",
  tiktok: "TikTok",
  linkedin: "LinkedIn",
  modal: "Modal",
  ffmpeg: "FFmpeg",
};

/** `executor_lease_expired` as "Executor lease expired". */
function words(code: string): string {
  const parts = code.toLowerCase().split(/[_\s-]+/).filter(Boolean);
  return parts
    .map((part, index) => ACRONYMS[part] ?? (index === 0 ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(" ");
}

export function failureName(kind: string, code: string): { stage: string; cause: string } {
  const name = kind.slice(kind.indexOf(":") + 1);
  // Every execution lease belongs to an executor, and a `render_` code under
  // Render repeats the stage.
  const repeated = new RegExp(`^(executor|${name})_`, "i");
  return {
    stage: KINDS[name] ?? words(name),
    cause: code === "unknown" ? "Unknown cause" : words(code.replace(repeated, "")),
  };
}
