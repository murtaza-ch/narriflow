import { describe, expect, test } from "bun:test";
import {
  applyEditorAction,
  applyWithHistory,
  captionPresetSchema,
  captionWordKey,
  createEditorHistory,
  editorDocumentSchema,
  joinTranscriptWords,
  studioEditsSchema,
  undoEditor,
  type EditorDocument,
  type TranscriptUtterance,
} from "@narriflow/validators";
import { captionRowCommandActions, type CaptionRowCommand } from "./subtitle-row-commands";
import { deriveCaptionCues, formatSubtitles } from "@narriflow/composition-plan";
import { midWordSceneDocument, untimedSceneDocument } from "./transcript/transcript-fixture";
import { captionRows } from "./transcript/transcript-rows";
import { normalizeSearchQuery, searchOccurrences } from "./transcript/transcript-search";
import { transcriptFileText, transcriptPlainText } from "./transcript/transcript-export";
import { occurrenceSpans, sourceSpanEdits, sourceUtterances } from "./transcript/transcript-source";

type Word = [word: string, startSec: number, endSec: number];

function utterance(index: number, words: Word[], speaker = 0): TranscriptUtterance {
  return {
    index, speaker, speakerLabel: `Speaker ${speaker + 1}`, startSec: words[0]![1], endSec: words.at(-1)![2],
    text: joinTranscriptWords(words.map(([word]) => ({ word }))), confidence: 1,
    words: words.map(([word, startSec, endSec]) => ({ word, startSec, endSec, confidence: 1 })),
  };
}

function documentOf(lines: TranscriptUtterance[], extra: Partial<EditorDocument["studioEdits"]> = {}): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: 12, captionPreset: captionPresetSchema.parse({ wordsPerCue: 3, textTransform: "none" }),
    transcriptSlice: lines,
    studioEdits: studioEditsSchema.parse({ framing: { mode: "center" }, ...extra }),
    brollUrl: null, deletedRanges: [],
  });
}

// "team" sits in several captions, twice in one utterance.
const TEAM = [
  utterance(0, [["The", 1.0, 1.2], ["team", 1.25, 1.5], ["threw", 1.55, 1.8], ["a", 1.85, 1.9], ["party", 2.0, 2.4], ["for", 2.45, 2.6], ["the", 2.65, 2.75], ["whole", 2.8, 3.1], ["team.", 3.15, 3.6]]),
  utterance(1, [["The", 4.0, 4.3], ["team", 4.35, 4.6], ["came.", 4.65, 5.0]], 1),
];
// At 3 words per cue: "We threw" / "a huge party" / "for the whole team." / "Everyone came."
const PARTY = [
  utterance(0, [["We", 1.0, 1.2], ["threw", 1.25, 1.5], ["a", 1.55, 1.6], ["huge", 1.65, 1.9], ["party", 2.0, 2.4], ["for", 2.45, 2.6], ["the", 2.65, 2.75], ["whole", 2.8, 3.1], ["team.", 3.15, 3.6]]),
  utterance(1, [["Everyone", 4.0, 4.5], ["came.", 4.55, 5.0]], 1),
];

const key = (sec: number) => captionWordKey(sec);
function actionsOf(document: EditorDocument, command: CaptionRowCommand) {
  const actions = captionRowCommandActions(document, command);
  if (actions === "stale") throw new Error("stale command");
  return actions;
}
const run = (document: EditorDocument, command: CaptionRowCommand) => actionsOf(document, command).reduce(applyEditorAction, document);
const texts = (document: EditorDocument, language = "en") => captionRows(document, language).map((row) => row.text);

/** The Replace command for the occurrences of `find` (every one, or the one at `only`), as Apply and Apply to all build it. */
function replaceAll(document: EditorDocument, find: string, replacement: string, language = "en", only?: number): CaptionRowCommand {
  const slice = document.transcriptSlice;
  const rows = captionRows(document, language);
  const occurrences = searchOccurrences(rows, normalizeSearchQuery(find));
  const sources = sourceUtterances(slice, rows);
  const edits = sourceSpanEdits(sources, occurrenceSpans(slice, sources, rows, only === undefined ? occurrences : [occurrences[only]!]), replacement);
  return { type: "replace", slice, edits: edits.map(({ row, text }) => ({ row, text })) };
}

const timing = (doc: EditorDocument) => doc.transcriptSlice.map((line) => line.words.map((word) => [word.word, word.startSec, word.endSec]));

