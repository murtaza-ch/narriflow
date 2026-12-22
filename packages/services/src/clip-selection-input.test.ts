import { expect, test } from "bun:test";
import { AUDIO_EVENTS_MAX, clipLengthPolicy, contentPackSchema, DEFAULT_CAPTION_PRESET, encodePauseRanges, PAUSE_RANGES_MAX_INTERVALS, studioEditsSchema, type ClipLengthRange, type ClipSelectionEditorResult } from "@narriflow/validators";
import { CLIP_EDITOR_CHAPTER_SYSTEM_PROMPT } from "./clip-editor-prompt-chapter";
import { CLIP_EDITOR_LONG_SYSTEM_PROMPT } from "./clip-editor-prompt-long";
import { clipSelectionBytesHash, clipSelectionContract, clipSelectionContractMatches, encodeClipSelectionInput, decodeClipSelectionInput, encodeClipSelectionResult, decodeClipSelectionResult,
  clipSelectionEditorInputHash, encodeClipSelectionEditorResult, decodeClipSelectionEditorResult } from "./clip-selection-input";
import { proposerSystemPrompt } from "./clip-selection-policy";

const parent = { id: "00000000-0000-4000-8000-000000000001", projectId: "00000000-0000-4000-8000-000000000002", generation: 1, deploymentEpoch: 1, inputHash: "a".repeat(64) };
const capsule = () => ({ version: 8 as const, parent, transcript: { id: "00000000-0000-4000-8000-000000000003", generation: 1, attemptId: null, contentHash: "b".repeat(64), sourceRevision: 1, sourceAudioId: null, sourceAudioBindingHash: null },
  planning: { projectTitle: "Frozen title", contentPack: contentPackSchema.parse({ outputTypes: ["short_clip"], platformPlaybookVersion: "platform-playbook-v1" }),
    sourceDurationSec: 3600, sourceProbeDurationSec: 3600, utterances: [], fullText: "private transcript", speakerCount: 1, sourceLanguageCode: "en", audienceDataLine: "Frozen audience data" },
  editor: { captionPreset: DEFAULT_CAPTION_PRESET, studioEdits: studioEditsSchema.parse({}), sourceDurationSec: 3600, wholeSource: false,
    cleanup: { settings: { mode: "off" }, pauseRanges: null, audioEvents: null, languageCode: "en" }, emojiPicks: null, title: null, defaultScenes: { intro: null, outro: null } },
  provider: { model: "gpt-6-luna", reasoningEffort: "medium", maxOutputTokens: 32000 }, systemPrompts: { short: { proposer: "Frozen system prompt", editor: "e" } }, responseSchemaHash: "c".repeat(64),
  editorPass: { provider: { model: "gpt-6.1-terra", reasoningEffort: "low" }, userTemplate: "t", responseSchemaHash: "d".repeat(64), requestVersion: 2 } });
