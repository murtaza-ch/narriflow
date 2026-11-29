import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deriveCaptionCues, formatSubtitles, MIN_CAPTION_CUE_SEC } from "@narriflow/composition-plan";
import {
  applyEditorAction,
  applyWithHistory,
  buildClipCutPlan,
  captionPresetSchema,
  createEditorHistory,
  editorDocumentSchema,
  joinTranscriptWords,
  normalizeDeletedRanges,
  sourceRangeToEdited,
  sourceToEdited,
  sourceWordToEdited,
  studioEditsSchema,
  undoEditor,
  type EditorDocument,
  type TranscriptUtterance,
} from "@narriflow/validators";
import { PARAGRAPH_PAUSE_SEC } from "../subtitle-lines";
import { captionRowCommandActions, type CaptionRowCommand } from "../subtitle-row-commands";
import { transcriptFileText, transcriptPlainText } from "./transcript-export";
import { captionRows, type CaptionRowModel } from "./transcript-rows";
import { normalizeSearchQuery, searchMatches, searchOccurrences } from "./transcript-search";
import { occurrenceSpans, sourceSpanEdits, sourceUtterances } from "./transcript-source";

// Seeded random documents through Replace All, Apply and row edits, checked against the invariants
// these, the rows, Copy, .txt, SRT and VTT promise. A failure names its seed: `invariantFailures(seed)` replays it.
//
// A wider sweep, not committed: TRANSCRIPT_INVARIANT_DOCUMENTS=20000 bun test <this file>

const DOCUMENTS = Number(process.env.TRANSCRIPT_INVARIANT_DOCUMENTS ?? 400);
const FIRST_SEED = 20261128;
/**
 * Seeds a sweep once failed, kept in every run: 20265766, 20274784, 20279935 and 20280244 lost a tied
 * word at the clip end; 20261615 and 20261785 edited the wrong one of two tied words (a row edit by Word Key).
 */
const FOUND_SEEDS = [20264208, 20270585, 20265766, 20274784, 20279935, 20280244, 20261615, 20261785];
/**
 * Seeds beyond the first DOCUMENTS that failed on 58581225e: a tied turn shorter than a burn-in tick
 * was never painted, or starts 1 ms apart shared one cue.
 */
const TICK_SEEDS = [
  20261719, 20262633, 20262683, 20262730, 20262743, 20262849, 20263216, 20263484, 20264231, 20264322,
  20264546, 20264622, 20264650, 20264864, 20264879, 20265838, 20265963, 20266080, 20266270, 20266355,
  20267505, 20267597, 20267636, 20268292, 20268374, 20268887, 20268968, 20269038, 20270467, 20270494,
  20270746, 20270758, 20271068, 20271209, 20271318, 20271393, 20271604, 20272142, 20272899, 20273029,
  20273851, 20273989, 20274898, 20275359, 20275572, 20275869, 20276111, 20276709, 20277134, 20277815,
  20277899, 20277900, 20278279, 20278294, 20278319, 20278648, 20278711, 20278746, 20278791, 20278893,
  20279070, 20279775, 20279808, 20279830, 20279935, 20280604, 20280606
];
/**
 * Seeds that failed on b7548b727, where a cue under MIN_CAPTION_CUE_SEC was never painted (19,218 of
 * the first 100,000, 71 of them in the first DOCUMENTS): 20329176, whose edit left a 1 ms word that
 * no row showed, and ten spread across the rest.
 */
const SHORT_CUE_SEEDS = [20329176, 20261542, 20271315, 20281149, 20291173, 20301254, 20311199, 20321164, 20331076, 20340773, 20350724];
/**
 * Seeds that failed on 47fe51a53 once the generator made cuts (4,130 of the first 20,000, 94 of them in
 * the first DOCUMENTS): a word shown across a cut or a scene it ends before, joined across one, or
 * lost after a cut's joint. Twenty spread across the rest.
 */
const CUT_SEEDS = [
  20261545, 20262527, 20263545, 20264463, 20265484, 20266471, 20267412, 20268389, 20269397, 20270339,
  20271338, 20272317, 20273386, 20274357, 20275261, 20276329, 20277321, 20278256, 20279190, 20280045
];

/**
 * The two conflicts the harness exempts: a boxed word, one that starts where two hard boundaries (scenes,
 * cuts' joints, the clip's start and end) are less than MIN_CAPTION_CUE_SEC apart, so no cue can last
 * that long on its side; and a squeezed word, one with no free time (every row showing it sits between
 * neighbouring captions and hard boundaries less than MIN_CAPTION_CUE_SEC apart), where every join
 * would carry a word across a scene or a cut, or another speaker's caption takes over. Such a word need
 * not reach a lasting row or paint a frame, only when the cue model
 * before this one (0c9b3b540) failed it on the same document too: each exempted word of each document
 * state of the first 100,000 seeds and the pinned ones (`sweepRuns`), `${seed}.${state}` (after the
 * seed, its mode's suffix, `MODE_SUFFIX`; state 0 the generated document, then one per operation) to
 * `${word}${evidence}`. Evidence is never a window's length alone. A word this harness finds painted
 * on no frame at some of 24, 25, 30 and 60 fps (after ASS rounding) needs, on 0c9b3b540: m missing,
 * d dropped by the edited clock, u unpainted at every one of those rates, a shown across a hard
 * boundary, or o out of turn (drawn while another cue was on screen, or shown before another
 * utterance's word spoken before it), or x a trade: base kept it only by dropping other words of its
 * cue or the cues beside it entirely (missing, or unpainted at every rate), each of which is painted
 * here at every rate, and here at least as many words of that span paint at every rate as there (words,
 * never windows). A word painted at every rate but short may also have s (short
 * there too), or have been fine there only by failing another word: t through a cue that shows a word
 * across a boundary, b while a word of its cue or the cues beside it (here; for a word in no row, the
 * cue where it would show and those beside it) was missing or unpainted there and is painted here, or
 * o while such a word was out of turn there. An exemption not listed fails
 * (f), so the exemption hides no regression. The list records the hash of the cue model and this
 * harness it was built from (`cueModelHash`); any change to them fails until it is rebuilt.
 * The JSON changes only through `bun apps/web/scripts/tests/boxed-base-faults.ts`, never by hand.
 */
const BASE_FAULT_LIST: { readonly source: { readonly base: string; readonly baseSha256: string; readonly headSha256: string }; readonly faults: Readonly<Record<string, string>> } =
  JSON.parse(readFileSync(new URL("./transcript-invariants.base-faults.json", import.meta.url), "utf8"));
