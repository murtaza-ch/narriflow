import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CaptionSceneName } from "@narriflow/validators";
import { exportFrameTimes } from "./frame-grid";
import { type DrawnPiece, covers, pieceCueNumber } from "./handoff";
import type { SceneCue, SceneInput, SceneWord } from "./input";
import { lastSpokenMs } from "./layout";
import { COVER_OPACITY, READABLE_BLUR_EM, READABLE_OPACITY, READABLE_SCALE, carriesWord } from "./readable";
import { buildCaptionScene, drawableCues } from "./registry";
import { type Box, type Piece, type TextPiece, evaluatePiece, pieceBounds } from "./scene";
import { fakeMeasure, sceneInput } from "./test-support";

/**
 * Word readability for tests and the report (`scripts/unreadable-words.ts`): whether each spoken word is on screen (some piece
 * carrying it has opacity > 0.5, at least half its size, not clipped away) on every painted frame of its spoken interval. Test
 * support, not runtime code.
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

/**
 * Hard timing the real fixtures lack (Fable's adversarial inputs): back-to-back cues, each next cue starting on the previous one's
 * end, with `tail` ms between the last spoken word and that end. From t = 0: a three-word cue, a two-word one, a one-word 90 ms
 * cue, a four-word cue whose next cue starts on a key word ("go", 40 ms), a cue of two 30 ms words (under a frame each) and a
 * cue ending on a short word.
 */
export function backToBackCues(tail: number): SceneCue[] {
  const shapes: [string, number, SceneWord["role"]][][] = [
    [["so", 180, "minor"], ["this", 220, "body"], ["works", 420, "hero"]],
    [["really", 300, "body"], ["well", 280, "body"]],
    [["ok", 90, "body"]],
    [["and", 120, "minor"], ["then", 150, "body"], ["everything", 500, "hero"], ["changed", 380, "body"]],
    [["go", 40, "hero"]],
    [["a", 30, "minor"], ["b", 30, "body"]],
    [["finally", 400, "body"], ["done", 100, "body"]],
  ];
  let t = 0;
  return shapes.map((shape, index) => {
    const startMs = t;
    const words = shape.map(([text, duration, role]): SceneWord => {
      const word: SceneWord = { text, startMs: t, endMs: t + duration, role, key: null };
      t += duration;
      return word;
    });
    t += tail;
    return { index, startMs, endMs: t, speaker: 0, language: "en", words };
  });
}

/** One-word cues of a frame or less, back to back from t = 0, then a last word with a tail. */
export function oneFrameCues(): SceneCue[] {
  const spans: [string, number, number, SceneWord["role"]][] = [["a", 0, 30, "body"], ["b", 30, 60, "hero"], ["see", 60, 120, "body"], ["d", 120, 140, "body"], ["end", 140, 500, "body"]];
  return spans.map(([text, startMs, endMs, role], index) => ({
    index,
    startMs,
    endMs: index === spans.length - 1 ? 600 : endMs,
    speaker: 0,
    language: "en",
    words: [{ text, startMs, endMs, role, key: null }],
  }));
}

/** The adversarial inputs the readability and occlusion tests run every template over (each also at 60 fps). */
export function adversarialInputs(): Record<string, SceneCue[]> {
  return { "tail-0": backToBackCues(0), "tail-7": backToBackCues(7), "tail-33": backToBackCues(33), "one-frame": oneFrameCues() };
}

/** Text compared loosely: case, spaces and the digits of a counting number do not matter. */
export const looseText = (text: string): string => text.toLocaleLowerCase().replace(/\s/g, "").replace(/\d/g, "#");

/** An untagged text piece: a spoken word, or part of one. */
export const isWordPiece = (piece: Piece): piece is TextPiece => piece.kind === "text" && piece.element === undefined && !piece.copy && !piece.shade;

export { carriesWord };

/** The cue number a piece's id names (`<scene>:<cue>:…`), or null when it names none. */
const cueNumberOf = pieceCueNumber;

