/**
 * Pure data for the Studio demo: caption rows (the cues, one row per caption as in the
 * Studio's Sentence view), the one misheard word the script fixes, the Title layer and the
 * Music Block, and the four chapter states. No React, no DOM.
 */
import type { CaptionCue, ExportFacts } from "../types";

/** The Studio's rail, in its order and with its names (`tool-sidebar.tsx` `TOOLS`). */
export type ToolId = "ai" | "captions" | "brand" | "broll" | "motion" | "text" | "graphics" | "music" | "layout" | "scenes";

export const TOOLS: readonly { id: ToolId; label: string; railLabel: string }[] = [
  { id: "ai", label: "AI tools", railLabel: "AI tools" },
  { id: "captions", label: "Captions", railLabel: "Captions" },
  { id: "brand", label: "Brand template", railLabel: "Brand" },
  { id: "broll", label: "B-Roll", railLabel: "B-Roll" },
  { id: "motion", label: "Transitions", railLabel: "Transitions" },
  { id: "text", label: "Text", railLabel: "Text" },
  { id: "graphics", label: "Motion graphics", railLabel: "Graphics" },
  { id: "music", label: "Music", railLabel: "Music" },
  { id: "layout", label: "Layout", railLabel: "Layout" },
  { id: "scenes", label: "Scenes", railLabel: "Scenes" },
];

/** A caption preset the demo's Captions panel offers: a modern preset with its rendered card still. */
export type StudioPreset = { id: string; name: string; group: string; poster: string };

/** Chapters, in script order. */
export const CHAPTERS = ["Play", "Fix a word", "Title", "Music"] as const;
export type Chapter = 0 | 1 | 2 | 3;

/** One line per chapter, shown under the steps: what that chapter of the script does. */
export const CHAPTER_LINES = [
  "Watch the clip with its captions, as it will export.",
  "Type over any caption. The video updates as you type.",
  "Add a title and type your own. It shows for the clip's first five seconds.",
  "Drag the music to where it should start. Here it comes in as the title ends.",
] as const satisfies readonly string[];

/**
 * The transcript as first transcribed: one word misheard ("show" as "shoe"), which
 * chapter 2 corrects. The sample's own words are the corrected text.
 */
export const MISHEARD = { word: "show", heard: "shoe" } as const;

/** The title the script types over the clip's own title (Text panel, "Add a title"). */
export const TYPED_TITLE = "We almost quit in year one";

/** The built-in title settings (`DEFAULT_BRAND_TITLE`): starts at 0, lasts 5 s. */
export const TITLE_START_MS = 0;
export const TITLE_END_MS = 5000;

/** The Music Block: 30 s long; the script moves its start from 0:00 to the title's end. */
export const MUSIC_LEN_MS = 30000;
export const MUSIC_MOVED_START_MS = TITLE_END_MS;
/** "Earlier" / "Later" and arrow-key step. */
export const MUSIC_STEP_MS = 500;

/** Timeline zoom levels in px per second; the middle one is the default. */
export const ZOOMS = [84, 124, 180] as const;

/** Media time the reduced-motion (and server) frame rests on: inside the title and a caption. */
export const REST_MS = 1800;

export type Edits = {
  /** One text per caption row (cue), as the visitor or script left it. */
  rows: readonly string[];
  /** The Title layer's words, or null before "Add a title". */
  title: string | null;
  musicStartMs: number;
  /** Caption preset id (`CAPTION_PRESETS`) the preview draws. */
  presetId: string;
};

/** Where the misheard word sits: cue index and word index inside it, or null if the sample changed. */
export function findMisheard(cues: readonly CaptionCue[]): { row: number; word: number } | null {
  for (let row = 0; row < cues.length; row++) {
    const word = cues[row]!.words.findIndex((w) => w.text.replace(/[^\p{L}]/gu, "").toLowerCase() === MISHEARD.word);
    if (word >= 0) return { row, word };
  }
  return null;
}