const BASE_FAULTS = BASE_FAULT_LIST.faults;
/** One exempted word: its ID (`utterance:word`, or `utterance` untimed) and its evidence. */
const BASE_FAULT_ENTRY = /^\d+(:\d+)?[mdusatbox]$/;
/** The cue model's files (the ones the script swaps for the base commit's) and this harness. */
const CUE_MODEL_FILES = [
  "packages/composition-plan/src/clip-composition-plan.ts",
  "packages/validators/src/caption-cues.ts",
  "packages/validators/src/edit-ranges.ts",
];
const REPOSITORY = resolve(import.meta.dir, "../../../../../../../../../../..");
const HARNESS_FILE = "apps/web/app/(app)/projects/[projectId]/clips/[clipId]/studio/_components/transcript/transcript-invariants.test.ts";
/** SHA-256 of each file's path and text, in order. */
function sourceHash(files: readonly (readonly [string, string])[]) {
  const hash = createHash("sha256");
  for (const [path, text] of files) hash.update(`${path}\n${text}\n`);
  return hash.digest("hex");
}
/** The hash of the cue model and this harness as they are now. */
function cueModelHash() {
  return sourceHash([...CUE_MODEL_FILES, HARNESS_FILE].map((path) => [path, readFileSync(resolve(REPOSITORY, path), "utf8")] as const));
}

/**
 * Seeds where the base check (`BASE_FAULTS`) found a word worse than the cue model before (0c9b3b540)
 * left it, while the side-keeping rules were settled: a join carried one utterance's word across another's cut (20308995), a cue's stranded
 * words before its own joint could not join the cue before (20264694), a neighbour split left a word
 * short for nothing (20324767), a boxed word never joined (20268474), a split's second half ran past
 * a joint (20340091), and a word starting where its cue was bounded showed in no piece (20302609, 20286070).
 */
const BASE_REGRESSION_SEEDS = [20308995, 20264694, 20324767, 20268474, 20340091, 20302609, 20286070];
/**
 * Seeds that failed once the generator made a speaker cut in: 4,369 of the first 100,000 on 31707e2be
 * (a split put a later cue before an earlier one, so it showed nothing and the caption before it ran on
 * under the next speaker; "Merge with next" left a merged utterance's words out of time order), eight
 * of each invariant they broke, spread across the range, and the ones each fix after it still failed.
 * 20330208 and 20346496 failed once merges kept time order: Replace All applied edits in row order,
 * which overlapping speech makes differ from source order, so one emptied utterance moved the next's.
 */
/**
 * Seeds that failed once the generator cut through an interruption and merged captions: 3,131 of the
 * first 100,000 on 40355187d (an interrupted word joined the other speaker's caption across a cut; a
 * merge left a picked word out, or did nothing while it showed as done), eight of each invariant they
 * broke, spread across the range, and the ones each fix after it still failed.
 */
const INTERRUPT_SEEDS = [
  20261134, 20261138, 20261403, 20263405, 20265071, 20266599, 20268443, 20272085, 20272612, 20273148,
  20273647, 20273966, 20275233, 20278003, 20278252, 20278602, 20281756, 20284199, 20287718, 20288860,
  20290865, 20295878, 20301089, 20302016, 20303667, 20308119, 20311447, 20314334, 20322119, 20324386,
  20325397, 20333355, 20336377, 20336854, 20344981, 20348685, 20348926, 20356029, 20359732
];
const OVERLAP_SEEDS = [
  20261154, 20261388, 20261713, 20268115, 20271982, 20272075, 20273056, 20276409, 20283719, 20285686,
  20287513, 20289461, 20291876, 20298417, 20300829, 20305878, 20305997, 20310655, 20312377, 20313914,
  20316464, 20318300, 20323145, 20324706, 20326935, 20330208, 20330946, 20333568, 20333866, 20335680,
  20336456, 20343814, 20346496, 20346665, 20348347, 20349196, 20353156, 20358321,
];

/** How a seed's document is generated: with cuts and overlapping speakers, with cuts only, or with neither. */
type Mode = "interrupt" | "overlap" | "cut" | "uncut";
/** Each mode's suffix on a seed in BASE_FAULTS keys. */
const MODE_SUFFIX: Record<Mode, string> = { interrupt: "", overlap: "o", cut: "c", uncut: "u" };

/**
 * The seeds a sweep runs, each with its mode: the first `documents` with cuts, overlaps, interrupted
 * cuts and merges, and the pinned ones as they were found (seeds pinned before cuts, overlaps or
 * interruptions keep their documents).
 */
function sweepRuns(documents: number): [number, Mode][] {
  return [
    ...[...Array.from({ length: documents }, (_, at) => FIRST_SEED + at), ...INTERRUPT_SEEDS].map((seed): [number, Mode] => [seed, "interrupt"]),
    ...OVERLAP_SEEDS.map((seed): [number, Mode] => [seed, "overlap"]),
    ...[...CUT_SEEDS, ...BASE_REGRESSION_SEEDS].map((seed): [number, Mode] => [seed, "cut"]),
    ...[...FOUND_SEEDS, ...TICK_SEEDS, ...SHORT_CUE_SEEDS].map((seed): [number, Mode] => [seed, "uncut"]),
  ];
}

/** mulberry32: a small fixed-seed PRNG, so every run generates the same documents. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (below: number) => Math.floor(next() * below), pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]! };
}
type Random = ReturnType<typeof random>;

// No word is inside another, so a one-word query matches whole words only.
const VOCABULARY = ["alpha", "bravo", "delta", "echo", "golf", "hotel", "india", "kilo", "lima", "oscar"];
/** Replacement lengths; each operation spells its words with its own marker letters. */
const REPLACEMENT_WORDS = [0, 1, 3, 7];
const replacementFor = (step: number, words: number) => Array.from({ length: words }, (_, at) => `${["zq", "zx"][step]}${"abcdefg"[at]}`).join(" ");
const round = (sec: number) => Math.round(sec * 1000) / 1000;

/**
 * Utterances with timed and untimed words, zero-length words, tied and overlapping starts (within an
 * utterance and across two), pauses; a clip end with a tail or tight against the last words; Scene
 * Blocks between, inside and just after tied words; 1-5 words per cue; and a few captions merged by hand.
 */
/**
 * Up to two cuts, from their own PRNG so a document without cuts is the one this seed always made:
 * inside a word (keeping both ends of it), over a word's start (keeping its tail), between words,
 * ending on a tied or near-tied start (the joint lands there), or a long one.
 */
function generatedCuts(cutRand: Random | null, slice: readonly TranscriptUtterance[], clipEndSec: number): { startSec: number; endSec: number }[] {
  if (!cutRand || cutRand.next() < 0.5) return [];
  const words = slice.flatMap((line) => line.words);
  const starts = words.map((word) => word.startSec);
  const nearTied = starts.filter((start) => starts.some((other) => other !== start && Math.abs(other - start) <= 0.0021) || starts.filter((other) => other === start).length > 1);
  const cuts = Array.from({ length: 1 + cutRand.int(2) }, () => {
    const kind = cutRand.next();
    const word = words.length > 0 ? cutRand.pick(words) : null;
    if (!word) return null;
    const length = word.endSec - word.startSec;
    if (kind < 0.25 && length >= 0.03) return [word.startSec + length * (0.1 + cutRand.next() * 0.3), word.startSec + length * (0.5 + cutRand.next() * 0.4)];
    if (kind < 0.45) return [word.startSec - 0.02 - cutRand.next() * 0.2, word.startSec + length * cutRand.next() * 0.6];
    if (kind < 0.65) {
      const next = words.filter((other) => other.startSec > word.endSec).sort((left, right) => left.startSec - right.startSec)[0];
      return next ? [word.endSec + 0.001, Math.max(word.endSec + 0.002, next.startSec - cutRand.pick([0, 0.001, 0.01]))] : null;
    }
    if (kind < 0.85 && nearTied.length > 0) {
      const at = cutRand.pick(nearTied);
      return [at - 0.03 - cutRand.next() * 0.3, at + cutRand.pick([0, 0, 0.001, 0.002])];
    }
    return [word.startSec, word.startSec + 0.3 + cutRand.next() * 0.7];
  }).flatMap((range) => (range ? [{ startSec: round(Math.max(0, range[0]!)), endSec: round(Math.min(clipEndSec, range[1]!)) }] : []))
    .filter((range) => range.endSec > range.startSec);
  return normalizeDeletedRanges(cuts, { startSec: 0, endSec: clipEndSec });
}