describe("Replace", () => {
  test("Apply to all over several captions is one undo step and re-times only the matched words", () => {
    const document = documentOf(TEAM);
    const command = replaceAll(document, "TEAM", "big crew");
    expect(command.type === "replace" && command.edits.length).toBe(3);
    const actions = actionsOf(document, command);
    let history = createEditorHistory(document);
    for (const action of actions) history = applyWithHistory(history, action, { coalesceKey: "caption-row:1" });
    expect(history.past).toHaveLength(1);
    expect(undoEditor(history).present).toBe(document);

    const replaced = history.present;
    expect(replaced.transcriptSlice.map((line) => line.text)).toEqual(["The big crew threw a party for the whole big crew.", "The big crew came."]);
    // Each "team" becomes two words in its own time; every other word keeps its time.
    expect(timing(replaced)).toEqual([
      [["The", 1.0, 1.2], ["big", 1.25, 1.375], ["crew", 1.375, 1.5], ...timing(document)[0]!.slice(2, 8), ["big", 3.15, 3.375], ["crew.", 3.375, 3.6]],
      [["The", 4.0, 4.3], ["big", 4.35, 4.475], ["crew", 4.475, 4.6], ["came.", 4.65, 5.0]],
    ]);
  });

  test("the same number of words keeps every Word Key, word time and the caption's emoji", () => {
    const document = documentOf(TEAM, { captionEmojis: { [key(4.65)]: { id: "party", word: "came." } } });
    const command = replaceAll(document, "team", "crew");
    const actions = actionsOf(document, command);
    expect(actions.map((action) => action.type)).toEqual(["setTranscriptSlice"]);
    const replaced = actions.reduce(applyEditorAction, document);
    const keyed = (doc: EditorDocument) => doc.transcriptSlice.map((line) => line.words.map((word) => [key(word.startSec), word.startSec, word.endSec]));
    expect(keyed(replaced)).toEqual(keyed(document));
    expect(replaced.transcriptSlice.map((line) => line.text)).toEqual(["The crew threw a party for the whole crew.", "The crew came."]);
    expect(replaced.studioEdits.captionEmojis).toEqual(document.studioEdits.captionEmojis);
  });

  test("an Urdu match typed with Arabic letters replaces the Urdu letters it found", () => {
    const document = documentOf([
      utterance(0, [["پوری", 1.0, 1.3], ["ٹیم", 1.35, 1.6], ["کو", 1.65, 1.8], ["یہ", 1.85, 2.0], ["بہت", 2.05, 2.3], ["پسند", 2.35, 2.7], ["آیا", 2.75, 3.0]]),
      utterance(1, [["سچ", 4.0, 4.2], ["کہوں", 4.25, 4.5], ["تو", 4.55, 4.7], ["یہ", 4.75, 4.9], ["جادو", 4.95, 5.3], ["جیسا", 5.35, 5.6], ["لگا", 5.65, 6.0]], 1),
    ]);
    // Arabic yeh and heh in the query; Farsi yeh and heh goal in the text.
    const replaced = run(document, replaceAll(document, "يه", "وہ", "ur"));
    expect(replaced.transcriptSlice.map((line) => line.text)).toEqual(["پوری ٹیم کو وہ بہت پسند آیا", "سچ کہوں تو وہ جادو جیسا لگا"]);
    expect(replaced.transcriptSlice.map((line) => line.words.map((word) => word.startSec))).toEqual(document.transcriptSlice.map((line) => line.words.map((word) => word.startSec)));
  });

  test("replacing with nothing removes the matched text; a caption left empty goes", () => {
    const document = documentOf(PARTY);
    expect(texts(document)).toEqual(["We threw", "a huge party", "for the whole team.", "Everyone came."]);
    // Only "huge" goes; the words keep their times, so the plan groups the gap it leaves as a pause.
    const removed = run(document, replaceAll(document, "huge", ""));
    expect(removed.transcriptSlice.map((line) => line.text)).toEqual(["We threw a party for the whole team.", "Everyone came."]);
    expect(timing(removed)[0]).toEqual(timing(document)[0]!.filter(([word]) => word !== "huge"));
    expect(texts(removed)).toEqual(["We threw a", "party", "for the whole team.", "Everyone came."]);
    const emptied = run(document, replaceAll(document, "everyone came.", ""));
    expect(emptied.transcriptSlice).toHaveLength(1);
    expect(texts(emptied)).toEqual(["We threw", "a huge party", "for the whole team."]);
  });

  test("a merged caption stays merged, as a row edit keeps it", () => {
    const document = documentOf(PARTY);
    const rows = captionRows(document, "en");
    const merged = run(document, { type: "merge-next", slice: document.transcriptSlice, row: rows[1]!.source, next: rows[1]!.next! });
    expect(texts(merged)).toEqual(["We threw", "a huge party for the whole team.", "Everyone came."]);
    const replaced = run(merged, replaceAll(merged, "huge", "really huge"));
    expect(texts(replaced)).toEqual(["We threw", "a really huge party for the whole team.", "Everyone came."]);
    expect(replaced.studioEdits.captionMerges).toEqual(merged.studioEdits.captionMerges);
    // A merged caption's last word re-timed into two words: the entry follows to the new last word.
    const longer = run(merged, replaceAll(merged, "team.", "crew members."));
    expect(texts(longer)).toEqual(["We threw", "a huge party for the whole crew members.", "Everyone came."]);
    expect(Object.values(longer.studioEdits.captionMerges ?? {})).toEqual([key(3.375)]);
    // Its first word deleted: the entry starts at the next word.
    const shorter = run(merged, replaceAll(merged, "a huge", ""));
    expect(texts(shorter)).toEqual(["We threw", "party for the whole team.", "Everyone came."]);
    expect(shorter.studioEdits.captionMerges).toEqual({ [key(2.0)]: key(3.15) });
  });

  describe("a scene inserted inside a word", () => {
    const document = midWordSceneDocument();
    const spoken = (doc: EditorDocument) => doc.transcriptSlice.map((line) => line.text);

    test("both rows show the word, and both match it", () => {
      expect(texts(document).slice(0, 2)).toEqual(["the biggest mistake people", "people"]);
      expect(searchOccurrences(captionRows(document, "en"), normalizeSearchQuery("people")).map(({ row }) => row)).toEqual([0, 1]);
    });

    test("Replace All rewrites the source word once, with more words than it had, and the scene still cuts its cue", () => {
      const replaced = run(document, replaceAll(document, "people", "other people"));
      expect(spoken(replaced)).toEqual(["the biggest mistake other people make is waiting until they feel ready today"]);
      expect(replaced.transcriptSlice[0]!.words.map((word) => word.word)).toEqual(["the", "biggest", "mistake", "other", "people", "make", "is", "waiting", "until", "they", "feel", "ready", "today"]);
      // The words keep their time order, and the scene still cuts the new "people": both rows show it, either side of the scene.
      const starts = replaced.transcriptSlice[0]!.words.map((word) => word.startSec);
      expect(starts).toEqual([...starts].sort((left, right) => left - right));
      const rows = captionRows(replaced, "en");
      const [before, after] = [rows.findIndex((row) => row.endSec === 1.7), rows.findIndex((row) => row.startSec === 3.7)];
      expect(after).toBe(before + 1);
      expect([rows[before]!.text.split(" ").at(-1), rows[after]!.text.split(" ")[0]]).toEqual(["people", "people"]);
    });

    test("Apply on either row's match rewrites the word once", () => {
      for (const only of [0, 1]) {
        expect(spoken(run(document, replaceAll(document, "people", "other people", "en", only)))).toEqual(["the biggest mistake other people make is waiting until they feel ready today"]);
      }
    });

    test("a match on one side only still rewrites just its own text", () => {
      expect(spoken(run(document, replaceAll(document, "mistake people", "error folks")))).toEqual(["the biggest error folks make is waiting until they feel ready today"]);
      expect(spoken(run(document, replaceAll(document, "biggest", "worst")))).toEqual(["the worst mistake people make is waiting until they feel ready today"]);
    });
  });

  describe("Apply on one match next to a mid-word scene", () => {
    const document = midWordSceneDocument();
    const timesOf = (doc: EditorDocument) => doc.transcriptSlice[0]!.words.map((word) => [word.word, word.startSec, word.endSec] as const);
    const original = timesOf(document);
    /** The first cue after the 2 s scene at 1.7 s, as each subtitle file writes it: its start and text. */
    function firstCueAfterScene(doc: EditorDocument, format: "srt" | "vtt") {
      const file = formatSubtitles(deriveCaptionCues(doc, { ignoreVisibility: true, language: "en" }), format);
      const cues = [...file.matchAll(/(\d\d):(\d\d):(\d\d)[,.](\d{3}) --> [^\n]+\n([^\n]+)/g)].map((m) => ({
        startSec: Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000,
        text: m[5]!,
      }));
      return cues.find((cue) => cue.startSec >= 3.7);
    }
    // [find, which occurrence, replacement, the words the edit leaves, the first cue after the scene]
    const cases: [string, number, string, (readonly [string, number, number])[], { startSec: number; text: string }][] = [
      // The second "people", after the scene, and the first, before it: the same source word.
      ...[1, 0].flatMap((only): [string, number, string, (readonly [string, number, number])[], { startSec: number; text: string }][] => [
        ["people", only, "", original.filter(([word]) => word !== "people"), { startSec: 3.8, text: "MAKE" }],
        ["people", only, "real people", [...original.slice(0, 3), ["real", 1.4, 1.575], ["people", 1.575, 1.75], ...original.slice(4)], { startSec: 3.7, text: "PEOPLE" }],
      ]),
      // Words wholly before and wholly after the scene.
      ["mistake", 0, "", original.filter(([word]) => word !== "mistake"), { startSec: 3.7, text: "PEOPLE" }],
      ["mistake", 0, "big mistake", [...original.slice(0, 2), ["big", 1, 1.175], ["mistake", 1.175, 1.35], ...original.slice(3)], { startSec: 3.7, text: "PEOPLE" }],
      ["make", 0, "", original.filter(([word]) => word !== "make"), { startSec: 3.7, text: "PEOPLE" }],
      ["make", 0, "often make", [...original.slice(0, 4), ["often", 1.8, 1.975], ["make", 1.975, 2.15], ...original.slice(5)], { startSec: 3.7, text: "PEOPLE" }],
    ];
    for (const [find, only, replacement, words, cue] of cases) {
      test(`"${find}" (match ${only}) to "${replacement}" re-times only the words it covers`, () => {
        const replaced = run(document, replaceAll(document, find, replacement, "en", only));
        const rounded = (list: readonly (readonly [string, number, number])[]) => list.map(([word, start, end]) => [word, Math.round(start * 1000) / 1000, Math.round(end * 1000) / 1000]);
        expect(rounded(timesOf(replaced))).toEqual(rounded(words));
        for (const format of ["srt", "vtt"] as const) {
          const after = firstCueAfterScene(replaced, format);
          expect([after?.startSec, after?.text.split(" ")[0]]).toEqual([cue.startSec, cue.text]);
        }
      });
    }
  });

  test("an untimed utterance a scene cut in two is replaced once, and the next utterance stays", () => {
    const document = untimedSceneDocument();
    expect(texts(document)).toEqual(["Delete me", "Delete me", "Keep this"]);
    const spoken = (doc: EditorDocument) => doc.transcriptSlice.map((line) => line.text);
    expect(spoken(run(document, replaceAll(document, "delete me", "")))).toEqual(["Keep this"]);
    expect(spoken(run(document, replaceAll(document, "delete", "Remove")))).toEqual(["Remove me", "Keep this"]);
    expect(spoken(run(document, replaceAll(document, "delete me", "", "en", 1)))).toEqual(["Keep this"]);
  });

  test("two words with the same start are both kept and each replaced on its own", () => {
    const document = midWordSceneDocument({ biggestStartsWithThe: true });
    const words = (doc: EditorDocument) => doc.transcriptSlice[0]!.words.map((word) => word.word).join(" ");
    expect(words(run(document, replaceAll(document, "mistake", "error")))).toBe("the biggest error people make is waiting until they feel ready today");
    expect(words(run(document, replaceAll(document, "biggest", "largest")))).toBe("the largest mistake people make is waiting until they feel ready today");
    expect(words(run(document, replaceAll(document, "the", "a", "en", 0)))).toBe("a biggest mistake people make is waiting until they feel ready today");
  });

  test("new words are bounded by the next kept word's start, so they stay in order before it", () => {
    // "mistake" (1.0-1.35) is overlapped by the next word, which starts at 1.2: three words share 1.0-1.2.
    const document = documentOf([utterance(0, [["We", 0.2, 0.5], ["made", 0.6, 0.9], ["mistake", 1.0, 1.35], ["after", 1.2, 1.5], ["all", 1.6, 1.9]])]);
    const onePerCue = { ...document, captionPreset: { ...document.captionPreset, wordsPerCue: 1 } };
    const replaced = run(onePerCue, replaceAll(onePerCue, "mistake", "a big mistake"));
    const rounded = (doc: EditorDocument) => timing(doc)[0]!.map(([word, start, end]) => [word, Math.round((start as number) * 1000) / 1000, Math.round((end as number) * 1000) / 1000]);
    expect(rounded(replaced)).toEqual([["We", 0.2, 0.5], ["made", 0.6, 0.9], ["a", 1.0, 1.067], ["big", 1.067, 1.133], ["mistake", 1.133, 1.2], ["after", 1.2, 1.5], ["all", 1.6, 1.9]]);
    expect(texts(replaced)).toEqual(["We", "made", "a", "big", "mistake", "after", "all"]);
  });

  test("a replacement capped to less than a millisecond by the next start keeps its matched range", () => {
    // The second "lima" starts 1 ms after the first: the cap leaves the first replacement 4.847-4.848 s.
    const document = documentOf([utterance(0, [["lima", 4.847, 5.008], ["lima", 4.848, 5.273]])]);
    expect(texts(document)).toEqual(["lima lima"]);
    const replaced = run(document, replaceAll(document, "lima", "zq zr zs"));
    const ms = (sec: number) => Math.round(sec * 1000) / 1000;
    expect(replaced.transcriptSlice[0]!.words.map((word) => [word.word, ms(word.startSec), ms(word.endSec)])).toEqual([
      ["zq zr zs", 4.847, 5.008],
      ["zq", 4.848, 4.99],
      ["zr", 4.99, 5.131],
      ["zs", 5.131, 5.273],
    ]);
    const rows = captionRows(replaced, "en");
    const outputs = {
      rows: rows.map((row) => row.text).join("\n"),
      copy: transcriptPlainText(replaced.transcriptSlice, rows),
      txt: transcriptFileText(replaced, rows, "txt", "en"),
      srt: transcriptFileText(replaced, rows, "srt", "en"),
      vtt: transcriptFileText(replaced, rows, "vtt", "en"),
    };
    const counted = (text: string) => ["zq", "zr", "zs"].map((word) => text.toLowerCase().split(/[^a-z]+/).filter((entry) => entry === word).length);
    for (const [name, text] of Object.entries(outputs)) expect([name, counted(text)]).toEqual([name, [2, 2, 2]]);
  });

  describe("a longer replacement next to an overlapping or tied start", () => {
    // Four words per cue would hide the problem: two per cue puts the new words in cues of their own.
    const twoPerCue = (doc: EditorDocument, biggestStartSec: number): EditorDocument => ({
      ...doc,
      captionPreset: { ...doc.captionPreset, wordsPerCue: 2 },
      transcriptSlice: doc.transcriptSlice.map((line) => ({ ...line, words: line.words.map((word, at) => (at === 1 ? { ...word, startSec: biggestStartSec } : word)) })),
    });
    const lower = (text: string) => text.toLowerCase();
    const count = (text: string, word: string) => lower(text).split(/[^a-z]+/).filter((entry) => entry === word).length;
    for (const [label, biggestStartSec] of [["overlapping", 0.25], ["equal", 0.2]] as const) {
      test(`${label} starts: Apply keeps every new word in the rows, SRT, VTT, Copy and .txt`, () => {
        const document = twoPerCue(midWordSceneDocument(), biggestStartSec);
        // Words that start together count as one word in a cue, so equal starts leave room for "mistake".
        expect(texts(document)[0]).toBe(biggestStartSec === 0.2 ? "the biggest mistake" : "the biggest");
        const replaced = run(document, replaceAll(document, "the", "one two three four", "en", 0));
        const starts = replaced.transcriptSlice[0]!.words.map((word) => word.startSec);
        expect(starts).toEqual([...starts].sort((left, right) => left - right));
        // Words outside the match keep their times. With 0.05 s before "biggest" the new text is one timed
        // word; with none it keeps the matched word's own range, and composition bounds its cue.
        const created = replaced.transcriptSlice[0]!.words.filter((word) => /one|two|three|four/.test(word.word));
        expect(created.map((word) => [word.word, word.startSec, word.endSec])).toEqual([["one two three four", 0.2, biggestStartSec === 0.2 ? 0.55 : biggestStartSec]]);
        expect(timing(replaced)[0]!.filter(([word]) => !/one|two|three|four/.test(word as string))).toEqual(timing(document)[0]!.slice(1));
        const rows = captionRows(replaced, "en");
        const sources = sourceUtterances(replaced.transcriptSlice, rows);
        const files = {
          rows: rows.map((row) => row.text).join("\n"),
          srt: transcriptFileText(replaced, rows, "srt", "en"),
          vtt: transcriptFileText(replaced, rows, "vtt", "en"),
          copy: transcriptPlainText(replaced.transcriptSlice, rows),
          txt: transcriptFileText(replaced, rows, "txt", "en"),
        };
        for (const [name, text] of Object.entries(files)) {
          for (const word of ["one", "two", "three", "four", "biggest"]) expect([name, word, count(text, word) > 0]).toEqual([name, word, true]);
        }
        expect(count(files.copy, "three")).toBe(1);
        expect(lower(files.copy).startsWith("one two three four biggest mistake people")).toBe(true);
        expect(sources[0]!.text.startsWith("one two three four biggest")).toBe(true);
      });
    }
  });

  test("deleting the earlier of two words with one start leaves a merge that ends on the later one", () => {
    // One word per cue; "mistake" and "people" start together, and "the" to "people" is merged.
    const document = documentOf(
      [utterance(0, [["the", 0.2, 0.55], ["biggest", 0.6, 0.95], ["mistake", 1.4, 1.75], ["people", 1.4, 1.75], ["make", 1.8, 2.15], ["it", 2.2, 2.5]])],
      { captionMerges: { [key(0.2)]: key(1.4) } },
    );
    const onePerCue = { ...document, captionPreset: { ...document.captionPreset, wordsPerCue: 1 } };
    expect(texts(onePerCue)).toEqual(["the biggest mistake people", "make", "it"]);
    const removed = run(onePerCue, replaceAll(onePerCue, "mistake", ""));
    expect(texts(removed)).toEqual(["the biggest people", "make", "it"]);
    expect(removed.studioEdits.captionMerges).toEqual({ [key(0.2)]: key(1.4) });
    // The endpoint itself deleted: the merge ends on the word before it.
    const endGone = run(onePerCue, replaceAll(onePerCue, "people", ""));
    expect(texts(endGone)).toEqual(["the biggest mistake", "make", "it"]);
    // An edit beside the merge leaves it alone.
    const beside = run(onePerCue, replaceAll(onePerCue, "make", "often make"));
    expect(beside.studioEdits.captionMerges).toEqual(onePerCue.studioEdits.captionMerges);
    expect(texts(beside)).toEqual(["the biggest mistake people", "often", "make", "it"]);
  });

  test("Replace All deletes each match where speech overlaps, whatever order the rows list them in", () => {
    // An untimed utterance starts before the one listed before it, so its row comes first; deleting
    // both "alpha"s empties both utterances and must leave "delta delta" alone.
    const untimed: TranscriptUtterance = { index: 1, speaker: 0, speakerLabel: "Speaker 1", startSec: 1.158, endSec: 1.885, text: "alpha", confidence: 1, words: [] };
    const document = documentOf([utterance(0, [["alpha", 1.294, 1.483]], 1), untimed, utterance(2, [["delta", 2.02, 2.434], ["delta", 2.598, 2.894]])]);
    const slice = document.transcriptSlice;
    const rows = captionRows(document, "en").map((row) => row.source);
    expect(rows.slice(0, 2)).toEqual([{ utterance: 1, words: [] }, { utterance: 0, words: [0] }]);
    const actions = captionRowCommandActions(document, { type: "replace", slice, edits: rows.slice(0, 2).map((row) => ({ row, text: "" })) });
    if (actions === "stale") throw new Error("stale");
    expect(actions.reduce(applyEditorAction, document).transcriptSlice.map((line) => line.text)).toEqual(["delta delta"]);
  });

  test("words that no longer exist are skipped; edits read from another transcript, or none, are no action", () => {
    const document = documentOf(PARTY);
    const slice = document.transcriptSlice;
    const command: CaptionRowCommand = { type: "replace", slice, edits: [{ row: { utterance: 0, words: [0, 1] }, text: "They threw" }, { row: { utterance: 5, words: [0] }, text: "x" }] };
    expect(texts(run(document, command))[0]).toBe("They threw");
    expect(captionRowCommandActions(document, { type: "replace", slice, edits: [] })).toEqual([]);
  });

  test("edits read from another transcript are stale, not an empty change", () => {
    const document = documentOf(PARTY);
    const command = replaceAll(document, "huge", "big");
    expect(command.type === "replace" && command.edits.length).toBe(1);
    // The panel read the transcript before an undo (or another edit) replaced it.
    const changed = run(document, replaceAll(document, "party", "bash"));
    expect(captionRowCommandActions(changed, command)).toBe("stale");
    expect(captionRowCommandActions(document, command)).not.toBe("stale");
  });
});
