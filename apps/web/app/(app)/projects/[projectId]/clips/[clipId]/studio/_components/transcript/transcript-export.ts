import { deriveCaptionCues, formatSubtitles } from "@narriflow/composition-plan";
import { joinTranscriptWords, type EditorDocument, type TranscriptUtterance } from "@narriflow/validators";
import { PARAGRAPH_PAUSE_SEC } from "../subtitle-lines";
import type { SourceRow } from "./transcript-source";

// The transcript header's Copy and Download. Text is the clip's edited captions as prose; SRT and
// WebVTT are the export's own subtitle files (edited time, inserted scenes, censor masks).

export type TranscriptFileFormat = "txt" | "srt" | "vtt";

export const TRANSCRIPT_FILE_TYPES: Record<TranscriptFileFormat, string> = {
  txt: "text/plain;charset=utf-8",
  srt: "application/x-subrip;charset=utf-8",
  vtt: "text/vtt;charset=utf-8",
};

/**
 * The caption rows as prose, for Copy and the .txt file: each source word once, in source order
 * (a scene cut inside a word shows it on two rows), with a blank line where the gap between two
 * captions is at least `PARAGRAPH_PAUSE_SEC` and they show no word in common. No timestamps.
 */
export function transcriptPlainText(slice: readonly TranscriptUtterance[], rows: readonly SourceRow[]): string {
  const paragraphs: { utterance: number; words: number[] }[][] = [];
  const seen = new Set<string>();
  const idsOf = ({ source }: SourceRow) => (source.words.length === 0 ? [`${source.utterance}`] : source.words.map((at) => `${source.utterance}:${at}`));
  let previous: SourceRow | null = null;
  for (const row of rows) {
    if (!slice[row.source.utterance]) continue;
    const ids = idsOf(row);
    const shares = previous !== null && idsOf(previous).some((id) => ids.includes(id));
    if (!previous || (!shares && row.startSec - previous.endSec >= PARAGRAPH_PAUSE_SEC)) paragraphs.push([]);
    previous = row;
    const paragraph = paragraphs.at(-1)!;
    row.source.words.forEach((at, position) => {
      const id = ids[position]!;
      if (seen.has(id)) return;
      seen.add(id);
      const piece = paragraph.at(-1);
      if (piece?.utterance === row.source.utterance && piece.words.length > 0) piece.words.push(at);
      else paragraph.push({ utterance: row.source.utterance, words: [at] });
    });
    if (row.source.words.length === 0 && !seen.has(ids[0]!)) {
      seen.add(ids[0]!);
      paragraph.push({ utterance: row.source.utterance, words: [] });
    }
  }
  return paragraphs
    .map((pieces) =>
      pieces
        .map(({ utterance, words }) => {
          const line = slice[utterance]!;
          return (words.length === 0 ? line.text : joinTranscriptWords(words.map((at) => line.words[at]!))).replace(/\s+/g, " ").trim();
        })
        .filter((text) => text !== "")
        .join(" "),
    )
    .filter((text) => text !== "")
    .join("\n\n");
}

/** A downloaded file's contents. Subtitles are written even when the captions are hidden on the video. */
export function transcriptFileText(document: EditorDocument, rows: readonly SourceRow[], format: TranscriptFileFormat, language: string | null): string {
  if (format === "txt") return `${transcriptPlainText(document.transcriptSlice, rows)}\n`;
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
