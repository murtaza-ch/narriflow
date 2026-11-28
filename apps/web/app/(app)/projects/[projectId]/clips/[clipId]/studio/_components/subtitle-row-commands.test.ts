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
import { captionRows, type CaptionRowModel } from "./transcript/transcript-rows";
import { normalizeSearchQuery, replacedRowTexts, searchOccurrences } from "./transcript/transcript-search";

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
const run = (document: EditorDocument, command: CaptionRowCommand) => captionRowCommandActions(document, command).reduce(applyEditorAction, document);
const texts = (document: EditorDocument, language = "en") => captionRows(document, language).map((row) => row.text);

/** The Replace command for every occurrence of `find`, as Apply to all builds it. */
function replaceAll(document: EditorDocument, find: string, replacement: string, language = "en"): CaptionRowCommand {
  const rows = captionRows(document, language);
  const edits = replacedRowTexts(rows, searchOccurrences(rows, normalizeSearchQuery(find)), replacement);
  return { type: "replace", rows: edits.map(({ row, text }) => ({ row: row.address, text })) };
}

function editEach(document: EditorDocument, find: string, replacement: string): EditorDocument {
  const rows = captionRows(document, "en");
  const edits = replacedRowTexts<CaptionRowModel>(rows, searchOccurrences(rows, normalizeSearchQuery(find)), replacement);
  return edits.reduce((current, { row, text }) => run(current, { type: "edit", row: row.address, text }), document);
}

describe("Replace", () => {
  test("Apply to all over several captions is one undo step and equals editing each caption", () => {
    const document = documentOf(TEAM);
    const command = replaceAll(document, "TEAM", "big crew");
    expect(command.type === "replace" && command.rows.length).toBeGreaterThan(1);
    const actions = captionRowCommandActions(document, command);
    let history = createEditorHistory(document);
    for (const action of actions) history = applyWithHistory(history, action, { coalesceKey: "caption-row:1" });
    expect(history.past).toHaveLength(1);
    expect(undoEditor(history).present).toBe(document);

    const replaced = history.present;
    const each = editEach(document, "team", "big crew");
    expect(replaced.transcriptSlice).toEqual(each.transcriptSlice);
    expect(replaced.studioEdits).toEqual(each.studioEdits);
    expect(replaced.transcriptSlice.map((line) => line.text)).toEqual(["The big crew threw a party for the whole big crew.", "The big crew came."]);
  });

  test("the same number of words keeps every Word Key, word time and the caption's emoji", () => {
    const document = documentOf(TEAM, { captionEmojis: { [key(4.65)]: { id: "party", word: "came." } } });
    const command = replaceAll(document, "team", "crew");
    const actions = captionRowCommandActions(document, command);
    expect(actions.map((action) => action.type)).toEqual(["setTranscriptSlice"]);
    const replaced = actions.reduce(applyEditorAction, document);
    const timing = (doc: EditorDocument) => doc.transcriptSlice.map((line) => line.words.map((word) => [key(word.startSec), word.startSec, word.endSec]));
    expect(timing(replaced)).toEqual(timing(document));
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
    expect(texts(run(document, replaceAll(document, "huge", "")))).toEqual(["We threw", "a party", "for the whole team.", "Everyone came."]);
    const emptied = run(document, replaceAll(document, "everyone came.", ""));
    expect(emptied.transcriptSlice).toHaveLength(1);
    expect(texts(emptied)).toEqual(["We threw", "a huge party", "for the whole team."]);
  });

  test("a merged caption stays merged, as a row edit keeps it", () => {
    const document = documentOf(PARTY);
    const rows = captionRows(document, "en");
    const merged = run(document, { type: "merge-next", row: rows[1]!.address, next: rows[1]!.next! });
    expect(texts(merged)).toEqual(["We threw", "a huge party for the whole team.", "Everyone came."]);
    const replaced = run(merged, replaceAll(merged, "huge", "really huge"));
    expect(texts(replaced)).toEqual(["We threw", "a really huge party for the whole team.", "Everyone came."]);
    expect(Object.keys(replaced.studioEdits.captionMerges ?? {})).toHaveLength(1);
    const each = editEach(merged, "huge", "really huge");
    expect(replaced.studioEdits).toEqual(each.studioEdits);
  });

  test("an address that no longer resolves is skipped; nothing to replace is no action", () => {
    const document = documentOf(PARTY);
    const gone = { utterance: 0, keys: [key(9.99)] };
    const command: CaptionRowCommand = { type: "replace", rows: [{ row: gone, text: "x" }, { row: captionRows(document, "en")[0]!.address, text: "They threw" }] };
    expect(texts(run(document, command))[0]).toBe("They threw");
    expect(captionRowCommandActions(document, { type: "replace", rows: [] })).toEqual([]);
  });
});