test("private selection input canonical bytes bind the frozen Transcript, settings, guidance and editor seed", async () => {
  const input = await encodeClipSelectionInput(capsule());
  expect(input.byteLength).toBe(input.bytes.byteLength);
  expect(await decodeClipSelectionInput(input.bytes, { sha256: input.sha256, byteLength: input.byteLength }, parent)).toEqual(capsule());
  // The storage read checked the SHA-256 of exactly these bytes, so a decode checks their length alone.
  await expect(decodeClipSelectionInput(input.bytes.subarray(1), input, parent)).rejects.toThrow("length");
  await expect(decodeClipSelectionInput(input.bytes, input, { ...parent, generation: 2 })).rejects.toThrow("lineage");
  const reordered = { ...capsule(), editor: { ...capsule().editor }, parent: { inputHash: parent.inputHash, deploymentEpoch: 1, generation: 1, projectId: parent.projectId, id: parent.id } };
  expect((await encodeClipSelectionInput(reordered)).sha256).toBe(input.sha256);
});
test("the capsule binds the clip limit and the clip lengths: changing either changes its hash", async () => {
  const chosen = async (settings: object) => (await encodeClipSelectionInput({ ...capsule(), planning: { ...capsule().planning,
    contentPack: contentPackSchema.parse({ outputTypes: ["short_clip"], platformPlaybookVersion: "platform-playbook-v1", ...settings }) } })).sha256;
  const auto = await chosen({});
  expect(new Set([auto, await chosen({ maxClips: 3 }), await chosen({ maxClips: 30 }), await chosen({ clipLengthRanges: ["under_30s"] })]).size).toBe(4);
  expect(await chosen({ maxClips: null, clipLengthRanges: ["auto"] })).toBe(auto);
  expect(await chosen({ clipLengthRanges: ["60_to_89s", "under_30s"] })).toBe(await chosen({ clipLengthRanges: ["under_30s", "60_to_89s"] }));
});
test("the contract freezes one prompt set per family in use, and a capsule missing one is refused", async () => {
  const prompts = async (clipLengthRanges: ClipLengthRange[]) => (await clipSelectionContract(clipLengthRanges)).systemPrompts;
  const all: ClipLengthRange[] = ["under_30s", "3_to_5m", "10_to_15m"];
  const [short, long, chapter, mixed] = [await prompts(["under_30s"]), await prompts(["3_to_5m"]), await prompts(["10_to_15m"]), await prompts(all)];
  expect([short, long, chapter, mixed].map((sets) => Object.keys(sets))).toEqual([["short"], ["long"], ["chapter"], ["short", "long", "chapter"]]);
  expect(mixed).toEqual({ ...short, ...long, ...chapter });
  expect(long.long).toEqual({ proposer: proposerSystemPrompt({ family: "long", lengthPolicy: clipLengthPolicy(["3_to_5m"]) }), editor: CLIP_EDITOR_LONG_SYSTEM_PROMPT });
  expect(chapter.chapter).toEqual({ proposer: proposerSystemPrompt({ family: "chapter", lengthPolicy: clipLengthPolicy(["10_to_15m"]) }), editor: CLIP_EDITOR_CHAPTER_SYSTEM_PROMPT });
  // Which lengths of a family are chosen changes the request, never the frozen prompts.
  expect(await prompts(["30_to_59s", ...all.slice(1)])).toEqual(mixed);
  const base = capsule(), contract = await clipSelectionContract(all);
  const frozen = { ...base, ...contract, editorPass: { ...base.editorPass, ...contract.editorPass },
    planning: { ...base.planning, contentPack: { ...base.planning.contentPack, clipLengthRanges: all } } };
  expect(await clipSelectionContractMatches(frozen)).toBe(true);
  // A source too short for a chapter freezes no chapter prompts.
  const tooShort = { ...frozen, planning: { ...frozen.planning, sourceDurationSec: 1199, sourceProbeDurationSec: 1199 } };
  expect([await clipSelectionContractMatches(tooShort), await clipSelectionContractMatches({ ...tooShort, systemPrompts: { ...short, ...long } })]).toEqual([false, true]);
  expect(await clipSelectionContractMatches({ ...frozen, systemPrompts: { ...short, ...long } })).toBe(false);
  expect((await encodeClipSelectionInput({ ...frozen, systemPrompts: chapter })).byteLength).toBeGreaterThan(0);
  expect(() => encodeClipSelectionInput({ ...frozen, systemPrompts: {} })).toThrow("A selection needs a prompt set");
});
test("a capsule from an older build no longer decodes, so its run can't resume under this build's lengths and passes", async () => {
  const bytes = new Uint8Array(await Bun.file(new URL("./clip-selection-input-v1.fixture.json", import.meta.url)).arrayBuffer());
  const reference = { sha256: "7cbfb4b75148f8ff4b8494a77b3f2fcf1fa44e17b9c671d9e4dc29e82a081221", byteLength: bytes.byteLength };
  expect(await clipSelectionBytesHash(bytes)).toBe(reference.sha256);
  await expect(decodeClipSelectionInput(bytes, reference, parent)).rejects.toThrow(/expected 8/);
  const previous = new TextEncoder().encode(JSON.stringify({ ...capsule(), version: 7 }));
  await expect(decodeClipSelectionInput(previous, { sha256: await clipSelectionBytesHash(previous), byteLength: previous.byteLength }, parent)).rejects.toThrow(/expected 8/);
});
test("speech cleanup's largest measurements fit the capsule with room to spare, and round-trip", async () => {
  // A three-hour source at the stored caps: 8,000 Pause Ranges (16,000 integers) and 5,000 audio events.
  const pauseRanges = encodePauseRanges(Array.from({ length: PAUSE_RANGES_MAX_INTERVALS }, (_, i) => ({ startSec: i * 1.35, endSec: i * 1.35 + 0.42 })))!;
  const audioEvents = Array.from({ length: AUDIO_EVENTS_MAX }, (_, i) => ({ startSec: i * 2, endSec: i * 2 + 1, label: "laughter" }));
  const base = capsule();
  const withCleanup = { ...base, editor: { ...base.editor, cleanup: { settings: { mode: "ai" as const, pauses: "balanced" as const, fillers: "balanced" as const, badTakes: false }, pauseRanges, audioEvents, languageCode: "en" } } };
  const [plain, measured] = [await encodeClipSelectionInput(base), await encodeClipSelectionInput(withCleanup)];
  // Under 0.5 MB together, against a 16 MiB cap that a three-hour transcript fills to about 3 MB.
  expect(measured.byteLength - plain.byteLength).toBeLessThan(512 * 1024);
  expect(await decodeClipSelectionInput(measured.bytes, measured, parent)).toEqual(withCleanup);
  // Settings outside the speech cleanup schema are refused.
  expect(() => encodeClipSelectionInput({ ...base, editor: { ...base.editor, cleanup: { ...base.editor.cleanup, settings: { mode: "ai" } } } } as never)).toThrow();
});
test("a capsule frozen before emoji picks existed decodes with no picks, so finalization keeps its paid window results", async () => {
  const { emojiPicks: _omitted, ...editor } = capsule().editor;
  const bytes = new TextEncoder().encode(JSON.stringify({ ...capsule(), editor }));
  const decoded = await decodeClipSelectionInput(bytes, { sha256: await clipSelectionBytesHash(bytes), byteLength: bytes.byteLength }, parent);
  expect(decoded.editor.emojiPicks).toBeNull();
});
test("window results salvage valid raw candidates and retain oversized optional cue evidence for the existing degradation policy", async () => {
  const binding = { parentId: parent.id, parentGeneration: 1, selectionHash: "d".repeat(64), windowIndex: 1 };
  const clip = { title: "A story", start_time: 1800, end_time: 1845, hook_text: "A hook", payoff_text: "A payoff", reasoning: "A complete story", category: "story", platform_fit: ["tiktok"],
    hook_strength: 80, emotional_intensity: 80, story_completeness_score: 95, broll_cues: Array.from({ length: 30 }, (_, index) => ({ at_sec: index, query: "A query", reason: "A reason" })) };
  const encoded = await encodeClipSelectionResult(binding, JSON.stringify({ clips: [{ title: "Invalid" }, clip] }), { tokensUsed: 123, providerRequestId: "req_test" });
  const decoded = await decodeClipSelectionResult(encoded.bytes, encoded, binding);
  expect(decoded.clips).toHaveLength(1);
  expect(decoded.clips[0]!.broll_cues).toHaveLength(30);
  expect(decoded).toMatchObject({ tokensUsed: 123, providerRequestId: "req_test", windowIndex: 1 });
  await expect(decodeClipSelectionResult(encoded.bytes, encoded, { ...binding, windowIndex: 0 })).rejects.toThrow("lineage");
});

