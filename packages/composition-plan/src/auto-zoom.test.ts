import { describe, expect, test } from "bun:test";
import {
  type AnimationBlock,
  captionPresetSchema,
  type EditorDocument,
  editorDocumentSchema,
  type SourceRange,
  studioAnimationsSchema,
  studioEditsSchema,
} from "@narriflow/validators";
import { AUTO_ZOOM_RULES, planAutoZoomBlocks, type PlanAutoZoomInput } from "./auto-zoom";
import { planClipComposition } from "./clip-composition-plan";
import { layoutEvidenceFixture } from "./layout-evidence.fixtures";
import type { CompositionSeam } from "./seams";

const EPS = 1e-6;
const WORD_SEC = 0.3;
const WORD_GAP_SEC = 0.05;

const counterId = () => {
  let next = 0;
  return () => `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`;
};

interface Line {
  readonly text: string;
  /** Silence after the sentence; default 0.5 s, under the 0.6 s that makes a sentence start a candidate. */
  readonly pauseSec?: number;
}

/** One utterance per line: words of 0.3 s with 0.05 s between them. A 5-word line lasts 1.7 s. */
function speak(lines: readonly Line[], leadSec = 0) {
  let at = leadSec;
  const utterances = lines.map((line, index) => {
    const startSec = at;
    const words = line.text.split(" ").map((word) => {
      const entry = { word, startSec: at, endSec: at + WORD_SEC, confidence: null };
      at += WORD_SEC + WORD_GAP_SEC;
      return entry;
    });
    const endSec = words[words.length - 1]!.endSec;
    at = endSec + (line.pauseSec ?? 0.5);
    return {
      index,
      speaker: 0,
      speakerLabel: "Speaker 1",
      startSec,
      endSec,
      text: line.text,
      confidence: null,
      words,
    };
  });
  return { utterances, endSec: at };
}

/** `count` five-word sentences on a 2.2 s stride (1.7 s of speech, 0.5 s of pause). `""` leaves out sentence punctuation. */
const sentences = (count: number, punctuation = ".", overrides: Record<number, Partial<Line>> = {}): Line[] =>
  Array.from({ length: count }, (_, index) => ({
    // A letter tag, never a digit: a digit would make every sentence a figure.
    text: `this is plain sentence ${String.fromCharCode(97 + (index % 26), 97 + (Math.floor(index / 26) % 26))}${punctuation}`,
    ...overrides[index],
  }));

const startOf = (document: EditorDocument, utterance: number) => Math.round(document.transcriptSlice[utterance]!.startSec * 1000) / 1000;

function documentOf(input: {
  lines: readonly Line[];
  durationSec?: number;
  emphasisWords?: string[];
  deleted?: SourceRange[];
  sceneBlocks?: unknown[];
  blocks?: AnimationBlock[];
  /** Silence before the first word. */
  leadSec?: number;
}): EditorDocument {
  const spoken = speak(input.lines, input.leadSec);
  return editorDocumentSchema.parse({
    version: 1,
    clipStartSec: 0,
    clipEndSec: input.durationSec ?? Math.ceil(spoken.endSec),
    captionPreset: captionPresetSchema.parse({}),
    transcriptSlice: spoken.utterances,
    studioEdits: studioEditsSchema.parse({
      animations: { autoZoom: { enabled: true, style: "slow-push" }, blocks: input.blocks ?? [] },
    }),
    brollUrl: null,
    deletedRanges: input.deleted ?? [],
    sceneBlocks: input.sceneBlocks ?? [],
    ...(input.emphasisWords ? { emphasisWords: input.emphasisWords } : {}),
  });
}

const seam = (editedSec: number, transitionSec?: number, compositionSec = editedSec): CompositionSeam => ({
  sourceMs: Math.round(editedSec * 1000),
  editedSec,
  compositionSec,
  kind: "layout",
  leftSec: 10,
  rightSec: 10,
  eligible: true,
  blockedBy: null,
  maxDurationSec: 5,
  transition: transitionSec ? { type: "flash-black", durationSec: transitionSec, source: "auto" } : null,
});

