/**
 * Clean up's sample: one clip's timeline in source seconds. Four utterances (the video track's scene blocks), two
 * silences between them and three filler words. Every number the scene prints comes from here, so the transport's
 * drop always equals what was cut: 19.00 s, 2 silences take 2.4 s (16.60 s), 3 filler words take 2.2 s (14.40 s).
 */

export type CleanWord = { text: string; start: number; end: number; filler?: boolean };

export type CleanScene = { start: number; end: number };

export type CleanChip = { text: string; start: number; end: number; filler: boolean };

export type Cut = { start: number; end: number };

/** Lays `phrase` out over [start, end], each word weighted by its length. */
function lay(phrase: string, start: number, end: number): CleanWord[] {
  const words = phrase.split(" ");
  const weights = words.map((word) => 2 + word.length);
  const total = weights.reduce((a, b) => a + b, 0);
  let at = start;
  return words.map((text, index) => {
    const length = ((end - start) * (weights[index] ?? 0)) / total;
    const word = { text, start: round(at), end: round(at + length) };
    at += length;
    return word;
  });
}

const round = (value: number) => Math.round(value * 1000) / 1000;

const filler = (text: string, start: number, end: number): CleanWord => ({ text, start, end, filler: true });

export const CLEAN_TOTAL = 19;

export const CLEAN_SCENES: readonly CleanScene[] = [
  { start: 0, end: 3.4 },
  { start: 4.8, end: 9.2 },
  { start: 9.2, end: 13.2 },
  { start: 14.2, end: 19 },
];

export const SILENCES: readonly Cut[] = [
  { start: 3.4, end: 4.8 },
  { start: 13.2, end: 14.2 },
];

/** The caption lane: one chip per phrase, a filler word on its own chip. */
export const CLEAN_CHIPS: readonly CleanChip[] = [
  { text: "We had one month of money left.", start: 0.1, end: 3.3, filler: false },
  { text: "Um,", start: 4.85, end: 5.45, filler: true },
  { text: "so I sent one email to a brand I loved.", start: 5.5, end: 9.1, filler: false },
  { text: "They wrote back that night.", start: 9.25, end: 11, filler: false },
  { text: "Like,", start: 11.05, end: 11.65, filler: true },
  { text: "they wanted a series.", start: 11.7, end: 13.1, filler: false },
  { text: "That one email bought us another year.", start: 14.25, end: 16.65, filler: false },
  { text: "You know,", start: 16.7, end: 17.7, filler: true },
  { text: "I still have it.", start: 17.75, end: 18.9, filler: false },
];

export const CLEAN_WORDS: readonly CleanWord[] = CLEAN_CHIPS.flatMap((chip) => {
  if (!chip.filler) return lay(chip.text, chip.start, chip.end);
  const parts = chip.text.split(" ");
  if (parts.length === 1) return [filler(chip.text, chip.start, chip.end)];
  const mid = round(chip.start + (chip.end - chip.start) * 0.4);
  return [filler(parts[0] ?? "", chip.start, mid), filler(parts.slice(1).join(" "), mid, chip.end)];
});

export const FILLERS: readonly Cut[] = CLEAN_CHIPS.filter((chip) => chip.filler).map((chip) => ({ start: chip.start, end: chip.end }));

const sum = (cuts: readonly Cut[]) => round(cuts.reduce((total, cut) => total + cut.end - cut.start, 0));

export const SILENCE_SEC = sum(SILENCES);
export const FILLER_SEC = sum(FILLERS);

/** AI-picked emojis: the word they sit by and Narriflow's own design for it. */
export const CLEAN_EMOJIS: readonly { word: number; id: string }[] = (() => {
  const picks: Record<string, string> = { money: "money-bag", email: "e-mail", series: "clapper" };
  const out: { word: number; id: string }[] = [];
  CLEAN_WORDS.forEach((word, index) => {
    const id = picks[word.text.toLowerCase().replace(/[^a-z]/g, "")];
    if (id) out.push({ word: index, id });
  });
  return out;
})();

export const EMOJI_IDS = [...new Set(CLEAN_EMOJIS.map((emoji) => emoji.id))];

/** How long an emoji stays up after its word starts, seconds (the sticker is held, then yields). */
export const EMOJI_HOLD = 1.6;

export type Squeeze = { silences: number; fillers: number };

/**
 * Source time to edited time, with each cut group shrunk by its squeeze (0 kept, 1 removed): what every element on
 * the timeline is positioned by, so a cut closes as the squeeze animates.
 */
export function editedAt(t: number, squeeze: Squeeze): number {
  let out = t;
  for (const cut of SILENCES) out -= overlap(cut, t) * squeeze.silences;
  for (const cut of FILLERS) out -= overlap(cut, t) * squeeze.fillers;
  return out;
}

function overlap(cut: Cut, t: number): number {
  return Math.max(0, Math.min(t, cut.end) - cut.start);
}

/** The cut that contains source time `t` among the applied groups, if any (playback skips it). */
export function cutAt(t: number, applied: { silences: boolean; fillers: boolean }): Cut | null {
  if (applied.silences) for (const cut of SILENCES) if (t >= cut.start && t < cut.end) return cut;
  if (applied.fillers) for (const cut of FILLERS) if (t >= cut.start && t < cut.end) return cut;
  return null;
}

/** Edited time back to source time (the inverse of `editedAt` for a settled squeeze of 0 or 1). */
export function sourceAt(edited: number, applied: { silences: boolean; fillers: boolean }): number {
  const squeeze = { silences: applied.silences ? 1 : 0, fillers: applied.fillers ? 1 : 0 };
  let lo = 0;
  let hi = CLEAN_TOTAL;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (editedAt(mid, squeeze) < edited) lo = mid;
    else hi = mid;
  }
  const t = hi;
  const cut = cutAt(t, applied);
  return cut ? cut.end : t;
}