/**
 * A cut through a word the interrupting speaker says after the interrupted speaker's last word ended
 * (an utterance that started inside the one before it): the earlier cue then straddles the cut while
 * the interrupted speaker's last word, in a later-starting cue, ends before it.
 */
function interruptionCuts(interruptRand: Random | null, slice: readonly TranscriptUtterance[], clipEndSec: number): { startSec: number; endSec: number }[] {
  if (!interruptRand || interruptRand.next() < 0.4) return [];
  const words = slice.flatMap((line, at) => {
    const last = slice[at - 1]?.words.at(-1);
    if (!last || line.words.length === 0 || line.words[0]!.startSec >= last.endSec) return [];
    return line.words.filter((word) => word.startSec >= last.endSec - 1e-9 && word.endSec - word.startSec >= 0.05);
  });
  if (words.length === 0) return [];
  const word = interruptRand.pick(words);
  const length = word.endSec - word.startSec;
  const range = { startSec: round(word.startSec + length * (0.05 + interruptRand.next() * 0.3)), endSec: round(Math.min(clipEndSec, word.startSec + length * (0.4 + interruptRand.next() * 0.5))) };
  return range.endSec > range.startSec ? [range] : [];
}

/**
 * `cutRand` null: no cuts, the documents seeds pinned before cuts were generated were found on.
 * `overlapRand` null: no utterance starts inside another speaker's speech, as before overlaps were
 * generated; else one may start inside one of the last three words before it (a speaker cutting in).
 * `interruptRand` null: no cut is made for an interruption; else one may run through a word the
 * interrupting speaker says after the interrupted one's last word ended (`interruptionCuts`).
 */
function generatedDocument(rand: Random, cutRand: Random | null, overlapRand: Random | null, interruptRand: Random | null = null): EditorDocument {
  const slice: TranscriptUtterance[] = [];
  let t = 0.2;
  const utterances = 1 + rand.int(4);
  for (let index = 0; index < utterances; index++) {
    // The next utterance starts on the last word of this one, as sentence-split turns do.
    const lastStart = slice.at(-1)?.words.at(-1)?.startSec;
    // Or 1-2 ms after it: distinct starts, not a tie.
    if (lastStart !== undefined && rand.next() < 0.3) t = lastStart + rand.pick([0, 0, 0.001, 0.002]);
    let speaker = rand.int(2);
    // Or the other speaker cuts in, inside one of the last words before.
    const before = slice.at(-1);
    const inside = overlapRand && before && before.words.length > 0 && overlapRand.next() < 0.35
      ? before.words[Math.max(0, before.words.length - 1 - overlapRand.int(3))]!
      : null;
    if (inside && before) {
      t = round(inside.startSec + (inside.endSec - inside.startSec) * overlapRand!.next());
      speaker = 1 - before.speaker;
    }
    const base = { index, speaker, speakerLabel: `Speaker ${speaker + 1}`, confidence: 1 };
    if (rand.next() < 0.2) {
      const text = Array.from({ length: 1 + rand.int(3) }, () => rand.pick(VOCABULARY)).join(" ");
      const startSec = round(t);
      const endSec = round(t + 0.4 + rand.next() * 0.8);
      slice.push({ ...base, startSec, endSec, text, words: [] });
      t = endSec;
    } else {
      const words: TranscriptUtterance["words"] = [];
      for (let count = 1 + rand.int(8); count > 0; count--) {
        const previous = words.at(-1);
        const roll = rand.next();
        // Tied with the previous start, 1-2 ms after it (not tied), inside the previous word, or after it.
        const startSec = round(
          previous && roll < 0.15 ? previous.startSec
            : previous && roll < 0.2 ? previous.startSec + rand.pick([0.001, 0.002])
            : previous && roll < 0.3 ? previous.startSec + (previous.endSec - previous.startSec) * rand.next()
            : t,
        );
        // Zero-length, short (the next cue follows within a tied run's turns) or ordinary.
        const length = rand.next();
        const endSec = round(startSec + (length < 0.1 ? 0 : length < 0.25 ? 0.01 + rand.next() * 0.04 : 0.12 + rand.next() * 0.4));
        const punctuation = rand.next() < 0.15 ? rand.pick([",", "."]) : "";
        words.push({ word: rand.pick(VOCABULARY) + punctuation, startSec, endSec, confidence: 1 });
        t = Math.max(t, endSec) + (rand.next() < 0.15 ? 0.7 + rand.next() * 0.5 : 0.02 + rand.next() * 0.25);
      }
      slice.push({ ...base, startSec: words[0]!.startSec, endSec: Math.max(...words.map((word) => word.endSec)), text: joinTranscriptWords(words), words });
    }
    t += rand.next() < 0.3 ? 0.7 + rand.next() * 0.6 : 0.05 + rand.next() * 0.3;
  }
  // A tail, or no tail: the clip ends on (or a few ms after) the last word's end.
  const lastEnd = Math.max(...slice.map((line) => line.endSec));
  const clipEndSec = rand.next() < 0.4 ? round(lastEnd + rand.pick([0, 0.001, 0.002, 0.005, 0.02])) : round(t + 1);
  const timed = slice.flatMap((line) => line.words);
  const tiedStarts = timed.filter((word, at) => timed.some((other, to) => to !== at && other.startSec === word.startSec)).map((word) => word.startSec);
  const cuts = generatedCuts(cutRand, slice, clipEndSec);
  const interrupted = interruptionCuts(interruptRand, slice, clipEndSec);
  const deletedRanges = interrupted.length > 0 ? normalizeDeletedRanges([...cuts, ...interrupted], { startSec: 0, endSec: clipEndSec }) : cuts;
  const cutMap = buildClipCutPlan(deletedRanges, { startSec: 0, endSec: clipEndSec }).map;
  // Picked on the source clock and mapped onto the edited one, where scenes are anchored.
  const sourceAnchors = Array.from({ length: rand.int(3) }, () => {
    // On a tied start or just after it, inside the tied words' turns.
    if (tiedStarts.length > 0 && rand.next() < 0.4) return round(rand.pick(tiedStarts) + rand.pick([0, 0.001, 0.002, 0.01, 0.03, 0.049]));
    const word = timed.length > 0 && rand.next() < 0.5 ? rand.pick(timed) : null;
    return round(word ? (word.startSec + word.endSec) / 2 : 0.1 + rand.next() * (clipEndSec - 0.2));
  }).filter((anchor) => anchor > 0 && anchor < clipEndSec);
  // A scene right at a cut's joint, or a few milliseconds either side of it.
  const joints = cutMap.segments.slice(1).map((segment) => segment.editedStartSec);
  const jointAnchors = cutRand && joints.length > 0 && cutRand.next() < 0.5 ? [round(cutRand.pick(joints) + cutRand.pick([0, 0, 0.001, 0.003, -0.003]))] : [];
  const anchors = [...sourceAnchors.map((anchor) => (deletedRanges.length > 0 ? round(sourceToEdited(cutMap, anchor)) : anchor)), ...jointAnchors]
    .filter((anchor) => anchor > 0 && anchor < cutMap.editedDurationSec);
  // Anchors are on the edited timeline: each scene moves the ones after it by its duration.
  let inserted = 0;
  const scenes = [...new Set(anchors)].sort((left, right) => left - right).map((sourceSec, at) => {
    const durationSec = round(1 + rand.next() * 1.5);
    const anchorSec = round(sourceSec + inserted);
    inserted += durationSec;
    return {
      schemaVersion: 1, id: `8ab9d330-688f-4574-932c-27ac6612450${at}`, anchorSec, durationSec,
      content: { kind: "color", color: "#000000" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null,
    };
  });
  const document = editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec,
    captionPreset: captionPresetSchema.parse({ wordsPerCue: 1 + rand.int(5), textTransform: "none" }),
    transcriptSlice: slice,
    studioEdits: studioEditsSchema.parse({ framing: { mode: "center" } }),
    brollUrl: null, deletedRanges,
    sceneBlocks: scenes,
  });
  let merged = document;
  for (let merges = rand.int(3); merges > 0; merges--) {
    const rows = captionRows(merged, "en");
    // Rows the old enabled state offered (both timed, or both untimed), so pinned seeds keep their documents.
    const candidates = rows.filter((row) => row.next && (row.next.words.length === 0) === (row.source.words.length === 0));
    if (candidates.length === 0) break;
    const row = rand.pick(candidates);
    const actions = captionRowCommandActions(merged, { type: "merge-next", slice: merged.transcriptSlice, row: row.source, next: row.next! });
    if (actions !== "stale") merged = actions.reduce(applyEditorAction, merged);
  }
  return merged;
}