test("only an explicitly empty list says a window holds nothing: any other answer without a usable moment is a failed attempt", async () => {
  const binding = { parentId: parent.id, parentGeneration: 1, selectionHash: "d".repeat(64), windowIndex: 1 };
  const clip = { title: "A story", start_time: 10, end_time: 55, hook_text: "A hook", payoff_text: "A payoff", reasoning: "A complete story", category: "story", platform_fit: ["tiktok"],
    hook_strength: 80, emotional_intensity: 80, story_completeness_score: 95, broll_cues: [] };
  const encode = (content: string) => encodeClipSelectionResult(binding, content, { tokensUsed: 1, providerRequestId: null });
  const empty = await encode('{"clips":[]}');
  expect((await decodeClipSelectionResult(empty.bytes, empty, binding)).clips).toEqual([]);
  const backwards = { ...clip, start_time: 55, end_time: 10 };
  for (const content of ["not json", "null", "[]", "{}", '{"clips":null}', '{"clips":{}}', JSON.stringify({ clips: [{ title: "Invalid" }] }), JSON.stringify({ clips: [backwards] })])
    await expect(encode(content)).rejects.toMatchObject({ code: "selection_proposer_result_invalid", disposition: "retryable" });
  // One usable moment is enough; the rest are dropped later, as before.
  await expect(encode(JSON.stringify({ clips: [backwards, clip, 7] }))).resolves.toBeTruthy();
});