/** Row texts with the misheard word in place (chapter 1). */
export function heardRows(cues: readonly CaptionCue[]): string[] {
  const at = findMisheard(cues);
  return cues.map((cue, row) =>
    row === at?.row ? cue.words.map((w, i) => (i === at.word ? w.text.replace(MISHEARD.word, MISHEARD.heard) : w.text)).join(" ") : cue.text,
  );
}

/** Row texts as the sample speaks them (after the fix). */
export function spokenRows(cues: readonly CaptionCue[]): string[] {
  return cues.map((cue) => cue.text);
}

/**
 * The cues the preview and the word chips draw: a row whose text changed keeps its cue's
 * span; with the same word count each word keeps its timing, otherwise the span is shared
 * out by word length.
 */
export function editedCues(cues: readonly CaptionCue[], rows: readonly string[]): CaptionCue[] {
  return cues.map((cue, i) => {
    const text = rows[i] ?? cue.text;
    if (text === cue.text) return cue;
    const words = text.split(/\s+/).filter(Boolean);
    if (words.length === 0) return { ...cue, text: "", words: [] };
    if (words.length === cue.words.length) {
      return { ...cue, text: words.join(" "), words: cue.words.map((w, j) => ({ ...w, text: words[j]! })) };
    }
    const weights = words.map((w) => 1 + w.length * 0.15);
    const total = weights.reduce((a, b) => a + b, 0);
    const span = cue.endMs - cue.startMs;
    let at = cue.startMs;
    return {
      ...cue,
      text: words.join(" "),
      words: words.map((w, j) => {
        const slot = (weights[j]! / total) * span;
        const word = { text: w, startMs: Math.round(at), endMs: Math.round(at + slot * 0.9) };
        at += slot;
        return word;
      }),
    };
  });
}

/** Index of the row that has most recently started at `ms` (the Studio keeps a row lit between captions). */
export function activeRowIndex(cues: readonly CaptionCue[], ms: number): number {
  let index = -1;
  for (let i = 0; i < cues.length; i++) {
    if (cues[i]!.startMs <= ms) index = i;
    else break;
  }
  return index;
}

/** `00:mm:ss.cc`, the Studio's caption row and timeline time (`formatCaptionTime`). */
export function formatCaptionTime(ms: number): string {
  const hundredths = Math.max(0, Math.round(ms / 10));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(hundredths / 6000))}:${pad(Math.floor(hundredths / 100) % 60)}.${pad(hundredths % 100)}`;
}

/** `0:05.0`, block positions in the Music panel and announcements. */
export function formatSeconds(ms: number): string {
  const tenths = Math.max(0, Math.round(ms / 100));
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, "0")}.${tenths % 10}`;
}

/** "720p with watermark on Free · 1080p, no watermark on Creator and up", from the catalog. */
export function exportLine(facts: ExportFacts): string {
  const { free, paid } = facts;
  return `${free.resolution} ${free.watermark ? "with watermark" : "without watermark"} on ${free.planName} · ${paid.resolution}, ${paid.watermark ? "with watermark" : "no watermark"} on ${paid.planName} and up`;
}

/** The edits in place once chapter `chapter` has run (each chapter keeps the earlier ones). */
export function chapterEdits(chapter: Chapter, cues: readonly CaptionCue[], presetId: string): Edits {
  return {
    rows: chapter >= 1 ? spokenRows(cues) : heardRows(cues),
    title: chapter >= 2 ? TYPED_TITLE : null,
    musicStartMs: chapter >= 3 ? MUSIC_MOVED_START_MS : 0,
    presetId,
  };
}

/** Where a chapter chip puts the playhead: just before the moment that chapter changed. */
export function chapterSeekMs(chapter: Chapter, cues: readonly CaptionCue[]): number {
  if (chapter === 1) {
    const at = findMisheard(cues);
    return at ? cues[at.row]!.startMs : 0;
  }
  if (chapter === 2) return 1500;
  if (chapter === 3) return MUSIC_MOVED_START_MS - 1500;
  return 0;
}