/** Scene anchors on the edited (base) clock: each block's anchor less the blocks before it. */
function sceneBaseAnchors(document: EditorDocument): number[] {
  let inserted = 0;
  return [...document.sceneBlocks].sort((left, right) => left.anchorSec - right.anchorSec).map((block) => {
    const at = Math.round((block.anchorSec - inserted) * 1000) / 1000;
    inserted += block.durationSec;
    return at;
  });
}

const idsOf = (row: CaptionRowModel) => (row.source.words.length === 0 ? [`${row.source.utterance}`] : row.source.words.map((at) => `${row.source.utterance}:${at}`));
const count = (text: string, word: string) => text.toLowerCase().split(/[^a-z]+/).filter((entry) => entry === word).length;
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** Copy as the rows say it should read, written independently of `transcriptPlainText`. */
function expectedParagraphs(document: EditorDocument, rows: readonly CaptionRowModel[]): string[] {
  const paragraphs: string[][] = [];
  const seen = new Set<string>();
  rows.forEach((row, index) => {
    const previous = rows[index - 1];
    const ids = idsOf(row);
    if (!previous || (!idsOf(previous).some((id) => ids.includes(id)) && row.startSec - previous.endSec >= PARAGRAPH_PAUSE_SEC)) paragraphs.push([]);
    for (const id of ids) if (!seen.has(id) && seen.add(id)) paragraphs.at(-1)!.push(id);
  });
  return paragraphs
    .map((ids) => {
      // Consecutive words of one utterance join as the transcript joins them.
      const pieces: { utterance: number; words: number[] }[] = [];
      for (const id of ids) {
        const [utterance, word] = id.split(":").map(Number) as [number, number | undefined];
        const last = pieces.at(-1);
        if (word !== undefined && last?.utterance === utterance && last.words.length > 0) last.words.push(word);
        else pieces.push({ utterance, words: word === undefined ? [] : [word] });
      }
      return flat(pieces.map(({ utterance, words }) => {
        const line = document.transcriptSlice[utterance]!;
        return words.length === 0 ? line.text : joinTranscriptWords(words.map((at) => line.words[at]!));
      }).join(" "));
    })
    .filter((text) => text !== "");
}

const timed = (word: { word: string; startSec: number; endSec: number }) => `${word.word}@${word.startSec}-${word.endSec}`;

/** Every word `keep` takes, with its start and end, in source order. */
function timings(document: EditorDocument, keep: (utterance: number, word: number, text: string) => boolean): string[] {
  return document.transcriptSlice.flatMap((line, utterance) =>
    line.words.flatMap((word, at) => (keep(utterance, at, word.word) ? [timed(word)] : [])),
  );
}

/** What the rows show, as timed words and untimed utterances, with how many rows show each. */
function shownWords(document: EditorDocument, rows: readonly CaptionRowModel[], skip: (id: string) => boolean = () => false): Map<string, number> {
  const shown = new Map<string, number>();
  const seen = new Set<string>();
  for (const row of rows) {
    for (const id of idsOf(row)) {
      if (seen.has(id) || skip(id)) continue;
      seen.add(id);
      const line = document.transcriptSlice[row.source.utterance]!;
      const [, at] = id.split(":");
      const key = at === undefined ? `untimed:${line.text}@${line.startSec}` : timed(line.words[Number(at)]!);
      shown.set(key, (shown.get(key) ?? 0) + 1);
    }
  }
  return shown;
}

function checkCopy(document: EditorDocument, rows: readonly CaptionRowModel[], fail: (invariant: string, detail: string) => void) {
  const copy = transcriptPlainText(document.transcriptSlice, rows);
  const txt = transcriptFileText(document, rows, "txt", "en");
  const paragraphs = expectedParagraphs(document, rows);
  // (c) each source word the captions show, once, in order.
  if (flat(copy) !== flat(paragraphs.join(" "))) fail("c", `copy ${JSON.stringify(copy)} expected ${JSON.stringify(paragraphs.join(" "))}`);
  // (d) a paragraph exactly at each caption gap of PARAGRAPH_PAUSE_SEC between distinct source spans.
  else if (copy !== paragraphs.join("\n\n")) fail("d", `copy ${JSON.stringify(copy)} expected ${JSON.stringify(paragraphs.join("\n\n"))}`);
  if (txt !== `${copy}\n`) fail("c", ".txt differs from Copy");
  return copy;
}

/** Frame rates exports are made at; every word must paint on a frame at each. */
const FRAME_RATES = [24, 25, 30, 60];

/** An instant as the ASS writer times it (`assTime`): rounded to the nearest centisecond. */
const assSec = (sec: number) => Math.max(0, Math.round(sec * 100)) / 100;