test("window results carry Clip Emphasis Words; a missing or malformed list is stored as empty, never dropping the clip", async () => {
  const binding = { parentId: parent.id, parentGeneration: 1, selectionHash: "d".repeat(64), windowIndex: 0 };
  const clip = { title: "A story", start_time: 10, end_time: 55, hook_text: "A hook", payoff_text: "A payoff", reasoning: "A complete story", category: "story", platform_fit: ["tiktok"],
    hook_strength: 80, emotional_intensity: 80, story_completeness_score: 95, broll_cues: [] };
  const encoded = await encodeClipSelectionResult(binding, JSON.stringify({ clips: [{ ...clip, emphasis_words: ["growth", "50 percent"] }, clip, { ...clip, emphasis_words: "growth" }] }),
    { tokensUsed: 1, providerRequestId: null });
  const decoded = await decodeClipSelectionResult(encoded.bytes, encoded, binding);
  expect(decoded.clips.map((entry) => entry.emphasis_words)).toEqual([["growth", "50 percent"], [], []]);
});

const editorResult = (): ClipSelectionEditorResult => ({ version: 1, parentId: parent.id, parentGeneration: 2, selectionHash: "d".repeat(64),
  windowIndex: 4, proposerResultHash: "2".repeat(64), requestVersion: 3, inputTokens: 900, outputTokens: 100, tokensUsed: 1000, providerRequestId: "req_editor",
  audit: { version: 2, promptVersion: "v4.1", editor: { model: "editor-model", reasoningEffort: "low" }, proposer: { model: "proposer-model", tokensUsed: 10 },
    clipLengthRanges: ["auto"], contextSec: 120, delivered: 1, outcome: "delivered",
    candidates: [{ id: 1, windowIndex: 0, rawStartSec: 1, rawEndSec: 40, startSentence: 0, endSentence: 9, title: "A story", category: "story", hookStrength: 80, emotionalIntensity: 70,
      storyCompleteness: 90, reasoning: "A complete story" }],
    droppedCandidates: [], verdicts: [{ candidateId: 1, point: "The point", flaw: "none", duplicateOf: 0, score: 76 }],
    clips: [{ rank: 1, editorRank: 1, candidateId: 1, startSentence: 0, endSentence: 9, payoffSentence: 8, startSec: 0.5, endSec: 40.5, title: "A story", why: "Why it works",
      hookScore: 80, completenessScore: 90, momentScore: 70, overallScore: 76, hookMatchesOpening: true, scoreInversion: false }],
    rejected: [], rejectedTotal: 0 } });

