"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Box, Flex } from "@chakra-ui/react";
import type { TranscriptUtterance } from "@narriflow/validators";
import { toaster } from "@narriflow/ui/components/toaster";
import { useStudio } from "../studio-shell";
import { StudioCaptionEmojiLines, StudioParagraphEmojis, StudioRowEmojiButtons } from "../emoji/studio-caption-emojis";
import { CaptionRowList, type CaptionRowActions, type RowEmojiSlot } from "./caption-rows";
import { ParagraphRowList, type ParagraphEmojiSlot, type ParagraphRowActions } from "./paragraph-rows";
import { saveBlob } from "@/lib/download";
import { TranscriptHeader, type TranscriptViewMode } from "./transcript-header";
import { TRANSCRIPT_FILE_TYPES, transcriptFileName, transcriptFileText, transcriptPlainText, type TranscriptFileFormat } from "./transcript-export";
import { captionRows, paragraphRows, type CaptionRowModel, type ParagraphRowModel } from "./transcript-rows";
import { normalizeSearchQuery, searchMatches, searchOccurrences, type SearchMatchRef, type SearchOccurrence } from "./transcript-search";
import { occurrenceSpans, sourceSpanEdits, sourceUtterances } from "./transcript-source";
import { useActiveRow, useFollowActiveRow } from "./use-active-row";
import { WordView } from "./word-view";
import { useSpeechCleanup } from "../speech-cleanup/speech-cleanup-provider";
import { SpeechCleanupTranscript } from "../speech-cleanup/speech-cleanup-transcript";

// The Studio's transcript panel, after Vizard's "Edit subtitles": Sentence lists one row per caption
// on the video, Paragraph groups utterances under their start times, Word shows running text for
// cutting. No speaker labels: speakers still drive layouts and caption styles.

const captionEmoji: RowEmojiSlot = (row, direction) => <StudioRowEmojiButtons spans={row.spans} direction={direction} />;
const paragraphEmoji: ParagraphEmojiSlot = (row, direction, part) => <StudioParagraphEmojis spans={row.spans} direction={direction} part={part} />;

/** Shown under Replace when the transcript changed between the search and the replace. */
const STALE_REPLACE_NOTICE = "The transcript changed. Search again to replace.";
/** Shown when the transcript changed between showing a caption row and its command: nothing was changed. */
const STALE_ROW_NOTICE = { title: "The transcript changed", description: "Nothing was changed. Try again on the updated caption." } as const;

function noticeIfStale(outcome: "applied" | "stale") {
  if (outcome === "stale") toaster.create({ type: "error", ...STALE_ROW_NOTICE });
}

/** A gap between captions shorter than this keeps the caption before it highlighted. */
const CAPTION_GAP_HOLD_SEC = 1;

/** The caption rows of the current document, kept as the same objects where unchanged. */
function useCaptionRows(language: string | null): readonly CaptionRowModel[] {
  const { editorDocument } = useStudio("editorDocument");
  const previous = useRef<CaptionRowModel[]>([]);
  const { transcriptSlice, deletedRanges, sceneBlocks, captionPreset, censorSegments, clipStartSec, clipEndSec, studioEdits } = editorDocument;
  const merges = studioEdits.captionMerges;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the grouping reads only these fields; emoji and other edits leave the rows alone.
  return useMemo(() => {
    previous.current = captionRows(editorDocument, language, previous.current);
    return previous.current;
  }, [transcriptSlice, deletedRanges, sceneBlocks, captionPreset, censorSegments, clipStartSec, clipEndSec, merges, language]);
}

interface ViewProps<Row> {
  readonly rows: readonly Row[];
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly readOnly: boolean;
  readonly language: string | null;
  readonly query: string;
  readonly activeMatch: SearchMatchRef | null;
}