/** What is wrong with one word on the video, the rows and the sidecars; null fields are fine. */
interface WordFault {
  readonly id: string;
  readonly label: string;
  /** In no row at all. */
  readonly missing: boolean;
  /** In no row of MIN_CAPTION_CUE_SEC (or one the clip end cuts short). */
  readonly short: boolean;
  /** Frame rates at which no row it is in paints a frame. */
  readonly unpaintedAt: readonly number[];
  /** How it is shown across a hard boundary it ends before, if it is. */
  readonly across: string | null;
  /** It starts where two hard boundaries are less than MIN_CAPTION_CUE_SEC apart: between these two. */
  readonly box: readonly [number, number] | null;
  /**
   * It has no free time: every row showing it (where it would show, when none does) sits between the
   * captions and hard boundaries around it, less than MIN_CAPTION_CUE_SEC apart.
   */
  readonly squeezed: boolean;
}

/**
 * Every word's faults, for (f) and (h). The edited (base) clock: cuts removed, before scenes; scene
 * anchors on it, the cuts' joints, and where the clip ends on the composition clock.
 */
function wordFaults(document: EditorDocument, rows: readonly CaptionRowModel[]): WordFault[] {
  const map = buildClipCutPlan(document.deletedRanges, { startSec: document.clipStartSec, endSec: document.clipEndSec }).map;
  const length = map.editedDurationSec;
  const anchors: { at: number; durationSec: number }[] = [];
  let inserted = 0;
  for (const block of [...document.sceneBlocks].sort((left, right) => left.anchorSec - right.anchorSec)) {
    anchors.push({ at: Math.round((block.anchorSec - inserted) * 1000) / 1000, durationSec: block.durationSec });
    if (block.anchorSec - inserted < length) inserted += block.durationSec;
  }
  const clipEnd = length + inserted;
  const joints = map.segments.slice(1).map((segment) => segment.editedStartSec);
  const hard = [...anchors.map((anchor) => anchor.at), ...joints].sort((left, right) => left - right);
  const sceneAt = new Set(anchors.map((anchor) => anchor.at));
  const edges = [0, ...hard, length].sort((left, right) => left - right);
  const boxOf = (editedStart: number): [number, number] | null => {
    const after = edges.findIndex((edge) => edge > editedStart);
    return after > 0 && edges[after]! - edges[after - 1]! < MIN_CAPTION_CUE_SEC ? [edges[after - 1]!, edges[after]!] : null;
  };
  /** A base instant just before any scene anchored there, on the composition clock. */
  const outputBefore = (sec: number) => sec + anchors.reduce((sum, anchor) => (anchor.at < sec - 1e-9 ? sum + anchor.durationSec : sum), 0);
  /** Hard boundaries on the composition clock: each scene's start and end, each joint, the clip's ends. */
  const hardOut = [0, clipEnd, ...anchors.flatMap((anchor) => [outputBefore(anchor.at), outputBefore(anchor.at) + anchor.durationSec]), ...joints.map(outputBefore)];
  const squeezedAt = (id: string, editedStart: number) => {
    const own = rows.filter((row) => idsOf(row).includes(id));
    // A word in no row would show where it starts: after a scene anchored there.
    const at = editedStart + anchors.reduce((sum, anchor) => (anchor.at <= editedStart + 1e-9 ? sum + anchor.durationSec : sum), 0);
    const windows = own.length > 0 ? own.map((row) => [row.startSec, row.endSec] as const) : [[at, at] as const];
    // Another caption on screen where a word in no row would show leaves it no time.
    if (own.length === 0 && rows.some((row) => row.startSec <= at + 1e-6 && row.endSec > at + 1e-6)) return true;
    return windows.every(([start, end]) => {
      const others = rows.filter((row) => row.startSec !== start || row.endSec !== end);
      const low = Math.max(...others.filter((row) => row.endSec <= start + 1e-6).map((row) => row.endSec), ...hardOut.filter((edge) => edge <= start + 1e-6));
      // A caption that starts where a word in no row would show (a tie) takes that time too.
      const high = Math.min(...others.filter((row) => row.startSec > start + (own.length > 0 ? 1e-6 : -1e-6)).map((row) => row.startSec), ...hardOut.filter((edge) => edge > start + 1e-6));
      return high - low < MIN_CAPTION_CUE_SEC - 1e-9;
    });
  };
  const cutShort = (row: CaptionRowModel) => row.endSec >= clipEnd - 1e-6;
  const shownIds = new Set(rows.flatMap(idsOf));
  const long = new Set(rows.filter((row) => row.endSec - row.startSec >= MIN_CAPTION_CUE_SEC - 1e-9 || cutShort(row)).flatMap(idsOf));
  const painted = FRAME_RATES.map((fps) => new Set(rows.filter((row) => {
    if (cutShort(row)) return true;
    const [from, to] = [assSec(row.startSec), assSec(row.endSec)];
    return Math.ceil(from * fps - 1e-9) / fps < to - 1e-9;
  }).flatMap(idsOf)));
  /** A retained word's or untimed utterance's range on the edited clock; null when it is cut. */
  const edited = (id: string) => {
    const [utterance, at] = id.split(":").map(Number) as [number, number | undefined];
    const line = document.transcriptSlice[utterance]!;
    return at === undefined ? sourceRangeToEdited(map, line) : sourceWordToEdited(map, line.words[at]!);
  };
  // (h) a word keeps its side of every hard boundary (a scene anchor, a cut's joint). Its boundary is
  // the first one after its start and at or after its end. No row shows it after that boundary, and no
  // row runs past it unless a word of its own utterance in that cue is still spoken there (another
  // speaker's word spoken across a cut does not carry it over). No row shows it with a word
  // that starts after a scene it ends before, or with another utterance's word that starts after its
  // cut unless its own utterance's words in that cue already reach past the cut: a cue of one
  // utterance may span a cut, as edited time runs on across it, but a join may not carry it across.
  const across = new Map<string, string>();
  for (const row of rows) {
    if (row.source.words.length === 0) continue;
    // Rows over one window are one cue joined across utterances: its words together.
    const cue = rows.filter((other) => other.startSec === row.startSec && other.endSec === row.endSec);
    const shown = cue.flatMap(idsOf).flatMap((id) => {
      const range = edited(id);
      return range ? [{ id, ...range }] : [];
    });
    // A cue of one utterance that already reaches past a cut (a word of it spoken across or after the
    // joint) is on both sides of it: another utterance's words after the joint may join it.
    const reaches = (word: { readonly id: string }, boundary: number) =>
      shown.some((other) => other.id.split(":")[0] === word.id.split(":")[0] && (other.endSec > boundary + 1e-9 || other.startSec >= boundary - 1e-9));
    for (const word of shown.filter((entry) => idsOf(row).includes(entry.id))) {
      if (across.has(word.id)) continue;
      // Nor before a scene it follows (the last at or before its start): no row before that scene
      // shows it. (A cue may show a word before a cut it follows: grouping spans cuts.)
      const follows = [...anchors.map((anchor) => anchor.at)].sort((left, right) => right - left).find((at) => at <= word.startSec + 1e-9 && at > 1e-9);
      if (follows !== undefined && row.startSec < outputBefore(follows) - 1e-6) {
        across.set(word.id, `shows before the scene it follows at ${follows} (row ${row.startSec}-${row.endSec})`);
        continue;
      }
      const boundary = hard.find((at) => at > word.startSec + 1e-9 && at >= word.endSec - 1e-9);
      if (boundary === undefined) continue;
      const until = outputBefore(boundary);
      if (row.startSec >= until - 1e-6) across.set(word.id, `shows after the boundary at ${boundary} (row ${row.startSec}-${row.endSec})`);
      else if (shown.some((other) => other.startSec >= boundary - 1e-9 && (sceneAt.has(boundary) || (other.id.split(":")[0] !== word.id.split(":")[0] && !reaches(word, boundary))))) {
        across.set(word.id, `shares a row with a word after the boundary at ${boundary} (row "${row.text}")`);
      } else if (row.endSec > until + 0.001 && !reaches(word, boundary)) {
        across.set(word.id, `runs past the boundary at ${boundary} to ${row.endSec} (row "${row.text}")`);
      }
    }
  }
  const faults: WordFault[] = [];
  const consider = (id: string, label: string) => {
    const range = edited(id);
    if (!range) return;
    const fault: WordFault = {
      id, label,
      missing: !shownIds.has(id),
      short: !long.has(id),
      unpaintedAt: FRAME_RATES.filter((_, at) => !painted[at]!.has(id)),
      across: across.get(id) ?? null,
      box: boxOf(range.startSec),
      squeezed: squeezedAt(id, range.startSec),
    };
    if (fault.missing || fault.short || fault.unpaintedAt.length > 0 || fault.across) faults.push(fault);
  };
  document.transcriptSlice.forEach((line, utterance) => {
    if (line.words.length === 0) {
      if (/[a-z]/.test(line.text)) consider(`${utterance}`, `untimed "${line.text}"`);
      return;
    }
    line.words.forEach((word, at) => {
      if (/[a-z]/.test(word.word)) consider(`${utterance}:${at}`, timed(word));
    });
  });
  return faults;
}