function plan(
  document: EditorDocument,
  style: PlanAutoZoomInput["style"] = "slow-push",
  extra: Partial<PlanAutoZoomInput> & { seams?: CompositionSeam[] } = {},
) {
  const { seams, ...rest } = extra;
  return planAutoZoomBlocks({
    document,
    plan: { seams: seams ?? [] },
    style,
    newId: counterId(),
    ...rest,
  });
}

const valid = (blocks: AnimationBlock[]) =>
  studioAnimationsSchema.safeParse({ autoZoom: { enabled: true, style: "slow-push" }, blocks }).success;

const gaps = (blocks: readonly AnimationBlock[]) => blocks.slice(1).map((block, i) => block.startSec - blocks[i]!.endSec);

const colorSceneBlock = (id: string, anchorSec: number) => ({
  id,
  schemaVersion: 1 as const,
  anchorSec,
  durationSec: 2,
  content: { kind: "color" as const, color: "#111827" },
  motion: { entrance: "none" as const, exit: "none" as const },
  templateSnapshot: null,
});

const manualBlock = (startSec: number, endSec: number): AnimationBlock => ({
  id: "11111111-1111-4111-8111-111111111111",
  type: "cross-fade",
  startSec,
  endSec,
  auto: false,
});

const starts = (blocks: readonly AnimationBlock[]) => blocks.map((block) => block.startSec);

