/** Codes and states as words. The raw code stays in Technical details. */
import { SOCIAL_PLATFORM_LABELS } from "@narriflow/validators";
import { words } from "../../lib/words";

/** Where the code's own words would not say it. */
const CAUSES: Readonly<Record<string, string>> = {
  ffmpeg_exit_nonzero: "FFmpeg failed",
  source_object_missing: "Source file missing",
  source_media_invalid: "Source file unreadable",
  ingest_max_duration_exceeded: "Video over the plan's length limit",
  source_audio_video_mismatch: "Sound and picture lengths differ",
  token_expired: "Account sign-in expired",
  unreadable_error: "Unreadable error",
};

export function causeWords(code: string): string {
  // Every import error is an ingest error and every lease an executor's.
  return CAUSES[code] ?? words(code.replace(/^(executor|ingest)_/, ""));
}

const TYPE_LABELS: Readonly<Record<string, string>> = {
  upload_finalize: "Upload",
  link_import: "Link",
  rss_import: "RSS",
  drive_import: "Google Drive",
  zoom_import: "Zoom",
  stt: "Transcription",
  moment_detection: "Moment detection",
  clip_rendering: "Clip rendering",
  dubbing: "Dubbing",
  export_bundle: "Export bundle",
  unknown: "Unknown",
  ...SOCIAL_PLATFORM_LABELS,
};

/** An import's job type, a run's stage or a post's platform. Resolutions read as they are. */
export const typeLabel = (type: string): string => TYPE_LABELS[type] ?? type;

/** The step an executor ran, from its function name. */
const STEPS: Readonly<Record<string, string>> = {
  stt: "Transcription",
  clip_selection_window: "Clip selection",
  render_group: "Render",
  dub_mix: "Dub mix",
  publication: "Publishing",
};

export const stepLabel = (name: string): string => STEPS[name] ?? (/^[a-z0-9_]+$/.test(name) ? words(name) : name);
