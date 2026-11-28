import { describe, expect, test } from "bun:test";
import { deriveCaptionCues, formatSubtitles } from "@narriflow/composition-plan";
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
import { normalizeSearchQuery, searchOccurrences } from "./transcript-search";
import { occurrenceSpans, sourceSpanEdits, sourceUtterances } from "./transcript-source";

// Seeded random documents through Replace All and Apply, checked against the invariants Replace,
// Copy and .txt promise. A failure names its seed: `invariantFailures(seed)` replays it.

const DOCUMENTS = 400;
const FIRST_SEED = 20261128;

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
const REPLACEMENTS = ["", "zq", "zq zr zs", "zq zr zs zt zu zv zw"];
const MARKERS = ["zq", "zr", "zs", "zt", "zu", "zv", "zw"];
const round = (sec: number) => Math.round(sec * 1000) / 1000;

/**
 * Utterances with timed and untimed words, tied and overlapping starts, pauses; Scene Blocks between
 * and inside words; 1-5 words per cue; and a few captions merged by hand.
 */
function generatedDocument(rand: Random): EditorDocument {
  const slice: TranscriptUtterance[] = [];
  let t = 0.2;
  const utterances = 1 + rand.int(4);
  for (let index = 0; index < utterances; index++) {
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
        // Tied with the previous start, inside the previous word, or after it.
        const startSec = round(
          previous && roll < 0.15 ? previous.startSec : previous && roll < 0.3 ? previous.startSec + (previous.endSec - previous.startSec) * rand.next() : t,
        );
        const endSec = round(startSec + 0.12 + rand.next() * 0.4);
        const punctuation = rand.next() < 0.15 ? rand.pick([",", "."]) : "";
        words.push({ word: rand.pick(VOCABULARY) + punctuation, startSec, endSec, confidence: 1 });
        t = Math.max(t, endSec) + (rand.next() < 0.15 ? 0.7 + rand.next() * 0.5 : 0.02 + rand.next() * 0.25);
      }
      slice.push({ ...base, startSec: words[0]!.startSec, endSec: Math.max(...words.map((word) => word.endSec)), text: joinTranscriptWords(words), words });
    }
    t += rand.next() < 0.3 ? 0.7 + rand.next() * 0.6 : 0.05 + rand.next() * 0.3;
  }
  const clipEndSec = round(t + 1);
  const timed = slice.flatMap((line) => line.words);
  const anchors = Array.from({ length: rand.int(3) }, () => {
    const word = timed.length > 0 && rand.next() < 0.5 ? rand.pick(timed) : null;
    return round(word ? (word.startSec + word.endSec) / 2 : 0.1 + rand.next() * (clipEndSec - 0.2));
  });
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
    const actions = captionRowCommandActions(merged, { type: "merge-next", row: row.address, next: row.next! });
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

