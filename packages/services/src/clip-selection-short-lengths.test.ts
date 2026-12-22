import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { buildGenerationContentPack, type ClipLengthRange, type TranscriptUtterance } from "@narriflow/validators";
import { buildClipEditorRequest, buildSelectionAudit, deliverMergedClips, editedClipToDetectedClip, mergeEditedClips, validateClipEditorResponse, type ClipEditorRawClip } from "./clip-editor-pass";
import { clipSelectionContract } from "./clip-selection-input";
import { buildClipSelectionPlan, type ClipSelectionPlanInput, type ClipSelectionSearch } from "./clip-selection-plan";
import { plannedProposerRows } from "./clip-selection-preparation";
import fixture from "./clip-selection-short-lengths.fixture.json";

const sha256 = (value: unknown) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");

/** Repeatable numbers in [0, 1): the same source, candidates and picks on every run. */
function numbers(seed: number) {
  return () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
}

/** Sentences of 2 to 12 seconds with short pauses. */
function source(durationSec: number): TranscriptUtterance[] {
  const next = numbers(durationSec), sentences: TranscriptUtterance[] = [];
  for (let startMs = 250; startMs < (durationSec - 13) * 1000;) {
    const index = sentences.length, endMs = startMs + 2_000 + Math.round(next() * 10_000);
    const startSec = startMs / 1000, endSec = endMs / 1000, speaker = Math.floor(next() * 2), word = `Point${index}.`;
    sentences.push({ index, speaker, speakerLabel: `Speaker ${speaker + 1}`, startSec, endSec, text: word, confidence: null, words: [{ word, startSec, endSec, confidence: null }] });
    startMs = endMs + 80 + Math.round(next() * 900);
  }
  return sentences;
}

/** Everything one selection asks and decides: windows, passes, every request, each row's audit, the merge and the delivery. */
async function selectionOf(durationSec: number, clipLengthRanges: ClipLengthRange[], maxClips: number | null) {
  const utterances = source(durationSec), projectTitle = "Short lengths", sourceLanguageCode = "en";
  const input: ClipSelectionPlanInput = { projectTitle, sourceDurationSec: durationSec, sourceProbeDurationSec: durationSec, utterances, fullText: "words", speakerCount: 2, sourceLanguageCode, audienceDataLine: null,
    contentPack: { ...buildGenerationContentPack(), clipLengthRanges, maxClips } };
  const plan = buildClipSelectionPlan(input);
  if (plan.kind !== "selection") throw new Error("Expected a selection plan");
  expect(plan.searches).toHaveLength(1);
  const [search] = plan.searches as [ClipSelectionSearch], { windows } = search;
  const prompts = (await clipSelectionContract(clipLengthRanges)).systemPrompts.short!, next = numbers(7);
  const rows = plannedProposerRows(input, plan).map((row) => {
    const windowIndex = row.windowIndex % windows.length, pass = Math.floor(row.windowIndex / windows.length);
    const lines = windows[windowIndex]!.utterances;
    const rawClips = Array.from({ length: 30 }, (): ClipEditorRawClip => {
      const first = Math.floor(next() * (lines.length - 1)), last = Math.min(lines.length - 1, first + Math.floor(next() * 26));
      return { windowIndex, clip: { startSec: lines[first]!.startSec, endSec: lines[last]!.endSec, title: "Proposed", hookText: "hook", payoffText: "payoff", reasoning: `From ${first}`, category: "story",
        platformFit: ["tiktok"], hookStrength: 60, emotionalIntensity: 50, storyCompleteness: 70 } };
    });
    const request = buildClipEditorRequest({ plan, search, rawClips, projectTitle, sourceLanguageCode });
    const score = (low: number) => low + Math.floor(next() * (100 - low));
    const answer = { candidates: request.candidates.map(({ id }) => ({ candidate_id: id, point: "point", flaw: "none", duplicate_of: 0, score: 70 })),
      clips: request.candidates.map((candidate, index) => ({ rank: index + 1, candidate_id: candidate.id, start_sentence: candidate.startSentence, end_sentence: candidate.endSentence,
        payoff_sentence: candidate.endSentence - Math.floor(next() * Math.min(2, candidate.endSentence - candidate.startSentence + 1)), hook_line: "hook", why: "why", title: `Clip ${index + 1}`,
        hook_score: score(30), completeness_score: score(50), moment_score: score(40), overall_score: score(45) })) };
    const result = validateClipEditorResponse(JSON.stringify(answer), request, plan, { sourceUtterances: plan.sourceUtterances, processingStartSec: null, processingEndSec: null, sourceEdgeSec: durationSec });
    if (result.kind !== "valid") throw new Error(result.reason);
    const audit = buildSelectionAudit({ request, result, clipLengthRanges, editor: { model: "editor", reasoningEffort: "low" }, proposer: { model: "proposer", tokensUsed: 1 } });
    return { slot: row.windowIndex, startSec: row.startSec, endSec: row.endSec, proposerUser: row.userPrompt, windowIndex, pass, request, audit };
  });
  const merge = mergeEditedClips(rows, { maxClips, clipLengthRanges }), delivery = deliverMergedClips(merge.clips, { maxClips, clipLengthRanges });
  return {
    passes: plan.passes,
    proposerSystem: sha256(prompts.proposer),
    editorSystem: sha256(prompts.editor),
    // One window's request is the same in every pass.
    windows: windows.map(({ startSec, endSec }, index) => ({ startSec, endSec, proposerUser: sha256(rows[index]!.proposerUser) })),
    rows: sha256(rows.map(({ slot, startSec, endSec, proposerUser }) => [slot, startSec, endSec, proposerUser])),
    editorUser: sha256(rows.map(({ request }) => [request.userPrompt, request.maxOutputTokens, request.contextIds])),
    audits: sha256(rows.map(({ audit }) => audit)),
    merged: merge.clips.map(({ pass, windowIndex, clip }) => [pass, windowIndex, clip.startSec, clip.endSec, clip.overallScore]),
    rejected: sha256(merge.rejected),
    screened: merge.screened,
    delivered: delivery.delivered.map((item) => item.rank),
    clips: sha256(merge.clips.map((item) => editedClipToDetectedClip(item.clip, rows.find((row) => row.pass === item.pass && row.windowIndex === item.windowIndex)!.request, plan))),
  };
}

/** The fixture was written by the build before lengths over three minutes. It is never regenerated: a short choice, the
 * pair with a gap between its ranges included, must keep every request, window, pass, audit, merge and delivery. Only the
 * proposer requests' hashes were rewritten, once, when their tone line was removed: with that line back they were the old ones. */
test.each(fixture.map((item) => [`${item.durationSec} s, ${item.clipLengthRanges.join(" + ")}, limit ${item.maxClips}`, item] as const))("unchanged: %s", async (_, item) => {
  expect(await selectionOf(item.durationSec, item.clipLengthRanges as ClipLengthRange[], item.maxClips)).toEqual(item.expected as never);
});