describe("planAutoZoomBlocks", () => {
  test("is deterministic, with ids from the injected counter, and the result is a valid animation list", () => {
    const document = documentOf({ lines: sentences(20, "!"), emphasisWords: ["plain"] });
    const first = plan(document);
    expect(plan(document)).toEqual(first);
    expect(first.length).toBeGreaterThan(0);
    expect(first.map((block) => block.id)).toEqual(
      first.map((_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`),
    );
    expect(first.every((block) => block.auto && block.type === "slow-push")).toBe(true);
    expect(valid(first)).toBe(true);
  });

  test("the budget is round(duration / 12) in 1..8", () => {
    const count = (seconds: number) =>
      plan(documentOf({ lines: sentences(Math.ceil(seconds / 2.2), "!"), durationSec: seconds })).length;
    expect(count(12)).toBe(1);
    expect(count(36)).toBe(3);
    expect(count(60)).toBe(5);
    expect(count(96)).toBe(8);
    expect(count(300)).toBe(8);
  });

  test("the hook (first sentence) is chosen over every other candidate", () => {
    const document = documentOf({ lines: sentences(4, "!"), emphasisWords: ["sentence"] });
    expect(starts(plan(document))).toEqual([0]);
  });

  test("emphasis outranks a figure, and a figure outranks an earlier plain exclamation", () => {
    // Budget 2 over 24 s. Besides the hook there are plain exclamations from 13.2 s, a figure at idx 7 (15.4 s) and an
    // emphasis sentence at idx 9 (19.8 s).
    const lines = sentences(12, "!", { 7: { text: "it grew by 50 percent" }, 9: { text: "this is real growth today" } });
    const document = documentOf({ lines, durationSec: 24, emphasisWords: ["growth"] });
    expect(starts(plan(document, "punch-in"))).toEqual([0, startOf(document, 9)]);
    const noEmphasis = documentOf({ lines, durationSec: 24 });
    expect(starts(plan(noEmphasis, "punch-in"))).toEqual([0, startOf(noEmphasis, 7)]);
  });

  test("a 2-word emphasis unit matches as a phrase, case-insensitively, and only when adjacent in order", () => {
    const lines = sentences(8, ".", {
      3: { text: "this was Really Important stuff" },
      6: { text: "important really mattered here today" },
    });
    const document = documentOf({ lines, durationSec: 24, emphasisWords: ["really important"] });
    expect(starts(plan(document, "punch-in"))).toEqual([0, startOf(document, 3)]);
  });

  test("emphasis matching folds Urdu letter forms", () => {
    // The transcript spells the word with an Arabic kaf; the stored emphasis word uses the Urdu kaf.
    const lines = sentences(8, ".", { 5: { text: "یہ ایک كتاب ہے آج" } });
    const document = documentOf({ lines, durationSec: 24, emphasisWords: ["کتاب"] });
    expect(starts(plan(document, "punch-in"))).toEqual([0, startOf(document, 5)]);
  });

  test("an unpunctuated transcript splits on pauses of 0.6 s and more", () => {
    const lines = sentences(24, "").map((line) => ({ ...line, pauseSec: 1.3 }));
    const document = documentOf({ lines });
    const blocks = plan(document, "punch-in");
    // Every sentence start follows a 1.3 s pause, so each is a candidate.
    expect(blocks.length).toBeGreaterThan(1);
    // Continuous speech (pauses under 0.6 s) is one sentence: only the hook.
    expect(starts(plan(documentOf({ lines: sentences(24, "") }), "punch-in"))).toEqual([0]);
  });

  test("a flat-score clip spreads one block per time bucket instead of clustering at the start", () => {
    // 24 sentences at a 3 s stride, all with the same score but the hook: 72 s, budget 6, buckets of 12 s.
    const lines = sentences(24, "").map((line) => ({ ...line, pauseSec: 1.3 }));
    const document = documentOf({ lines });
    const blocks = plan(document, "punch-in");
    expect(blocks).toHaveLength(6);
    expect(blocks.map((block) => Math.floor(block.startSec / 12))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(starts(blocks)[0]).toBe(0);
    // Each bucket's earliest candidate.
    expect(starts(blocks)).toEqual([0, 12, 24, 36, 48, 60]);
  });

  test("inside a bucket the best weak candidate wins, then the earliest", () => {
    // Budget 2 over 24 s. Bucket 1 (12..24 s) has a pause-only sentence at idx 6 (13.2 s, score 1) before "!" sentences
    // at idx 8 (17.6 s) and idx 10 (22 s), both score 2: the earliest "!" wins.
    const lines = sentences(12, ".", {
      6: { pauseSec: 0.5, text: "this one follows a pause" },
      8: { text: "this is plain sentence ok!" },
      10: { text: "this is plain sentence ko!" },
    });
    lines[5] = { ...lines[5]!, pauseSec: 1 };
    const document = documentOf({ lines, durationSec: 24 });
    expect(starts(plan(document, "punch-in"))).toEqual([0, startOf(document, 8)]);
  });

  test("mixed: two close strong candidates are both picked and the weak ones land in empty buckets", () => {
    // Budget 4 over 49 s (buckets of 12.25 s). Strong: the hook (0 s) and an emphasis sentence at idx 3 (6.6 s), both in
    // bucket 0. Weak "!" sentences: idx 5 (11 s, bucket 0), idx 12 (26.4 s, bucket 2), idx 17 (37.4 s) and idx 20 (44 s,
    // both bucket 3). Bucket 0 already holds a pick, bucket 1 has no weak candidate, so the weak picks are the first
    // candidates of buckets 2 and 3, not the earlier idx 5.
    const bang = { text: "this is plain sentence ok!" };
    const lines = sentences(22, ".", {
      3: { text: "this is real growth today" },
      5: bang,
      12: bang,
      17: bang,
      20: bang,
    });
    const document = documentOf({ lines, emphasisWords: ["growth"] });
    expect(document.clipEndSec).toBe(49);
    expect(starts(plan(document, "punch-in"))).toEqual([0, startOf(document, 3), startOf(document, 12), startOf(document, 17)]);
  });

  test("strong candidates fill the budget before any weak one, wherever they are", () => {
    const script: [string, number][] = [
      ["Nobody tells you this about starting a business.", 0.5],
      ["Most founders quit in the first year.", 0.5],
      ["We almost did too.", 1],
      ["Then we hit 40000 customers in three months.", 0.5],
      ["What changed?", 0.9],
      ["We stopped building features nobody asked for.", 0.5],
      ["Talk to customers every single week.", 0.5],
      ["That is the whole secret.", 0.5],
      ["Seriously, that simple!", 0.7],
      ["So go talk to ten of them today.", 0.5],
      ["Then come tell me what you learned.", 0.5],
    ];
    const lines = script.map(([text, pauseSec]) => ({ text, pauseSec }));
    const document = documentOf({ lines, durationSec: 36, emphasisWords: ["quit", "customers"] });
    // Budget 3. Strong: the hook, "40000 customers" (figure + emphasis), "quit" and "customers". The weak "What changed?"
    // and "Seriously, that simple!" lose to them even though they sit in empty buckets.
    expect(starts(plan(document, "slow-push"))).toEqual([0, startOf(document, 3), startOf(document, 6)]);
    // Punch in leaves room for "quit" (start shifted 0.54 s) in the hook's bucket. Equal scores break by bucket
    // occupancy first: "customers" sits in an empty bucket, "quit" in the one holding the hook and the figure
    // sentence, so "customers" wins. The figure sentence (higher score) still takes the hook's bucket.
    expect(starts(plan(document, "punch-in"))).toEqual([0, startOf(document, 3), startOf(document, 6)]);
  });

  test("equal strong scores go to the emptier bucket, then the earlier time; a higher score wins whatever the bucket", () => {
    // Emphasis sentences at idx 3 (6.6 s) and idx 8 (17.6 s) tie on score, both fit after the hook; a figure at idx 5
    // (11 s) scores lower.
    const lines = sentences(16, ".", {
      3: { text: "this is real growth today" },
      5: { text: "it grew by 50 percent" },
      8: { text: "this is real growth today" },
    });
    // Budget 2 over 24 s (buckets of 12 s): idx 3 is earlier but shares the hook's bucket, so idx 8 takes the pick.
    const two = documentOf({ lines, durationSec: 24, emphasisWords: ["growth"] });
    expect(starts(plan(two, "punch-in"))).toEqual([0, startOf(two, 8)]);
    // Budget 3 over 36 s: both emphasis sentences beat the figure, whatever its bucket.
    const three = documentOf({ lines, durationSec: 36, emphasisWords: ["growth"] });
    expect(starts(plan(three, "punch-in"))).toEqual([0, startOf(three, 3), startOf(three, 8)]);
    // Without the emphasis words the figure is the only strong candidate besides the hook.
    const figureOnly = documentOf({ lines, durationSec: 36 });
    expect(starts(plan(figureOnly, "punch-in"))).toEqual([0, startOf(figureOnly, 5)]);
  });

  test("a bucket with no candidate leaves its share to the best remaining candidates", () => {
    // Only the first five sentences are exclamations: buckets 1 and 2 have nothing, so they are filled from bucket 0's
    // leftovers by score, then time, still 2 s apart.
    const lines = sentences(16, ".").map((line, index) => (index < 5 ? { ...line, text: `${line.text.slice(0, -1)}!` } : line));
    const blocks = plan(documentOf({ lines, durationSec: 36 }), "punch-in");
    expect(starts(blocks)).toEqual([0, 4.4, 8.8]);
  });

  test("a clip with no emphasisWords still gets a hook, a figure and an exclamation with a pause", () => {
    const lines = sentences(12, ".", {
      4: { text: "wait what happened there?", pauseSec: 1.3 },
      9: { text: "we sold 300 units" },
    });
    const document = documentOf({ lines, durationSec: 36 });
    expect(document.emphasisWords).toBeUndefined();
    expect(starts(plan(document, "punch-in"))).toEqual([0, startOf(document, 4), startOf(document, 9)]);
  });

  test("a '?' sentence needs a pause of 0.35 s after it", () => {
    const lines = sentences(12, ".", { 4: { text: "wait what happened there?", pauseSec: 0.2 } });
    expect(starts(plan(documentOf({ lines, durationSec: 36 }), "punch-in"))).toEqual([0]);
  });

  test("blocks are at least 2 s apart", () => {
    const blocks = plan(documentOf({ lines: sentences(60, "!") }), "slow-push");
    expect(blocks).toHaveLength(8);
    for (const gap of gaps(blocks)) expect(gap).toBeGreaterThanOrEqual(AUTO_ZOOM_RULES.gapSec - EPS);
  });

  test("the style sets the type and the length", () => {
    const document = documentOf({ lines: sentences(40, "!") });
    const punch = plan(document, "punch-in");
    const push = plan(document, "slow-push");
    expect(punch.every((block) => block.type === "punch-in")).toBe(true);
    expect(push.every((block) => block.type === "slow-push")).toBe(true);
    for (const block of punch) expect(block.endSec - block.startSec).toBeLessThanOrEqual(2 + EPS);
    for (const block of push) {
      expect(block.endSec - block.startSec).toBeGreaterThanOrEqual(2 - EPS);
      expect(block.endSec - block.startSec).toBeLessThanOrEqual(4 + EPS);
    }
    // A 1.7 s sentence: Punch in lasts the span, Slow push is stretched to its 2 s minimum.
    expect([punch[0]!.endSec - punch[0]!.startSec, push[0]!.endSec - push[0]!.startSec]).toEqual([1.7, 2]);
  });

  test("a long sentence gets its first part, capped by the style", () => {
    const long: Line = { text: Array.from({ length: 30 }, (_, i) => `word${String.fromCharCode(97 + i)}`).join(" ") };
    const document = documentOf({ lines: [long, ...sentences(3)] });
    expect(plan(document, "slow-push").map((block) => [block.startSec, block.endSec])).toEqual([[0, 4]]);
    expect(plan(document, "punch-in").map((block) => [block.startSec, block.endSec])).toEqual([[0, 2]]);
  });

  test("a block stops at a seam and never spans it", () => {
    // The hook runs 0..1.7 s; a seam at 1.2 s leaves 1.2 s before it.
    const blocks = plan(documentOf({ lines: sentences(8, "!") }), "punch-in", { seams: [seam(1.2)] });
    expect(blocks[0]).toMatchObject({ startSec: 0, endSec: 1.2 });
    for (const block of blocks) expect(block.startSec < 1.2 && block.endSec > 1.2).toBe(false);
  });

  test("a block starts after a transition window when that is within a second of its sentence", () => {
    // Budget 2 over 18 s: the second bucket (9..18 s) starts with sentence 5 at 11 s. The seam sits on it.
    const document = documentOf({ lines: sentences(8, "!") });
    const second = (windowSec: number) => starts(plan(document, "punch-in", { seams: [seam(11, windowSec)] }));
    expect(second(1)).toEqual([0, 11.5]);
    // A window that ends exactly 1 s after the sentence start still takes it.
    expect(second(2)).toEqual([0, 12]);
    // A longer window skips the sentence for the next one, which starts after it.
    expect(second(3)).toEqual([0, 13.2]);
  });

  test("a block skips B-roll, manual blocks and Scene Block anchors", () => {
    // Budget 3 over 36 s: the middle bucket (12..24 s) has sentences at 13.2, 15.4, 17.6, 19.8 and 22 s.
    // A manual block over 13..14.5 s pushes 13.2 s by 1.3 s and B-roll over 15..16.5 s pushes 15.4 s by 1.1 s: both
    // skipped. The anchor at 18 s leaves 0.4 s of 17.6 s, too short, so the block starts after the anchor.
    const document = documentOf({
      lines: sentences(16, "!"),
      durationSec: 36,
      blocks: [manualBlock(13, 14.5)],
      sceneBlocks: [colorSceneBlock("22222222-2222-4222-8222-222222222222", 18)],
    });
    const blocks = plan(document, "punch-in", { brollRanges: [{ startSec: 15, endSec: 16.5 }] });
    expect(starts(blocks)).toEqual([0, 18, 24.2]);
    for (const block of blocks) {
      expect(block.endSec <= 15 + EPS || block.startSec >= 16.5 - EPS).toBe(true);
      expect(block.endSec <= 13 + EPS || block.startSec >= 14.5 - EPS).toBe(true);
      expect(block.startSec < 18 && block.endSec > 18).toBe(false);
    }
  });

  test("a Scene Block anchor inside a sentence ends the block there", () => {
    const document = documentOf({
      lines: sentences(8, "!"),
      sceneBlocks: [colorSceneBlock("22222222-2222-4222-8222-222222222222", 1.3)],
    });
    expect(plan(document, "punch-in")[0]).toMatchObject({ startSec: 0, endSec: 1.3 });
  });

  test("a transition window is projected onto footage around an inserted Scene Block", () => {
    // Seam at 10 s with a 0.5 s window (9.75..10.25 on the composition clock). A 2 s Scene Block anchored inside the
    // window at 10.2 s (or 10.1 s) shows no footage over its part of the window, so the hook that starts at the anchor
    // is clear of it, although the unprojected window 9.75..10.25 would push the hook's start 0.05 s late.
    for (const anchorSec of [10.2, 10.1]) {
      const document = documentOf({
        lines: [{ text: "go now friend" }],
        leadSec: anchorSec,
        durationSec: Math.round((anchorSec + 1) * 10) / 10,
        sceneBlocks: [colorSceneBlock("22222222-2222-4222-8222-222222222222", anchorSec)],
      });
      const blocks = plan(document, "punch-in", { seams: [seam(10, 0.5)] });
      expect(blocks.map((block) => [block.startSec, block.endSec])).toEqual([[anchorSec, Math.round((anchorSec + 1) * 10) / 10]]);
    }
  });

  test("a Scene Block inserted before a seam moves the seam's window on the composition clock, not on footage", () => {
    // Scene Block over 9.8..11.8 s on the composition clock; the seam at edited 10 s sits at composition 12 s, window
    // 11.75..12.25. Footage in the window is composition 11.8..12.25, edited 9.8..10.25. A hook at edited 11.8 s is
    // nowhere near the footage window (a window read as edited time would span 11.75..12.25 and cover it).
    const document = documentOf({
      lines: [{ text: "go now friend" }],
      leadSec: 11.8,
      durationSec: 13,
      sceneBlocks: [colorSceneBlock("22222222-2222-4222-8222-222222222222", 9.8)],
    });
    const blocks = plan(document, "punch-in", { seams: [seam(10, 0.5, 12)] });
    expect(blocks.map((block) => [block.startSec, block.endSec])).toEqual([[11.8, 12.8]]);
    // The footage part of the window, edited 9.8..10.25, is still off limits: a hook at 10 s starts at its end.
    const near = documentOf({
      lines: [{ text: "go now friend" }],
      leadSec: 10,
      durationSec: 12,
      sceneBlocks: [colorSceneBlock("22222222-2222-4222-8222-222222222222", 9.8)],
    });
    expect(plan(near, "punch-in", { seams: [seam(10, 0.5, 12)] }).map((block) => [block.startSec, block.endSec])).toEqual([[10.25, 11.25]]);
  });

  test("manual blocks count against the stored cap of 40 animation blocks", () => {
    // 130 s of "!" sentences; manual blocks every 3 s from 5 s leave the hook and the tail free.
    const manual = (count: number): AnimationBlock[] =>
      Array.from({ length: count }, (_, index) => ({
        id: `00000000-0000-4000-8000-1${String(index).padStart(11, "0")}`,
        type: "cross-fade" as const,
        startSec: 5 + index * 3,
        endSec: 6 + index * 3,
        auto: false,
      }));
    const lines = sentences(60, "!");
    for (const count of [38, 39, 40]) {
      const blocks = manual(count);
      const document = documentOf({ lines, durationSec: 130, blocks });
      const auto = plan(document, "punch-in");
      expect(auto).toHaveLength(Math.min(8, 40 - count));
      const merged = [...blocks, ...auto].sort((a, b) => a.startSec - b.startSec);
      expect(
        studioAnimationsSchema.safeParse({ autoZoom: { enabled: true, style: "punch-in" }, blocks: merged }).success,
      ).toBe(true);
    }
  });

  test("a very short clip gives zero or one block without crashing", () => {
    expect(plan(documentOf({ lines: [{ text: "hello there friend!" }], durationSec: 1.5 })).length).toBeLessThanOrEqual(1);
    expect(plan(documentOf({ lines: [{ text: "hi!" }], durationSec: 0.5 }))).toEqual([]);
    expect(plan(documentOf({ lines: [], durationSec: 2 }))).toEqual([]);
    const two = plan(documentOf({ lines: [{ text: "wow look at this" }], durationSec: 2 }));
    expect(two).toHaveLength(1);
    expect(valid(two)).toBe(true);
  });

  test("words in deleted ranges do not count and the blocks are in edited time", () => {
    // Sentence 1 (source 2.2..3.9) is deleted; sentence 4 (source 8.8) lands at edited 6.6.
    const lines = sentences(12, ".", { 4: { text: "this is real growth today" } });
    const document = documentOf({ lines, durationSec: 26, deleted: [{ startSec: 2, endSec: 4.2 }], emphasisWords: ["growth"] });
    expect(starts(plan(document, "punch-in"))).toEqual([0, 6.6]);
  });

  test("the language lets number words count as figures", () => {
    const lines = sentences(12, ".", { 4: { text: "we lost three million dollars" } });
    const document = documentOf({ lines, durationSec: 24 });
    expect(starts(plan(document, "punch-in"))).toEqual([0]);
    expect(starts(plan(document, "punch-in", { language: "en" }))).toEqual([0, startOf(document, 4)]);
  });
});

describe("planAutoZoomBlocks over a real composition plan", () => {
  const SOURCE = { identity: "source:auto-zoom", kind: "video" as const, width: 1920, height: 1080 };
  const TARGET = { id: "vertical", aspectRatio: "9:16" as const, width: 1080, height: 1920 };
  const BROLL = [{ startSec: 8, endSec: 11 }];

  function run(style: PlanAutoZoomInput["style"]) {
    const base = documentOf({
      lines: sentences(20, "!"),
      durationSec: 60,
      deleted: [{ startSec: 36, endSec: 38 }],
      blocks: [manualBlock(14, 16.5)],
      sceneBlocks: [colorSceneBlock("22222222-2222-4222-8222-222222222222", 30)],
    });
    const document = editorDocumentSchema.parse({
      ...base,
      studioEdits: { ...base.studioEdits, transitions: { auto: { enabled: true, type: "flash-black" }, seams: [] } },
    });
    const result = planClipComposition({
      document,
      source: SOURCE,
      evidence: {
        layout: layoutEvidenceFixture({
          sourceIdentity: SOURCE.identity,
          document,
          range: { startSec: 0, endSec: 100 },
          scenes: [
            { startSec: 0, endSec: 20 },
            { startSec: 20, endSec: 45 },
            { startSec: 45, endSec: 100 },
          ],
        }),
      },
      assets: {
        backgroundImage: { state: "missing" },
        broll: {
          state: "available",
          placements: BROLL.map((range, index) => ({ id: `broll-${index}`, ref: `broll:${index}`, kind: "video" as const, ...range })),
        },
      },
      targets: [TARGET],
    });
    if (result.status === "invalid") throw new Error(result.error.code);
    return {
      plan: result.plan,
      blocks: planAutoZoomBlocks({ document, plan: result.plan, style, newId: counterId(), brollRanges: BROLL }),
    };
  }

  test("avoids transition windows, B-roll, Scene Blocks and manual blocks, and never crosses a seam", () => {
    for (const style of ["punch-in", "slow-push"] as const) {
      const { plan: composed, blocks } = run(style);
      expect(composed.seams.map((entry) => entry.editedSec)).toEqual([20, 36, 43]);
      expect(composed.seams.every((entry) => entry.transition !== null)).toBe(true);
      expect(blocks.length).toBe(5);
      expect(valid(blocks)).toBe(true);
      for (const block of blocks) {
        expect(block.endSec - block.startSec).toBeGreaterThanOrEqual(AUTO_ZOOM_RULES.minBlockSec - EPS);
        for (const entry of composed.seams) {
          expect(block.startSec < entry.editedSec - EPS && block.endSec > entry.editedSec + EPS).toBe(false);
          const half = entry.transition!.durationSec / 2;
          expect(block.endSec <= entry.editedSec - half + EPS || block.startSec >= entry.editedSec + half - EPS).toBe(true);
        }
        for (const range of BROLL) expect(block.endSec <= range.startSec + EPS || block.startSec >= range.endSec - EPS).toBe(true);
        expect(block.endSec <= 14 + EPS || block.startSec >= 16.5 - EPS).toBe(true);
        expect(block.startSec < 30 && block.endSec > 30).toBe(false);
      }
      for (const gap of gaps(blocks)) expect(gap).toBeGreaterThanOrEqual(AUTO_ZOOM_RULES.gapSec - EPS);
    }
  });
});