/**
 * (f) every word in the clip (one that starts before its end) reaches a row that lasts
 * MIN_CAPTION_CUE_SEC, and SRT and VTT show each word as often as the lasting rows do; and it is
 * painted: a row's burned-in window, as ASS times it, holds a frame at 24, 25, 30 and 60 fps. (h) it
 * keeps its side of every hard boundary. Whatever made a caption short (a tie, fast speech, an edit, a
 * scene), only a boxed word the base cue model failed too is exempt (`BASE_FAULTS`); `state` keys it.
 */
function checkEveryWord(document: EditorDocument, rows: readonly CaptionRowModel[], fail: (invariant: string, detail: string) => void, state: string) {
  const exempt = new Set((BASE_FAULTS[state] ?? "").split(" ").map((entry) => entry.slice(0, -1)));
  for (const fault of wordFaults(document, rows)) {
    if (fault.across) fail("h", `${fault.id}@${fault.label} ${fault.across}`);
    if (!fault.short && fault.unpaintedAt.length === 0) continue;
    if ((fault.box || fault.squeezed) && exempt.has(fault.id)) continue;
    const boxed = fault.box ? ` (boxed by ${fault.box.join(" and ")}, but not in BASE_FAULTS["${state}"])`
      : fault.squeezed ? ` (squeezed, but not in BASE_FAULTS["${state}"])` : "";
    if (fault.short) fail("f", `${fault.label} is in no row of ${MIN_CAPTION_CUE_SEC * 1000} ms${fault.missing ? ": none" : ""}${boxed}`);
    else for (const fps of fault.unpaintedAt) fail("f", `${fault.label} is painted on no frame at ${fps} fps${boxed}`);
  }
  const lasting = rows.filter((row) => Math.round(row.endSec * 1000) > Math.round(row.startSec * 1000));
  const cues = deriveCaptionCues(document, { ignoreVisibility: true, language: "en" });
  const rowText = lasting.map((row) => row.text).join("\n");
  for (const [name, text] of Object.entries({ SRT: formatSubtitles(cues, "srt"), VTT: formatSubtitles(cues, "vtt") })) {
    for (const word of new Set(rowText.toLowerCase().split(/[^a-z]+/).filter(Boolean))) {
      if (count(text, word) !== count(rowText, word)) fail("f", `"${word}" ${count(text, word)}x in ${name}, ${count(rowText, word)}x in the rows`);
    }
  }
}

/** One operation's command and its oracle: what it should rewrite, and the transcript it should leave. */
interface Operation {
  readonly label: string;
  readonly command: CaptionRowCommand;
  /** Its new words: each spelled with this step's own marker letters. */
  readonly markers: readonly string[];
  /** The source words it rewrites (`utterance:word`), and the untimed utterances whose text it rewrites. */
  readonly matched: ReadonlySet<string>;
  readonly untimed: ReadonlySet<number>;
  readonly expectedTexts: readonly string[];
  /** Timed words a deletion leaves as their punctuation, on the matched word's time. */
  readonly remnants: readonly string[];
  /** A merge's picked timed words: they show as one caption (m). */
  readonly picked?: readonly TranscriptUtterance["words"][number][];
}

/** Replace All, or Apply on one occurrence, of a word a row shows; null when no row shows one. */
function replaceOperation(rand: Random, seed: number, step: number, document: EditorDocument, rows: readonly CaptionRowModel[]): Operation | null {
  const withText = rows.filter((row) => row.text.trim() !== "");
  if (withText.length === 0) return null;
  const row = rand.pick(withText);
  const candidates = row.text.split(/\s+/).map((word) => word.replace(/[^a-z]/g, "")).filter((word) => VOCABULARY.includes(word));
  if (candidates.length === 0) return null;
  const query = rand.pick(candidates);
  const replacement = replacementFor(step, rand.pick(REPLACEMENT_WORDS));
  const occurrences = searchOccurrences(rows, normalizeSearchQuery(query));
  const single = rand.next() < 0.5 ? rand.int(occurrences.length) : null;
  const chosen = single === null ? occurrences : [occurrences[single]!];

  // The source words the chosen matches cover (a word shown on two rows is one), and the ranges in
  // each untimed utterance's text (its row's text is that text; Replace All takes them all).
  const matched = new Set<string>();
  const untimedRanges = new Map<number, [number, number][]>();
  for (const occurrence of chosen) {
    const shown = rows[occurrence.row]!;
    const line = document.transcriptSlice[shown.source.utterance]!;
    if (shown.source.words.length === 0) {
      const ranges = single === null ? searchMatches(line.text, normalizeSearchQuery(query)) : [[occurrence.start, occurrence.end] as [number, number]];
      untimedRanges.set(shown.source.utterance, ranges);
      continue;
    }
    const position = shown.source.words.findIndex((_, at) => joinTranscriptWords(shown.source.words.slice(0, at + 1).map((word) => line.words[word]!)).length > occurrence.start);
    matched.add(`${shown.source.utterance}:${shown.source.words[position]!}`);
  }
  const markers = replacement.split(" ").filter(Boolean);
  const remnants: string[] = [];
  const expectedTexts = document.transcriptSlice.flatMap((line, utterance) => {
    if (line.words.length === 0) {
      const ranges = untimedRanges.get(utterance);
      const text = ranges ? flat(ranges.reduceRight((text, [start, end]) => text.slice(0, start) + replacement + text.slice(end), line.text)) : line.text;
      return text ? [text] : [];
    }
    const words = line.words.flatMap((word, at) => {
      if (!matched.has(`${utterance}:${at}`)) return [{ word: word.word }];
      const [start, end] = searchMatches(word.word, normalizeSearchQuery(query))[0]!;
      const text = flat(word.word.slice(0, start) + replacement + word.word.slice(end));
      if (text && markers.length === 0) remnants.push(timed({ ...word, word: text }));
      return text ? [{ word: text }] : [];
    });
    return words.length > 0 ? [joinTranscriptWords(words)] : [];
  });
  const slice = document.transcriptSlice;
  const sources = sourceUtterances(slice, rows);
  const edits = sourceSpanEdits(sources, occurrenceSpans(slice, sources, rows, chosen), replacement);
  return {
    label: `seed ${seed} step ${step}: ${single === null ? "Replace All" : `Apply #${single}`} "${query}" -> "${replacement}"`,
    command: { type: "replace", slice, edits: edits.map(({ row: target, text }) => ({ row: target, text })) },
    markers, matched, untimed: new Set(untimedRanges.keys()), expectedTexts, remnants,
  };
}

