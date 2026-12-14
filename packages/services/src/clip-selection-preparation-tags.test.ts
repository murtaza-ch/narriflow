import { expect, spyOn, test } from "bun:test";
import { DEFAULT_CAPTION_PRESET, selectionContentPackSchema, studioEditsSchema, type ClipSelectionInput, type TranscriptUtterance } from "@narriflow/validators";
import { tagSelection, type ClipSelectionEmojiTagger } from "./clip-selection-preparation";

const parent = { id: "00000000-0000-4000-8000-000000000001", projectId: "00000000-0000-4000-8000-000000000002", generation: 1, deploymentEpoch: 1, inputHash: "a".repeat(64) };
const utterance = (index: number, startSec: number): TranscriptUtterance => ({ index, speaker: 0, speakerLabel: "S1", startSec, endSec: startSec + 2, text: "so funny", confidence: null,
  words: [{ word: "so", startSec, endSec: startSec + 0.3, confidence: null }, { word: "funny", startSec: startSec + 0.4, endSec: startSec + 2, confidence: null }] });

function capsule(addEmojis: boolean): ClipSelectionInput {
  return { version: 2, parent, transcript: { id: "00000000-0000-4000-8000-000000000003", generation: 1, attemptId: null, contentHash: "b".repeat(64), sourceRevision: 1, sourceAudioId: null, sourceAudioBindingHash: null },
    planning: { projectTitle: "Lisbon weekend", contentPack: selectionContentPackSchema.parse({ outputTypes: ["short_clip"], clipDurationSecTarget: 45, platformPlaybookVersion: "platform-playbook-v1", addEmojis }),
      sourceDurationSec: 300, sourceProbeDurationSec: 300, utterances: [utterance(0, 0), utterance(1, 100)], fullText: "x", speakerCount: 1, sourceLanguageCode: "ur", audienceDataLine: null },
    editor: { captionPreset: DEFAULT_CAPTION_PRESET, studioEdits: studioEditsSchema.parse({}), sourceDurationSec: 300, wholeSource: false,
      cleanup: { removeSilences: false, removeFillerWords: false, quietRanges: null, languageCode: "ur", aiFillers: null }, emojiPicks: null, title: null, defaultScenes: { intro: null, outro: null } },
    provider: { model: "gpt-6-luna", reasoningEffort: "medium", maxOutputTokens: 32000 }, systemPrompt: "p", responseSchemaHash: "c".repeat(64),
    editorPass: { provider: { model: "gpt-6.1-terra", reasoningEffort: "low" }, systemPrompt: "e", userTemplate: "t", responseSchemaHash: "d".repeat(64), requestVersion: 2 } };
}

function ports(promptLine: () => Promise<string | null>) {
  const events: string[] = [];
  const deadlines: number[] = [];
  const emojiTagger: ClipSelectionEmojiTagger = { tag: async ({ deadline }) => {
    events.push("emoji");
    deadlines.push(deadline);
    return { picks: [], chunks: 1, tagged: 0, failed: 0, skipped: 0, tokensUsed: 0 };
  } };
  return {
    events, deadlines, emojiTagger,
    guidance: { promptLine: async () => { events.push("guidance:start"); const line = await promptLine(); events.push("guidance:end"); return line; } },
    releaseDatabase: async () => { events.push("release"); },
  };
}

test("guidance is read, then the client is released once, then tagging runs", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const p = ports(async () => "audience line");
    const result = await tagSelection({ capsule: capsule(true), workspaceId: "w", guidance: p.guidance, releaseDatabase: p.releaseDatabase, emojiTagger: p.emojiTagger, deadline: 50_000 });
    expect(p.events).toEqual(["guidance:start", "guidance:end", "release", "emoji"]);
    expect(result.audienceDataLine).toBe("audience line");
  } finally { warn.mockRestore(); }
});

test("with tagging off the client is still released once and no tagger runs", async () => {
  const p = ports(async () => null);
  const result = await tagSelection({ capsule: capsule(false), workspaceId: "w", guidance: p.guidance, releaseDatabase: p.releaseDatabase, emojiTagger: p.emojiTagger, deadline: 50_000 });
  expect(p.events).toEqual(["guidance:start", "guidance:end", "release"]);
  expect(result).toEqual({ audienceDataLine: null, tagged: null, taggedEmojis: null });
});

test("a rejected guidance read gives null, and the release and tagging still happen", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    const p = ports(async () => { throw new Error("guidance unavailable"); });
    const result = await tagSelection({ capsule: capsule(true), workspaceId: "w", guidance: p.guidance, releaseDatabase: p.releaseDatabase, emojiTagger: p.emojiTagger, deadline: 50_000 });
    expect(result.audienceDataLine).toBeNull();
    expect(p.events).toEqual(["guidance:start", "release", "emoji"]);
  } finally { warn.mockRestore(); }
});

test("a slow guidance read spends the shared budget: the taggers keep the same absolute deadline", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    let finishGuidance!: (line: string) => void;
    const p = ports(() => new Promise<string>((resolve) => { finishGuidance = resolve; }));
    const pending = tagSelection({ capsule: capsule(true), workspaceId: "w", guidance: p.guidance, releaseDatabase: p.releaseDatabase, emojiTagger: p.emojiTagger, deadline: 50_000 });
    await Promise.resolve();
    // Nothing is released or tagged while guidance is outstanding.
    expect(p.events).toEqual(["guidance:start"]);
    finishGuidance("late line");
    await pending;
    expect(p.events).toEqual(["guidance:start", "guidance:end", "release", "emoji"]);
    expect(p.deadlines).toEqual([50_000]);
  } finally { warn.mockRestore(); }
});