function SentenceView({ rows, slice, scrollRef, readOnly, language, query, activeMatch }: ViewProps<CaptionRowModel> & {
  /** The transcript `rows` were read from: each row command names its words by index into it. */
  readonly slice: readonly TranscriptUtterance[];
}) {
  const { playbackClock, seekTo, editCaptionRow, addCaptionRowAfter, deleteCaptionRow, mergeCaptionRowWithNext } = useStudio(
    "playbackClock",
    "seekTo",
    "editCaptionRow",
    "addCaptionRowAfter",
    "deleteCaptionRow",
    "mergeCaptionRowWithNext",
  );
  const active = rows[useActiveRow(playbackClock, rows, CAPTION_GAP_HOLD_SEC)]?.id ?? null;
  useFollowActiveRow(scrollRef, active);
  // Read at the command, not a dependency: a new transcript re-renders only the rows it changed.
  const shown = useRef(slice);
  useLayoutEffect(() => {
    shown.current = slice;
  }, [slice]);
  const actions = useMemo<CaptionRowActions>(
    () => ({
      seek: seekTo,
      edit: (row) => {
        // The transcript the edit began on: a commit after it changed is refused.
        const from = shown.current;
        return (text) => noticeIfStale(editCaptionRow(from, row, text));
      },
      addAfter: (row) => noticeIfStale(addCaptionRowAfter(shown.current, row)),
      remove: (row) => noticeIfStale(deleteCaptionRow(shown.current, row)),
      mergeNext: (row, next) => noticeIfStale(mergeCaptionRowWithNext(shown.current, row, next)),
    }),
    [seekTo, editCaptionRow, addCaptionRowAfter, deleteCaptionRow, mergeCaptionRowWithNext],
  );
  return <CaptionRowList rows={rows} active={active} readOnly={readOnly} language={language} query={query} activeMatch={activeMatch} actions={actions} emoji={captionEmoji} />;
}

function ParagraphView({ rows, scrollRef, readOnly, language, query, activeMatch }: ViewProps<ParagraphRowModel>) {
  const { playbackClock, seekTo, updateParagraphText } = useStudio("playbackClock", "seekTo", "updateParagraphText");
  const active = rows[useActiveRow(playbackClock, rows)]?.id ?? null;
  useFollowActiveRow(scrollRef, active);
  const actions = useMemo<ParagraphRowActions>(
    () => ({ seek: seekTo, edit: (lines, text) => updateParagraphText([...lines], text) }),
    [seekTo, updateParagraphText],
  );
  return <ParagraphRowList rows={rows} active={active} readOnly={readOnly} language={language} query={query} activeMatch={activeMatch} actions={actions} emoji={paragraphEmoji} />;
}

