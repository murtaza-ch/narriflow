import type { EditorDocument, TranscriptUtterance } from "@narriflow/validators";
import {
  addCaptionRowAfter,
  deleteCaptionRow,
  followMergedWords,
  mergeCaptionRowWithNext,
  replaceCaptionRowText,
  type CaptionRow,
} from "./subtitle-lines";
import { transcriptEditActions, type TranscriptEditAction } from "./subtitle-word-carry";

// The Sentence view's row commands as document actions. The Studio and the prototype dispatch
// them the same way: under one coalesce key, so each command is one undo step.

/**
 * Each command names its rows by index into `slice`, the transcript they were read from, as the rows
 * on screen show them (`captionRows`).
 */
export type CaptionRowCommand =
  | { readonly type: "edit"; readonly slice: readonly TranscriptUtterance[]; readonly row: CaptionRow; readonly text: string }
  | { readonly type: "add-after"; readonly slice: readonly TranscriptUtterance[]; readonly row: CaptionRow }
  | { readonly type: "delete"; readonly slice: readonly TranscriptUtterance[]; readonly row: CaptionRow }
  | { readonly type: "merge-next"; readonly slice: readonly TranscriptUtterance[]; readonly row: CaptionRow; readonly next: CaptionRow }
  /** Find and replace (`sourceSpanEdits`): the source words each match covers and their new text, in source order. */
  | { readonly type: "replace"; readonly slice: readonly TranscriptUtterance[]; readonly edits: readonly { readonly row: CaptionRow; readonly text: string }[] };

type RowsDocument = Pick<EditorDocument, "transcriptSlice" | "censorSegments" | "studioEdits">;

/** The row, when every word it names is in the slice. */
const inSlice = (slice: readonly TranscriptUtterance[], row: CaptionRow) => {
  const words = slice[row.utterance]?.words;
  return words !== undefined && (row.words.length === 0) === (words.length === 0) && row.words.every((at) => words[at] !== undefined);
};

/**
 * The actions of one row command; empty when its rows are gone or nothing changes. A command read
 * from another transcript than the document's is "stale": nothing is applied, and the panel says so.
 */
export function captionRowCommandActions(document: RowsDocument, command: CaptionRowCommand): TranscriptEditAction[] | "stale" {
  if (command.slice !== document.transcriptSlice) return "stale";
  if (command.type === "replace") return replaceWordsActions(document, command.edits);
  const slice = document.transcriptSlice;
  const { row } = command;
  if (!inSlice(slice, row)) return [];
  switch (command.type) {
    case "edit": {
      const edit = replaceCaptionRowText(slice, row, command.text);
      const captionMerges = followMergedWords(document.studioEdits.captionMerges, slice[row.utterance]!.words, row, edit.rowKeys);
      const studioEdits = captionMerges === document.studioEdits.captionMerges ? document.studioEdits : withMerges(document.studioEdits, captionMerges);
      return transcriptEditActions(document, edit.lines, edit.movedKeys, studioEdits);
    }
    case "add-after":
      return transcriptEditActions(document, addCaptionRowAfter(slice, row), new Map());
    case "delete":
      return transcriptEditActions(document, deleteCaptionRow(slice, row), new Map());
    case "merge-next": {
      const merged = inSlice(slice, command.next) && mergeCaptionRowWithNext(slice, row, command.next, document.studioEdits.captionMerges);
      if (!merged) return [];
      const studioEdits = merged.merges === document.studioEdits.captionMerges ? document.studioEdits : withMerges(document.studioEdits, merged.merges);
      return transcriptEditActions(document, merged.lines, new Map(), studioEdits);
    }
  }
}

/**
 * Several word edits as one: each edit rewrites exactly its words (`replaceCaptionRowText`) on one
 * working slice, last in the source first, so an edit never moves the words of one still to come. Words outside the
 * edits keep their times.
 */
function replaceWordsActions(document: RowsDocument, edits: readonly { readonly row: CaptionRow; readonly text: string }[]): TranscriptEditAction[] {
  if (edits.length === 0) return [];
  let slice = document.transcriptSlice;
  let merges = document.studioEdits.captionMerges;
  const movedKeys = new Map<string, string>();
  // Last in the source first: rows list overlapping speech in time order, which need not be source order.
  const lastFirst = [...edits].sort((left, right) => right.row.utterance - left.row.utterance || (right.row.words[0] ?? 0) - (left.row.words[0] ?? 0));
  for (const { row, text } of lastFirst) {
    const words = slice[row.utterance]?.words;
    if (!words || row.words.some((at) => !words[at])) continue;
    const edit = replaceCaptionRowText(slice, row, text);
    merges = followMergedWords(merges, words, row, edit.rowKeys);
    for (const [from, to] of edit.movedKeys) movedKeys.set(from, to);
    slice = edit.lines;
  }
  const studioEdits = merges === document.studioEdits.captionMerges ? document.studioEdits : withMerges(document.studioEdits, merges);
  return transcriptEditActions(document, slice, movedKeys, studioEdits);
}

/**
 * A manual scene split (a timeline segment whose id has `-b`, at clip-relative seconds) between a
 * row and the next one: a merge across it is refused, as it always was.
 */
export function mergeCrossesSceneSplit(
  slice: readonly TranscriptUtterance[],
  row: CaptionRow,
  next: CaptionRow,
  segments: readonly { readonly id: string; readonly startSec: number }[],
  clipStartSec: number,
): boolean {
  const firstLine = slice[row.utterance];
  const secondLine = slice[next.utterance];
  if (!firstLine || !secondLine) return false;
  const seamStart = (firstLine.words[row.words.at(-1) ?? -1]?.endSec ?? firstLine.endSec) - clipStartSec;
  const seamEnd = (secondLine.words[next.words[0] ?? -1]?.startSec ?? secondLine.startSec) - clipStartSec;
  return segments.some((segment) => segment.id.includes("-b") && segment.startSec >= seamStart - 0.02 && segment.startSec <= seamEnd + 0.02);
}

function withMerges(edits: EditorDocument["studioEdits"], captionMerges: Readonly<Record<string, string>> | undefined): EditorDocument["studioEdits"] {
  if (captionMerges && Object.keys(captionMerges).length > 0) return { ...edits, captionMerges: { ...captionMerges } };
  const { captionMerges: _cleared, ...rest } = edits;
  return rest;
}
