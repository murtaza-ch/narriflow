import { describe, expect, test } from "bun:test";
import { captionBurnInTick, deriveCaptionCues, formatSubtitles } from "@narriflow/composition-plan";
import {
  applyEditorAction,
  applyWithHistory,
  captionPresetSchema,
  createEditorHistory,
  editorDocumentSchema,
  joinTranscriptWords,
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
 * was never painted (f), or starts 1 ms apart shared one cue (g).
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
function generatedDocument(rand: Random): EditorDocument {
  const slice: TranscriptUtterance[] = [];
  let t = 0.2;
  const utterances = 1 + rand.int(4);
  for (let index = 0; index < utterances; index++) {
    // The next utterance starts on the last word of this one, as sentence-split turns do.
    const lastStart = slice.at(-1)?.words.at(-1)?.startSec;
    // Or 1-2 ms after it: distinct starts, not a tie.
    if (lastStart !== undefined && rand.next() < 0.3) t = lastStart + rand.pick([0, 0, 0.001, 0.002]);
    const speaker = rand.int(2);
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
  const anchors = Array.from({ length: rand.int(3) }, () => {
    // On a tied start or just after it, inside the tied words' turns.
    if (tiedStarts.length > 0 && rand.next() < 0.4) return round(rand.pick(tiedStarts) + rand.pick([0, 0.001, 0.002, 0.01, 0.03, 0.049]));
    const word = timed.length > 0 && rand.next() < 0.5 ? rand.pick(timed) : null;
    return round(word ? (word.startSec + word.endSec) / 2 : 0.1 + rand.next() * (clipEndSec - 0.2));
  }).filter((anchor) => anchor > 0 && anchor < clipEndSec);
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
    brollUrl: null, deletedRanges: [],
    sceneBlocks: scenes,
  });
  let merged = document;
  for (let merges = rand.int(3); merges > 0; merges--) {
    const rows = captionRows(merged, "en");
    const candidates = rows.filter((row) => row.next && row.mergeable);
    if (candidates.length === 0) break;
    const row = rand.pick(candidates);
    const actions = captionRowCommandActions(merged, { type: "merge-next", slice: merged.transcriptSlice, row: row.source, next: row.next! });
    if (actions !== "stale") merged = actions.reduce(applyEditorAction, merged);
  }
  return merged;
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

/** A row's source start in whole milliseconds: its first word's, or its untimed utterance's. */
function rowSourceMs(document: EditorDocument, row: CaptionRowModel): number {
  const line = document.transcriptSlice[row.source.utterance]!;
  return Math.round((row.source.words.length === 0 ? line.startSec : line.words[row.source.words[0]!]!.startSec) * 1000);
}

/**
 * (f) every word in the clip (one that starts before its end) reaches a row that lasts a millisecond,
 * and SRT and VTT show each word as often as those rows do; and it is burned in: it reaches a row
 * that spans a burn-in tick (an ASS centisecond, `captionBurnInTick`), which is when its cue paints.
 * Only the speech's own timing may squeeze a caption under a tick: the next caption starting at a
 * different millisecond within it, or the clip ending. Words that start together never lose theirs.
 */
function checkEveryWord(document: EditorDocument, rows: readonly CaptionRowModel[], fail: (invariant: string, detail: string) => void) {
  const lasting = rows.filter((row) => Math.round(row.endSec * 1000) > Math.round(row.startSec * 1000));
  const shown = new Set(lasting.flatMap(idsOf));
  const painted = new Set(rows.filter((row) => captionBurnInTick(row.endSec) > captionBurnInTick(row.startSec)).flatMap(idsOf));
  /** A row the next caption, starting at its own millisecond, or the clip end squeezes under a tick. */
  const squeezed = (row: CaptionRowModel, at: number) => {
    const takeover = rows.slice(at + 1).find((other) => other.startSec > row.startSec);
    return takeover === undefined || rowSourceMs(document, takeover) !== rowSourceMs(document, row);
  };
  const check = (id: string, label: string) => {
    if (!shown.has(id)) return fail("f", `${label} is in no lasting row`);
    if (painted.has(id)) return;
    const own = rows.flatMap((row, at) => (idsOf(row).includes(id) ? [{ row, at }] : []));
    if (!own.some(({ row, at }) => squeezed(row, at))) fail("f", `${label} is never burned in: its rows ${own.map(({ row }) => `${row.startSec}-${row.endSec}`).join(", ")} span no tick`);
  };
  document.transcriptSlice.forEach((line, utterance) => {
    if (line.words.length === 0) {
      if (line.startSec < document.clipEndSec && /[a-z]/.test(line.text)) check(`${utterance}`, `untimed "${line.text}"`);
      return;
    }
    line.words.forEach((word, at) => {
      if (word.startSec < document.clipEndSec && /[a-z]/.test(word.word)) check(`${utterance}:${at}`, timed(word));
    });
  });
  // (g) only words that start together share a cue: rows of two utterances over one window are one
  // tied cue, so their words start in the same millisecond (2.000 and 2.001 are not tied). Checked
  // where the cue first shows: a later scene slice of it may leave its first words out.
  const firstShown = (row: CaptionRowModel, at: number) => !rows.slice(0, at).some((earlier) => idsOf(earlier).some((id) => idsOf(row).includes(id)));
  rows.forEach((row, at) => {
    if (!firstShown(row, at)) return;
    const next = rows.findIndex((other, to) => to > at && other.source.utterance !== row.source.utterance && other.startSec === row.startSec && other.endSec === row.endSec);
    const shared = next < 0 || !firstShown(rows[next]!, next) ? undefined : rows[next]!;
    if (shared && rowSourceMs(document, shared) !== rowSourceMs(document, row)) {
      fail("g", `"${row.text}" and "${shared.text}" share a cue but start at ${rowSourceMs(document, row)} and ${rowSourceMs(document, shared)} ms`);
    }
  });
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
  if (rows.length === 0) return null;
  const row = rand.pick(rows);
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

/** The invariants broken by the operations on one seed's document, as readable lines. */
function invariantFailures(seed: number): string[] {
  const rand = random(seed);
  const failures: string[] = [];
  let document = generatedDocument(rand);
  const baseFail = (invariant: string, detail: string) => failures.push(`seed ${seed} base (${invariant}): ${detail}`);
  const baseRows = captionRows(document, "en");
  checkCopy(document, baseRows, baseFail);
  checkEveryWord(document, baseRows, baseFail);
  for (let step = 0; step < 2; step++) {
    const rows = captionRows(document, "en");
    const operation = rand.next() < 0.3 ? rowEditOperation(rand, seed, step, document, rows) : replaceOperation(rand, seed, step, document, rows);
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
    if (before.join(" ") !== kept.join(" ")) fail("b", `outside words moved: ${before.join(" ")} => ${kept.join(" ")}`);

    // (c) the source words the rows showed and the operation left alone still reach the rows, words
    // that share a Word Key (start in ms) with another included.
    const afterRows = captionRows(after, "en");
    const untouched = shownWords(document, rows, (id) => matched.has(id) || (!id.includes(":") && untimed.has(Number(id))));
    const stillShown = shownWords(after, afterRows);
    const lost = [...untouched].filter(([key, times]) => (stillShown.get(key) ?? 0) < times).map(([key]) => key);
    if (lost.length > 0) fail("c", `untouched words left the rows: ${lost.join(" ")}`);
    const copy = checkCopy(after, afterRows, fail);
    checkEveryWord(after, afterRows, fail);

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
        else if (word.startSec < after.clipEndSec) fail("a", `replacement word "${word.word}" at ${word.startSec}-${word.endSec} is not in the rows`);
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

describe("transcript operations on seeded random documents", () => {
  test(
    `${DOCUMENTS} documents and the seeds a sweep found keep every invariant through Replace All, Apply and row edits`,
    () => {
      const seeds = [...Array.from({ length: DOCUMENTS }, (_, at) => FIRST_SEED + at), ...FOUND_SEEDS, ...TICK_SEEDS];
      expect(seeds.flatMap(invariantFailures)).toEqual([]);
    },
    Math.max(5_000, DOCUMENTS * 20),
  );
});