test("an editor result round-trips and is bound to its parent, selection, request version, slot and proposer result", async () => {
  const result = editorResult();
  const encoded = await encodeClipSelectionEditorResult(result);
  const { parentId, parentGeneration, selectionHash, windowIndex, proposerResultHash, requestVersion } = result;
  const binding = { parentId, parentGeneration, selectionHash, windowIndex, proposerResultHash, requestVersion };
  expect(await decodeClipSelectionEditorResult(encoded.bytes, encoded, binding)).toEqual(result);
  for (const wrong of [
    { parentId: parent.projectId }, { parentGeneration: 1 }, { selectionHash: "e".repeat(64) }, { requestVersion: 2 },
    { windowIndex: 5 }, { proposerResultHash: "1".repeat(64) },
  ]) await expect(decodeClipSelectionEditorResult(encoded.bytes, encoded, { ...binding, ...wrong })).rejects.toThrow("lineage");
  await expect(decodeClipSelectionEditorResult(encoded.bytes.subarray(1), encoded, binding)).rejects.toThrow("length");
});

test("an editor result over 1 MiB is not encoded", async () => {
  const result = editorResult();
  result.audit.candidates[0]!.title = "a".repeat(1_048_576);
  await expect(encodeClipSelectionEditorResult(result)).rejects.toThrow("byte limit");
});

test("the editor input hash covers the selection, the request version, the editor slot and its proposer's result", async () => {
  const base = { selectionHash: "d".repeat(64), windowIndex: 4, proposerResultHash: "2".repeat(64), requestVersion: 3 };
  const hash = await clipSelectionEditorInputHash(base);
  expect(hash).toMatch(/^[a-f0-9]{64}$/);
  // A decoder binding or a result carries more fields; only the four named ones are hashed.
  expect(await clipSelectionEditorInputHash(editorResult())).toBe(hash);
  for (const changed of [{ selectionHash: "e".repeat(64) }, { requestVersion: 2 }, { windowIndex: 5 }, { proposerResultHash: "1".repeat(64) }])
    expect(await clipSelectionEditorInputHash({ ...base, ...changed })).not.toBe(hash);
});

test("five passes over six plan windows bound the slots: a proposer binds 0..29, an editor 1..59, and an audit candidate keeps its plan window 0..5", async () => {
  const binding = { parentId: parent.id, parentGeneration: 1, selectionHash: "d".repeat(64) };
  for (const windowIndex of [0, 29]) {
    const encoded = await encodeClipSelectionResult({ ...binding, windowIndex }, JSON.stringify({ clips: [] }), { tokensUsed: 1, providerRequestId: null });
    expect(await decodeClipSelectionResult(encoded.bytes, encoded, { ...binding, windowIndex })).toMatchObject({ windowIndex });
  }
  await expect(encodeClipSelectionResult({ ...binding, windowIndex: 30 }, JSON.stringify({ clips: [] }), { tokensUsed: 1, providerRequestId: null })).rejects.toThrow();
  for (const windowIndex of [1, 59]) await expect(encodeClipSelectionEditorResult({ ...editorResult(), windowIndex })).resolves.toMatchObject({ byteLength: expect.any(Number) });
  for (const windowIndex of [0, 60]) await expect(encodeClipSelectionEditorResult({ ...editorResult(), windowIndex })).rejects.toThrow();
  const withWindow = (windowIndex: number) => { const result = editorResult(); result.audit.candidates[0]!.windowIndex = windowIndex; return result; };
  await expect(encodeClipSelectionEditorResult(withWindow(5))).resolves.toMatchObject({ byteLength: expect.any(Number) });
  await expect(encodeClipSelectionEditorResult(withWindow(6))).rejects.toThrow();
});