/** A row's text typed anew in the Sentence view (none, one or three words): exactly its words change. */
function rowEditOperation(rand: Random, seed: number, step: number, document: EditorDocument, rows: readonly CaptionRowModel[]): Operation | null {
  // The oracle below splices the new text in place of consecutive words. A scene slice can leave a row
  // a gap (a word whose window ended before the scene); `replaceCaptionRowText` keeps that word, in
  // time order, which this oracle does not model.
  const consecutive = rows.filter((row) => row.source.words.every((word, at) => at === 0 || word === row.source.words[at - 1]! + 1));
  if (consecutive.length === 0) return null;
  const row = rand.pick(consecutive);
  const text = replacementFor(step, rand.pick([0, 1, 3]));
  const { utterance, words } = row.source;
  const matched = new Set(words.map((at) => `${utterance}:${at}`));
  const expectedTexts = document.transcriptSlice.flatMap((line, at) => {
    if (at !== utterance) return [line.text];
    if (words.length === 0) return text ? [text] : [];
    // A row's words are consecutive: the new text takes their place.
    const kept = line.words.map((word) => word.word);
    kept.splice(words[0]!, words.length, ...text.split(" ").filter(Boolean));
    return kept.length > 0 ? [joinTranscriptWords(kept.map((word) => ({ word })))] : [];
  });
  return {
    label: `seed ${seed} step ${step}: Edit row ${JSON.stringify(row.source)} "${row.text}" -> "${text}"`,
    command: { type: "edit", slice: document.transcriptSlice, row: row.source, text },
    markers: text.split(" ").filter(Boolean), matched, untimed: new Set(words.length === 0 ? [utterance] : []), expectedTexts, remnants: [],
  };
}

/**
 * Merge with next on a row whose next caption can join it: no word changes or moves; rows of two
 * utterances join them, their words in time order (a speaker who cut in has words between).
 */
function mergeOperation(rand: Random, seed: number, step: number, document: EditorDocument, rows: readonly CaptionRowModel[]): Operation | null {
  const candidates = rows.filter((row) => row.next && row.mergeBlocked === null);
  if (candidates.length === 0) return null;
  const row = rand.pick(candidates);
  const next = row.next!;
  const slice = document.transcriptSlice;
  const { utterance } = row.source;
  const expectedTexts = next.utterance === utterance ? slice.map((line) => line.text) : slice.flatMap((line, at) => {
    if (at === utterance + 1) return [];
    if (at !== utterance) return [line.text];
    const second = slice[at + 1]!;
    const words = [...line.words, ...second.words].sort((left, right) => left.startSec - right.startSec);
    return [words.length > 0 ? joinTranscriptWords(words) : joinTranscriptWords([{ word: line.text }, { word: second.text }])];
  });
  return {
    label: `seed ${seed} step ${step}: Merge ${JSON.stringify(row.source)} "${row.text}" with next ${JSON.stringify(next)}`,
    command: { type: "merge-next", slice, row: row.source, next },
    markers: [], matched: new Set(), untimed: new Set(row.source.words.length === 0 ? [utterance, next.utterance] : []), expectedTexts, remnants: [],
    picked: [...row.source.words.map((at) => slice[utterance]!.words[at]!), ...next.words.map((at) => slice[next.utterance]!.words[at]!)],
  };
}

