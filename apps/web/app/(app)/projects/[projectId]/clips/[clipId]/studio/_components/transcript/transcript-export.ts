import { deriveCaptionCues, formatSubtitles } from "@narriflow/composition-plan";
import type { EditorDocument } from "@narriflow/validators";
import { PARAGRAPH_PAUSE_SEC } from "../subtitle-lines";

// The transcript header's Copy and Download. Text is the clip's edited captions as prose; SRT and
// WebVTT are the export's own subtitle files (edited time, inserted scenes, censor masks).

export type TranscriptFileFormat = "txt" | "srt" | "vtt";

export const TRANSCRIPT_FILE_TYPES: Record<TranscriptFileFormat, string> = {
  txt: "text/plain;charset=utf-8",
  srt: "application/x-subrip;charset=utf-8",
  vtt: "text/vtt;charset=utf-8",
};

interface TimedText {
  readonly text: string;
  /** Composition seconds. */
  readonly startSec: number;
  readonly endSec: number;
}

/**
 * The source utterances (`sourceUtterances`, each spoken word once) as prose: joined with a space,
 * a blank line where the pause before one is at least `PARAGRAPH_PAUSE_SEC`.
 */
export function transcriptPlainText(rows: readonly TimedText[]): string {
  const paragraphs: string[][] = [];
  let previousEnd: number | null = null;
  for (const row of rows) {
    const text = row.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (previousEnd === null || row.startSec - previousEnd >= PARAGRAPH_PAUSE_SEC) paragraphs.push([]);
    paragraphs.at(-1)!.push(text);
    previousEnd = row.endSec;
  }
  return paragraphs.map((words) => words.join(" ")).join("\n\n");
}

/** A downloaded file's contents. Subtitles are written even when the captions are hidden on the video. */
export function transcriptFileText(document: EditorDocument, rows: readonly TimedText[], format: TranscriptFileFormat, language: string | null): string {
  if (format === "txt") return `${transcriptPlainText(rows)}\n`;
  return formatSubtitles(deriveCaptionCues(document, { ignoreVisibility: true, language }), format);
}

const NAME_LIMIT = 80;

/** `<clip title, slugged>.<ext>`: letters and digits of any script kept, everything else one dash. */
export function transcriptFileName(title: string | null, format: TranscriptFileFormat): string {
  const slug = (title ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, NAME_LIMIT)
    .replace(/-+$/, "");
  return `${slug || "clip-transcript"}.${format}`;
}
