import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CaptionSceneName } from "@narriflow/validators";
import { exportFrameTimes } from "./frame-grid";
import type { SceneCue, SceneInput } from "./input";
import { buildCaptionScene, drawableCues } from "./registry";
import { type Piece, type TextPiece, evaluatePiece, pieceBounds } from "./scene";
import { fakeMeasure, sceneInput } from "./test-support";

/**
 * Word readability for tests and the pre-existing-defect report (`scripts/unreadable-words.ts`): whether each spoken word is
 * on screen (opacity > 0.5, at least half its size, not clipped away) on every painted frame of its spoken interval. Test support, not runtime code.
 */

/** The English real-cue fixture (a 44 s helium-balloon clip): long tokens, one-word cues, short cues. */
export function realFixtureCues(language: "en" | "hi" = "en"): SceneCue[] {
  const raw = JSON.parse(readFileSync(join(import.meta.dir, "__fixtures__/helium-real-cues.json"), "utf8")) as Record<string, [number, number, number, number, [string, number, number, string][]][]>;
  return raw[language]!.map(([index, speaker, startMs, endMs, list]) => ({
    index,
    speaker,
    startMs,
    endMs,
    language,
    words: list.map(([text, start, end, role]) => ({ text, startMs: start, endMs: end, role: role === "h" ? "hero" : role === "m" ? "minor" : "body", key: null })),
  }));
}

/** Text compared loosely: case, spaces and the digits of a counting number do not matter. */
export const looseText = (text: string): string => text.toLocaleLowerCase().replace(/\s/g, "").replace(/\d/g, "#");

/** An untagged text piece: a spoken word, or part of one. */
export const isWordPiece = (piece: Piece): piece is TextPiece => piece.kind === "text" && piece.element === undefined && !piece.copy && !piece.shade;

const MIN_OPACITY = 0.5;
const MIN_SCALE = 0.5;

/** The cue number a piece's id names (`<scene>:<cue>:…`), or null when it names none. */
const cueNumberOf = (piece: Piece): number | null => {
  const part = piece.id.split(":")[1];
  return part !== undefined && /^\d+$/.test(part) ? Number(part) : null;
};

/**
 * Whether a word piece shows at `t`: alive, opacity > 0.5, at least half its size on both axes and not clipped away entirely (a
 * clip that reveals part of the word, typing or a wipe, still shows it).
 */
export function pieceShows(piece: TextPiece, t: number): boolean {
  if (t < piece.fromMs || t >= piece.toMs) return false;
  const pose = evaluatePiece(piece, t);
  if (!pose.visible || pose.o <= MIN_OPACITY || Math.abs(pose.sx) < MIN_SCALE || Math.abs(pose.sy) < MIN_SCALE) return false;
  const box = pieceBounds(piece, t, fakeMeasure);
  return box !== null && box.x2 - box.x1 >= 1 && box.y2 - box.y1 >= 1;
}

/**
 * Whether `word` of cue `cueNumber` is readable at `t` in `pieces`: some piece drawing it (the whole word, or a letter or part of
 * it while it types or pops in) shows (`pieceShows`).
 */
export function wordReadableAt(pieces: readonly TextPiece[], cueNumber: number, wordText: string, t: number): boolean {
  const wanted = looseText(wordText);
  if (wanted === "") return true;
  return pieces.some((piece) => {
    const cue = cueNumberOf(piece);
    if (cue !== null && cue !== cueNumber) return false;
    const text = looseText(piece.text);
    return text !== "" && wanted.includes(text) && pieceShows(piece, t);
  });
}

export interface UnreadableWord {
  readonly cue: number;
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  /** The painted frames (ms) inside the spoken interval on which the word was not readable. */
  readonly missingMs: readonly number[];
}

/** The sample times of a spoken interval: the export frames (30 fps) painted inside it. */
export const spokenSamples = (startMs: number, endMs: number): number[] => exportFrameTimes(startMs, endMs);

/** Words of `cues` that are not readable on some painted frame of their spoken interval in `name`'s scene over them. */
export function unreadableWords(name: CaptionSceneName, cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}): UnreadableWord[] {
  const drawn = drawableCues(cues);
  const pieces = buildCaptionScene(name, sceneInput(drawn, overrides)).pieces.filter(isWordPiece);
  const byCue = new Map<number, TextPiece[]>();
  for (const piece of pieces) {
    const cue = cueNumberOf(piece) ?? -1;
    byCue.set(cue, [...(byCue.get(cue) ?? []), piece]);
  }
  const unnumbered = byCue.get(-1) ?? [];
  const misses: UnreadableWord[] = [];
  drawn.forEach((cue, number) => {
    const own = [...(byCue.get(number) ?? []), ...unnumbered];
    for (const word of cue.words) {
      const missingMs = spokenSamples(word.startMs, word.endMs).filter((t) => !wordReadableAt(own, number, word.text, t));
      if (missingMs.length > 0) misses.push({ cue: number, text: word.text, startMs: word.startMs, endMs: word.endMs, missingMs });
    }
  });
  return misses;
}