/**
 * Whether a word piece shows at `t`: alive, over the readable floors (`readable.ts`: opacity > 0.5, at least half its size on
 * both axes, not blurred past 0.08 em) and not clipped away entirely (a clip that reveals part of the word, typing or a wipe, still shows it).
 */
export function pieceShows(piece: TextPiece, t: number): boolean {
  if (t < piece.fromMs || t >= piece.toMs) return false;
  const pose = evaluatePiece(piece, t);
  if (!pose.visible || pose.o <= READABLE_OPACITY || Math.abs(pose.sx) < READABLE_SCALE || Math.abs(pose.sy) < READABLE_SCALE) return false;
  if (pose.blur > READABLE_BLUR_EM * piece.sizePx * Math.min(Math.abs(pose.sx), Math.abs(pose.sy))) return false;
  const box = pieceBounds(piece, t, fakeMeasure);
  return box !== null && box.x2 - box.x1 >= 1 && box.y2 - box.y1 >= 1;
}

/**
 * Whether `piece` draws the word `wanted` (`looseText`) at `t`: the whole word, a part or letter of it while it types or pops in,
 * or a phrase holding it as a whole token (Ticker's joined key phrase) that its clip leaves whole. A phrase its clip cuts does
 * not count for its tokens: the clip may show only some of them (`APPLE PENCIL` cut to `APPLE`).
 */
function drawsWordAt(piece: TextPiece, wanted: string, t: number): boolean {
  const text = looseText(piece.text);
  if (text === "") return false;
  if (wanted.includes(text)) return true;
  return piece.text.split(/\s+/).some((token) => looseText(token) === wanted) && clipLeavesWhole(piece, t);
}

/** Whether `piece`'s clip, if any, leaves its whole drawing at `t` (an inverse clip may cut anywhere inside it: never whole). */
function clipLeavesWhole(piece: TextPiece, t: number): boolean {
  if (piece.clip === undefined) return true;
  if (piece.clip.inverse) return false;
  const clipped = pieceBounds(piece, t, fakeMeasure);
  const whole = pieceBounds({ ...piece, clip: undefined }, t, fakeMeasure);
  return clipped !== null && whole !== null && clipped.x1 <= whole.x1 + 0.5 && clipped.y1 <= whole.y1 + 0.5 && clipped.x2 >= whole.x2 - 0.5 && clipped.y2 >= whole.y2 - 0.5;
}

/** Whether `piece` carries `wanted` of cue `cueNumber` on screen at `t`: it draws the word (`drawsWordAt`) and shows (`pieceShows`). */
const carriesAt = (piece: TextPiece, cueNumber: number, wanted: string, t: number): boolean => {
  const cue = cueNumberOf(piece);
  return (cue === null || cue === cueNumber) && pieceShows(piece, t) && drawsWordAt(piece, wanted, t);
};

/** Whether `word` of cue `cueNumber` is readable at `t` in `pieces`: some piece carries it on screen (`carriesAt`). */
export function wordReadableAt(pieces: readonly TextPiece[], cueNumber: number, wordText: string, t: number): boolean {
  const wanted = looseText(wordText);
  return wanted === "" || pieces.some((piece) => carriesAt(piece, cueNumber, wanted, t));
}

export interface UnreadableWord {
  readonly cue: number;
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  /** The painted frames (ms) inside the spoken interval (cut at the cue's end) on which the word was not readable. */
  readonly missingMs: readonly number[];
}

/** The sample times of a spoken interval: the export frames painted inside it. */
export const spokenSamples = (startMs: number, endMs: number, fps?: number): number[] => exportFrameTimes(startMs, endMs, fps);

/**
 * The painted frames on which `word` of `cue` must be readable: its spoken interval cut at the cue's end (a word spoken past its
 * cue's end leaves with the cue, the explicit overrun cut).
 */