export function TranscriptPanel({ initialView = "sentence" }: { initialView?: TranscriptViewMode }) {
  const { clipInfo, editorDocument, duration, editingElsewhere, seekTo, replaceCaptionWords } = useStudio(
    "clipInfo",
    "editorDocument",
    "duration",
    "editingElsewhere",
    "seekTo",
    "replaceCaptionWords",
  );
  const language = clipInfo.captionLanguage;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<TranscriptViewMode>(initialView);
  const [search, setSearch] = useState("");
  // The current occurrence (-1 before the first navigation); read modulo the count, so after the
  // last one is replaced it wraps to the first.
  const [cursor, setCursor] = useState(-1);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replacement, setReplacement] = useState("");
  // Set when a replace read a transcript that changed before it landed; the next edit of either field clears it.
  const [replaceNotice, setReplaceNotice] = useState<string | null>(null);
  /** Reveal the current occurrence once the rows have caught up with an edit or a view change. */
  const revealPending = useRef(false);
  const query = normalizeSearchQuery(search);

  const captions = useCaptionRows(language);
  // Replace reads each source word once, where a scene cut a cue into two rows.
  const slice = editorDocument.transcriptSlice;
  const sources = useMemo(() => sourceUtterances(slice, captions), [slice, captions]);
  /** The source edits that replace these Sentence-view occurrences, each source word once. */
  const editsFor = useCallback(
    (found: readonly SearchOccurrence[]) => sourceSpanEdits(sources, occurrenceSpans(slice, sources, captions, found), replacement),
    [captions, replacement, slice, sources],
  );
  const paragraphsPrevious = useRef<ParagraphRowModel[]>([]);
  const paragraphs = useMemo(() => {
    if (view !== "paragraph") return paragraphsPrevious.current;
    paragraphsPrevious.current = paragraphRows(editorDocument, captions, duration, paragraphsPrevious.current);
    return paragraphsPrevious.current;
  }, [view, editorDocument, captions, duration]);
  // Every row stays in the list; matches are marked in place.
  const shown: readonly (CaptionRowModel | ParagraphRowModel)[] = view === "paragraph" ? paragraphs : captions;
  const occurrences = useMemo(() => searchOccurrences(shown, query), [shown, query]);
  const current = cursor < 0 || occurrences.length === 0 ? -1 : cursor % occurrences.length;
  const currentOccurrence = current >= 0 ? occurrences[current] : undefined;
  const currentRowId = currentOccurrence ? shown[currentOccurrence.row]?.id : undefined;
  const [matchStart, matchEnd] = [currentOccurrence?.start ?? -1, currentOccurrence?.end ?? -1];
  // The same object while the current occurrence holds, so only its row re-renders.
  const activeMatch = useMemo<SearchMatchRef | null>(
    () => (currentRowId === undefined ? null : { rowId: currentRowId, range: [matchStart, matchEnd] }),
    [currentRowId, matchStart, matchEnd],
  );

  const reveal = useCallback(
    (index: number) => {
      const occurrence = occurrences[index];
      const row = occurrence ? shown[occurrence.row] : undefined;
      if (!row) return;
      seekTo(row.startSec);
      scrollRef.current?.querySelector(`[data-row-key="${CSS.escape(row.id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    },
    [occurrences, seekTo, shown],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the occurrences change after a replace or a view switch.
  useEffect(() => {
    if (!revealPending.current) return;
    revealPending.current = false;
    if (current >= 0) reveal(current);
  }, [occurrences]);

  const onSearchChange = useCallback((value: string) => {
    setSearch(value);
    setCursor(-1);
    setReplaceNotice(null);
    revealPending.current = false;
  }, []);

  const onReplacementChange = useCallback((value: string) => {
    setReplacement(value);
    setReplaceNotice(null);
  }, []);

  const onStep = useCallback(
    (direction: 1 | -1) => {
      const total = occurrences.length;
      if (total === 0) return;
      const next = current < 0 ? (direction === 1 ? 0 : total - 1) : (current + direction + total) % total;
      setCursor(next);
      reveal(next);
    },
    [current, occurrences.length, reveal],
  );

  const onViewChange = useCallback((mode: TranscriptViewMode) => {
    window.getSelection()?.removeAllRanges();
    setView(mode);
    setCursor(-1);
    if (mode !== "sentence") setReplaceOpen(false);
  }, []);

  const onClose = useCallback(() => {
    setSearch("");
    setCursor(-1);
    setReplaceOpen(false);
    setReplaceNotice(null);
    revealPending.current = false;
  }, []);

  // Replace edits captions, so it lives in the Sentence view: from Paragraph the toggle switches there.
  const onToggleReplace = useCallback(() => {
    if (replaceOpen) {
      setReplaceOpen(false);
      return;
    }
    setReplaceOpen(true);
    if (view !== "sentence") {
      window.getSelection()?.removeAllRanges();
      setView("sentence");
      setCursor(0);
      revealPending.current = true;
    } else if (current < 0 && occurrences.length > 0) {
      setCursor(0);
      reveal(0);
    }
  }, [current, occurrences.length, replaceOpen, reveal, view]);

  const onApply = useCallback(() => {
    if (view !== "sentence" || occurrences.length === 0) return;
    const index = Math.max(current, 0);
    const edits = editsFor([occurrences[index]!]);
    // A replacement that holds the query keeps an occurrence here; the next one is after it.
    const next = index + searchMatches(replacement, query).length;
    if (edits.every(({ before, text }) => text === before)) {
      setCursor(next);
      reveal(next % occurrences.length);
      return;
    }
    // A stale replace changed nothing: the query, the replacement and the current match stay.
    if (replaceCaptionWords(slice, edits) === "stale") {
      setReplaceNotice(STALE_REPLACE_NOTICE);
      return;
    }
    setReplaceNotice(null);
    setCursor(next);
    revealPending.current = true;
  }, [current, editsFor, occurrences, query, replaceCaptionWords, replacement, reveal, slice, view]);

  const onApplyAll = useCallback(() => {
    if (view !== "sentence" || occurrences.length === 0) return;
    if (replaceCaptionWords(slice, editsFor(occurrences)) === "stale") {
      setReplaceNotice(STALE_REPLACE_NOTICE);
      return;
    }
    setReplaceNotice(null);
    setCursor(-1);
  }, [editsFor, occurrences, replaceCaptionWords, slice, view]);

  const plainText = useMemo(() => transcriptPlainText(slice, captions), [slice, captions]);
  const download = useCallback(
    (format: TranscriptFileFormat) => {
      const text = transcriptFileText(editorDocument, captions, format, language);
      saveBlob(new Blob([text], { type: TRANSCRIPT_FILE_TYPES[format] }), transcriptFileName(clipInfo.clipTitle, format));
    },
    [captions, clipInfo.clipTitle, editorDocument, language],
  );
  const tools = useMemo(() => ({ hasWords: plainText !== "", copyText: () => plainText, download }), [download, plainText]);
  // While Speech cleanup is open with something to review, the transcript shows that review; the
  // chosen view (and its search) come back when the panel closes.
  const cleanup = useSpeechCleanup();
  const reviewing = cleanup !== null && cleanup.open && cleanup.proposal !== null && cleanup.proposal.items.length > 0;

  return (
    <Box
      w="clamp(320px, 26vw, 480px)"
      flexShrink={0}
      h="100%"
      bg="studio.canvas"
      borderRadius="12px"
      display={{ base: "none", lg: "flex" }}
      flexDirection="column"
      overflow="hidden"
    >
      {reviewing ? <SpeechCleanupTranscript review={cleanup} /> : null}
      <Flex direction="column" flex="1" minH="0" display={reviewing ? "none" : "flex"}>
      <TranscriptHeader
        view={view}
        onViewChange={onViewChange}
        find={
          view === "word"
            ? null
            : { value: search, onChange: onSearchChange, hasQuery: query !== "", total: occurrences.length, current, onStep, onClose }
        }
        replace={
          editingElsewhere
            ? null
            : { open: replaceOpen, onToggle: onToggleReplace, value: replacement, onChange: onReplacementChange, onApply, onApplyAll, notice: replaceNotice }
        }
        tools={tools}
      />
      <Box
        ref={scrollRef}
        flex="1"
        overflowY="auto"
        overflowX="hidden"
        position="relative"
        py="4px"
        css={{
          "&::-webkit-scrollbar": { width: "4px" },
          "&::-webkit-scrollbar-track": { background: "transparent" },
          "&::-webkit-scrollbar-thumb": { background: "var(--chakra-colors-studio-raised)", borderRadius: "4px" },
        }}
      >
        {view === "word" ? (
          <WordView scrollRef={scrollRef} />
        ) : (
          <StudioCaptionEmojiLines>
            {view === "sentence" ? (
              <SentenceView rows={captions} slice={slice} scrollRef={scrollRef} readOnly={editingElsewhere} language={language} query={query} activeMatch={activeMatch} />
            ) : (
              <ParagraphView rows={paragraphs} scrollRef={scrollRef} readOnly={editingElsewhere} language={language} query={query} activeMatch={activeMatch} />
            )}
          </StudioCaptionEmojiLines>
        )}
        <Box h="32px" />
      </Box>
      </Flex>
    </Box>
  );
}