/** The invariants broken by the operations on one seed's document, as readable lines. */
function invariantFailures(seed: number, mode: Mode = "overlap", observe?: (document: EditorDocument, key: string) => void): string[] {
  const rand = random(seed);
  const failures: string[] = [];
  const interrupting = mode === "interrupt";
  let document = generatedDocument(rand, mode === "uncut" ? null : random(seed ^ 0x5bd1e995), interrupting || mode === "overlap" ? random(seed ^ 0x27d4eb2f) : null, interrupting ? random(seed ^ 0x165667b1) : null);
  // Merges as operations, from their own PRNG, so a seed pinned before them keeps its operations.
  const mergeRand = interrupting ? random(seed ^ 0x85ebca6b) : null;
  // Each document state's key in BASE_FAULTS: the generated document, then one per operation.
  let state = 0;
  const stateKey = () => `${seed}${MODE_SUFFIX[mode]}.${state++}`;
  const baseKey = stateKey();
  observe?.(document, baseKey);
  const baseFail = (invariant: string, detail: string) => failures.push(`seed ${seed} base (${invariant}): ${detail}`);
  const baseRows = captionRows(document, "en");
  checkCopy(document, baseRows, baseFail);
  checkEveryWord(document, baseRows, baseFail, baseKey);
  for (let step = 0; step < 2; step++) {
    const rows = captionRows(document, "en");
    const operation = mergeRand && mergeRand.next() < 0.3 ? mergeOperation(mergeRand, seed, step, document, rows)
      : rand.next() < 0.3 ? rowEditOperation(rand, seed, step, document, rows) : replaceOperation(rand, seed, step, document, rows);
    if (!operation) continue;
    const { label, command, markers, matched, untimed, expectedTexts, remnants } = operation;
    const fail = (invariant: string, detail: string) => failures.push(`${label} (${invariant}): ${detail}`);
    const textChanges = expectedTexts.join("\n") !== document.transcriptSlice.map((line) => line.text).join("\n");
    const actions = captionRowCommandActions(document, command);
    if (actions === "stale") {
      fail("stale", "a command read from the document was stale");
      break;
    }
    let history = createEditorHistory(document);
    for (const action of actions) history = applyWithHistory(history, action, { coalesceKey: `invariant:${seed}:${step}` });
    const after = history.present;

    // (e) an operation that changes the text is one history entry, and one undo restores the document.
    if (textChanges && (actions.length === 0 || history.past.length !== 1)) fail("e", `the text should change but the operation made ${history.past.length} history entries`);
    if (actions.length > 0 && (history.past.length !== 1 || JSON.stringify(undoEditor(history).present) !== JSON.stringify(document))) fail("e", "undo does not restore the document");

    // (a) the source is the expected one: each matched position rewritten once, each deletion gone.
    const afterTexts = after.transcriptSlice.map((line) => flat(line.text));
    if (afterTexts.join("\n") !== expectedTexts.map(flat).join("\n")) fail("a", `source ${JSON.stringify(afterTexts)} expected ${JSON.stringify(expectedTexts.map(flat))}`);

    // (b) words outside the matches keep their times, earlier operations included. A match replaced
    // with nothing can leave its punctuation ("golf." to "."), on the matched word's time.
    const current = (text: string) => markers.some((marker) => count(text, marker) > 0);
    const before = timings(document, (utterance, word) => !matched.has(`${utterance}:${word}`));
    const leftover = [...remnants];
    const kept = timings(after, (utterance, word, text) => {
      if (current(text)) return false;
      const at = leftover.indexOf(timed(after.transcriptSlice[utterance]!.words[word]!));
      if (at >= 0) leftover.splice(at, 1);
      return at < 0;
    });
    // As sets of timed words: a merge keeps the joined utterance's words in time order.
    if ([...before].sort().join(" ") !== [...kept].sort().join(" ")) fail("b", `outside words moved: ${before.join(" ")} => ${kept.join(" ")}`);

    // (c) the source words the rows showed and the operation left alone still reach the rows, words
    // that share a Word Key (start in ms) with another included.
    const afterRows = captionRows(after, "en");
    const untouched = shownWords(document, rows, (id) => matched.has(id) || (!id.includes(":") && untimed.has(Number(id))));
    const stillShown = shownWords(after, afterRows);
    const lost = [...untouched].filter(([key, times]) => (stillShown.get(key) ?? 0) < times).map(([key]) => key);
    if (lost.length > 0) fail("c", `untouched words left the rows: ${lost.join(" ")}`);
    const copy = checkCopy(after, afterRows, fail);
    const key = stateKey();
    observe?.(after, key);
    checkEveryWord(after, afterRows, fail, key);

    // (m) a merge shows the words it picked as one caption, unless a hard boundary (a scene, a cut's
    // joint) between them parts it, or another utterance's word starts among them or just before them
    // (overlapping speech, a tie: each caption hands off to the next to start).
    if (operation.picked && actions.length > 0) {
      const map = buildClipCutPlan(after.deletedRanges, { startSec: after.clipStartSec, endSec: after.clipEndSec }).map;
      const starts = operation.picked.flatMap((word) => sourceWordToEdited(map, word)?.startSec ?? []);
      const hard = [...map.segments.slice(1).map((segment) => segment.editedStartSec), ...sceneBaseAnchors(after)];
      const [from, to] = [Math.min(...starts), Math.max(...starts)];
      const picked = new Set(operation.picked.map(timed));
      const others = after.transcriptSlice.flatMap((line) => line.words.filter((word) => !picked.has(timed(word))).flatMap((word) => sourceWordToEdited(map, word)?.startSec ?? []));
      const parted = starts.length < operation.picked.length || hard.some((at) => at > from + 1e-9 && at <= to + 1e-9) ||
        others.some((at) => at > from - MIN_CAPTION_CUE_SEC && at <= to + 1e-9);
      const wanted = operation.picked.map(timed);
      const windows = [...new Set(afterRows.map((row) => `${row.startSec} ${row.endSec}`))];
      const together = windows.some((window) => {
        const shown = new Set(afterRows.filter((row) => `${row.startSec} ${row.endSec}` === window).flatMap((row) =>
          row.source.words.map((at) => timed(after.transcriptSlice[row.source.utterance]!.words[at]!))));
        return wanted.every((word) => shown.has(word));
      });
      if (!parted && !together) fail("m", `the merged words ${wanted.join(" ")} are not one caption`);
    }

    // (a) every new word reaches the rows; Copy and .txt write each
    // shown one once; SRT and VTT show it in each cue the rows show it in that lasts a millisecond (a
    // scene slice repeats it, intentionally; the files leave out a cue shorter than they can time).
    const visible = new Set(afterRows.flatMap(idsOf));
    let shownMarkers = "";
    after.transcriptSlice.forEach((line, utterance) => {
      if (line.words.length === 0 && current(line.text)) {
        if (visible.has(`${utterance}`)) shownMarkers += ` ${line.text}`;
        else fail("a", `untimed replacement "${line.text}" is not in the rows`);
      }
      line.words.forEach((word, at) => {
        if (!current(word.word)) return;
        if (visible.has(`${utterance}:${at}`)) shownMarkers += ` ${word.word}`;
        else if (sourceWordToEdited(buildClipCutPlan(after.deletedRanges, { startSec: after.clipStartSec, endSec: after.clipEndSec }).map, word)) fail("a", `replacement word "${word.word}" at ${word.startSec}-${word.endSec} is not in the rows`);
      });
    });
    const cues = deriveCaptionCues(after, { ignoreVisibility: true, language: "en" });
    const outputs = { SRT: formatSubtitles(cues, "srt"), VTT: formatSubtitles(cues, "vtt") };
    const timedRows = afterRows.filter((entry) => Math.round(entry.endSec * 1000) > Math.round(entry.startSec * 1000)).map((entry) => entry.text).join("\n");
    for (const marker of markers) {
      if (count(copy, marker) !== count(shownMarkers, marker)) fail("a", `"${marker}" ${count(copy, marker)}x in Copy, ${count(shownMarkers, marker)}x in the shown source`);
      for (const [name, text] of Object.entries(outputs)) {
        if (count(text, marker) !== count(timedRows, marker)) fail("a", `"${marker}" ${count(text, marker)}x in ${name}, ${count(timedRows, marker)}x in the rows`);
      }
    }
    document = after;
  }
  return failures;
}

describe("the base-verified exemption list", () => {
  test("was built from this cue model and harness, and lists only defined evidence", () => {
    expect({ base: BASE_FAULT_LIST.source.base, headSha256: BASE_FAULT_LIST.source.headSha256 }).toEqual({ base: "0c9b3b540", headSha256: cueModelHash() });
    expect(BASE_FAULT_LIST.source.baseSha256).toMatch(/^[0-9a-f]{64}$/);
    const malformed = Object.entries(BASE_FAULTS).flatMap(([key, entries]) =>
      (/^\d+[ocu]?\.\d+$/.test(key) ? entries.split(" ") : [entries]).filter((entry) => !BASE_FAULT_ENTRY.test(entry)).map((entry) => `${key}: ${entry}`));
    expect(malformed).toEqual([]);
  });
});

describe("transcript operations on seeded random documents", () => {
  test(
    `${DOCUMENTS} documents and the seeds a sweep found keep every invariant through Replace All, Apply and row edits`,
    () => {
      // The cue model settles short cues in steps, capped so that one that cannot settle still exports
      // (it warns), and repairs a cue list out of time order (it warns): neither ever happens.
      const warn = console.warn;
      const unsettled: unknown[] = [];
      console.warn = (...args: unknown[]) => (/caption_short_cues_unsettled|caption_cue_order_repaired/.test(String(args[0])) ? unsettled.push(args[0]) : warn(...args));
      try {
        expect(sweepRuns(DOCUMENTS).flatMap(([seed, mode]) => invariantFailures(seed, mode))).toEqual([]);
      } finally {
        console.warn = warn;
      }
      expect(unsettled).toEqual([]);
    },
    Math.max(5_000, DOCUMENTS * 20),
  );
});