export const wordSamples = (word: SceneWord, cue: SceneCue, fps?: number): number[] => spokenSamples(word.startMs, Math.min(word.endMs, cue.endMs), fps);

/** Words of `cues` that are not readable on some painted frame of their spoken interval in `name`'s scene over them. */
export function unreadableWords(name: CaptionSceneName, cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}): UnreadableWord[] {
  const drawn = drawableCues(cues);
  const input = sceneInput(drawn, overrides);
  const pieces = buildCaptionScene(name, input).pieces.filter(carriesWord);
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
      const missingMs = wordSamples(word, cue, input.fps).filter((t) => !wordReadableAt(own, number, word.text, t));
      if (missingMs.length > 0) misses.push({ cue: number, text: word.text, startMs: word.startMs, endMs: word.endMs, missingMs });
    }
  });
  return misses;
}


export interface OccludedWord {
  readonly cue: number;
  readonly text: string;
  /** The first painted frame (ms) of the word's spoken interval on which another cue's piece crossed it. */
  readonly atMs: number;
  /** The id of the piece that crossed it. */
  readonly by: string;
}

/**
 * Words of `cues` that another cue paints over in `name`'s scene: on a painted frame of the word's spoken interval (cut at its
 * cue's end), a piece carrying it shows (`pieceShows`) and a piece of another cue, opacity > 0.3, covers that carrier (`covers`:
 * boxes meet, and it is text or a shape painted above). Any speaker counts, as long as the two cues are spoken one after the
 * other; two cues whose speech overlaps (the later starts before the earlier's last spoken word ends) are two voices at once, which
 * the template keeps apart, not the handoff rule. The handoff rule (`separateCueHandoffs`) keeps every program clear of this.
 */
export function occludedWords(name: CaptionSceneName, cues: readonly SceneCue[], overrides: Partial<SceneInput> = {}): OccludedWord[] {
  const drawn = drawableCues(cues);
  const input = sceneInput(drawn, overrides);
  const pieces = buildCaptionScene(name, input).pieces;
  const order = new Map(pieces.map((piece, index) => [piece, index] as const));
  const drawnAt = (piece: Piece, box: Box): DrawnPiece => ({ box, kind: piece.kind, z: piece.z, order: order.get(piece)! });
  const carriers = pieces.filter(carriesWord);
  // Whether cues `a` and `b` are spoken one after the other: the later starts at or after the earlier's last spoken word.
  const firstWord = drawn.map((cue) => Math.min(...cue.words.map((word) => word.startMs)));
  const lastWord = drawn.map(lastSpokenMs);
  const spokenApart = (a: number, b: number): boolean => (a < b ? firstWord[b]! >= lastWord[a]! : firstWord[a]! >= lastWord[b]!);
  const misses: OccludedWord[] = [];
  drawn.forEach((cue, number) => {
    const own = carriers.filter((piece) => cueNumberOf(piece) === number);
    const others = pieces.filter((piece) => {
      const other = cueNumberOf(piece);
      return piece.kind !== "image" && other !== null && other !== number && other < drawn.length && spokenApart(number, other);
    });
    for (const word of cue.words) {
      const wanted = looseText(word.text);
      if (wanted === "") continue;
      for (const t of wordSamples(word, cue, input.fps)) {
        const shown = own.filter((piece) => carriesAt(piece, number, wanted, t)).flatMap((piece) => {
          const box = pieceBounds(piece, t, fakeMeasure);
          return box ? [drawnAt(piece, box)] : [];
        });
        if (shown.length === 0) continue;
        const hit = others.find((piece) => {
          if (t < piece.fromMs || t >= piece.toMs || evaluatePiece(piece, t).o <= COVER_OPACITY) return false;
          const box = pieceBounds(piece, t, fakeMeasure);
          return box !== null && shown.some((word) => covers(drawnAt(piece, box), word));
        });
        if (hit) {
          misses.push({ cue: number, text: word.text, atMs: t, by: hit.id });
          break;
        }
      }
    }
  });
  return misses;
}
