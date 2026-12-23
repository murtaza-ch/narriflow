import { words } from "./words";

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

export function failureName(kind: string, code: string): { stage: string; cause: string } {
  const name = kind.slice(kind.indexOf(":") + 1);
  // Every execution lease belongs to an executor, every `ingest_` code to an
  // import, and a `render_` code under Render repeats the stage.
  const repeated = new RegExp(`^(executor|ingest|${name})_`, "i");
  return {
    stage: KINDS[name] ?? words(name),
    cause: code === "unknown" ? "Unknown cause" : words(code.replace(repeated, "")),
  };
}