/** Every word `keep` takes, with its start and end, in source order. */
function timings(document: EditorDocument, keep: (utterance: number, word: number, text: string) => boolean): string[] {
  return document.transcriptSlice.flatMap((line, utterance) =>
    line.words.flatMap((word, at) => (keep(utterance, at, word.word) ? [`${word.word}@${word.startSec}-${word.endSec}`] : [])),
  );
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

/** The invariants broken by the operations on one seed's document, as readable lines. */
function invariantFailures(seed: number): string[] {
  const rand = random(seed);
  const failures: string[] = [];
  let document = generatedDocument(rand);
  checkCopy(document, captionRows(document, "en"), (invariant, detail) => failures.push(`seed ${seed} base (${invariant}): ${detail}`));
  for (let step = 0; step < 2; step++) {
    const rows = captionRows(document, "en");
    const withText = rows.filter((row) => row.text.trim() !== "");
    if (withText.length === 0) break;
    const row = rand.pick(withText);
    const candidates = row.text.split(/\s+/).map((word) => word.replace(/[^a-z]/g, "")).filter((word) => VOCABULARY.includes(word));
    if (candidates.length === 0) continue;
    const query = rand.pick(candidates);
    const replacement = rand.pick(REPLACEMENTS);
    const occurrences = searchOccurrences(rows, normalizeSearchQuery(query));
    const single = rand.next() < 0.5 ? rand.int(occurrences.length) : null;
    const chosen = single === null ? occurrences : [occurrences[single]!];
    const label = `seed ${seed} step ${step}: ${single === null ? "Replace All" : `Apply #${single}`} "${query}" -> "${replacement}"`;
    const fail = (invariant: string, detail: string) => failures.push(`${label} (${invariant}): ${detail}`);

    // The oracle: the source words the chosen matches cover (a word shown on two rows is one), and
    // how many matches that is. An untimed utterance is its text: Replace All takes every match in it.
    const replaced = new Set<string>();
    const untimed = new Set<number>();
    for (const occurrence of chosen) {
      const shown = rows[occurrence.row]!;
      const line = document.transcriptSlice[shown.source.utterance]!;
      if (shown.source.words.length === 0) {
        untimed.add(shown.source.utterance);
        continue;
      }
      const position = shown.source.words.findIndex((_, at) => joinTranscriptWords(shown.source.words.slice(0, at + 1).map((word) => line.words[word]!)).length > occurrence.start);
      replaced.add(`${shown.source.utterance}:${shown.source.words[position]!}`);
    }
    const expected = replaced.size + [...untimed].reduce((sum, utterance) => sum + (single === null ? count(document.transcriptSlice[utterance]!.text, query) : 1), 0);

    const slice = document.transcriptSlice;
    const sources = sourceUtterances(slice, rows);
    const edits = sourceSpanEdits(sources, occurrenceSpans(slice, sources, rows, chosen), replacement);
    const command: CaptionRowCommand = { type: "replace", slice, edits: edits.map(({ row: target, text }) => ({ row: target, text })) };
    const actions = captionRowCommandActions(document, command);
    if (actions === "stale") {
      fail("stale", "a command read from the document was stale");
      break;
    }
    let history = createEditorHistory(document);
    for (const action of actions) history = applyWithHistory(history, action, { coalesceKey: `invariant:${seed}:${step}` });
    const after = history.present;

    // (e) one undo restores the document.
    if (actions.length > 0 && (history.past.length !== 1 || JSON.stringify(undoEditor(history).present) !== JSON.stringify(document))) fail("e", "undo does not restore the document");

    // (b) words outside the matches keep their times.
    // A match replaced with nothing leaves the punctuation around it ("golf." to "."), on the matched word's time.
    const unmarked = (text: string) => !MARKERS.some((marker) => count(text, marker) > 0) && /[a-z]/.test(text);
    const before = timings(document, (utterance, word, text) => !replaced.has(`${utterance}:${word}`) && unmarked(text));
    const kept = timings(after, (_utterance, _word, text) => unmarked(text));
    if (before.join(" ") !== kept.join(" ")) fail("b", `outside words moved: ${before.join(" ")} => ${kept.join(" ")}`);

    // (a) each replacement word once per match in the source, Copy and .txt; shown in the rows, SRT and VTT.
    const afterRows = captionRows(after, "en");
    const copy = checkCopy(after, afterRows, fail);
    const copyBefore = transcriptPlainText(document.transcriptSlice, rows);
    const sourceText = (doc: EditorDocument) => doc.transcriptSlice.map((line) => line.text).join(" ");
    const cues = deriveCaptionCues(after, { ignoreVisibility: true, language: "en" });
    const files = { rows: afterRows.map((entry) => entry.text).join("\n"), SRT: formatSubtitles(cues, "srt"), VTT: formatSubtitles(cues, "vtt") };
    for (const word of replacement.split(" ").filter(Boolean)) {
      const added = count(sourceText(after), word) - count(sourceText(document), word);
      if (added !== expected) fail("a", `"${word}" added ${added}x to the source, expected ${expected}`);
      const copied = count(copy, word) - count(copyBefore, word);
      if (copied !== expected) fail("a", `"${word}" added ${copied}x to Copy, expected ${expected}`);
      for (const [name, text] of Object.entries(files)) {
        if (count(text, word) < expected) fail("a", `"${word}" ${count(text, word)}x in ${name}, expected at least ${expected}`);
      }
    }
    document = after;
  }
  return failures;
}

describe("transcript operations on seeded random documents", () => {
  test(`${DOCUMENTS} documents keep every invariant through Replace All and Apply`, () => {
    const failures = Array.from({ length: DOCUMENTS }, (_, at) => invariantFailures(FIRST_SEED + at)).flat();
    expect(failures).toEqual([]);
  });
});
