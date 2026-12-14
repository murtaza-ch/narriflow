import { describe, expect, test } from "bun:test";
import documents from "../../../apps/media/src/__fixtures__/render-golden/documents.json";
import { editorDocumentSchema, transcriptUtteranceSchema } from "@narriflow/validators";
import { ClipPreparationError, ClipPreparationService, groupDeadlineFor, readSpeechWindow, transcriptSpeechReader, type SpeechWindowRow } from "./clip-preparation";
import { linkedPreparationAdmission, preparationKey, preparationUnusable, rebuildPreparationInput, speechOfUtterances, type PreparationLiveFacts } from "./clip-preparation-authority";
import { clipPreparationBinding, encodeClipPreparationInput } from "./clip-preparation-input";
import { previewWindowOf, type MsWindow } from "./clip-preparation-window";

/* `readSpeechWindow` is one SQL statement. `storedRows` is that statement's rule in JS, over a stored value:
 * shape, the guarded ±1 s numeric prefilter that keeps non-numeric times, stored order and the sentinel row. */
type Stored = { kind: "absent" } | { kind: "sql_null" } | { kind: "json"; value: unknown };
function jsonType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value === "object" ? "object" : typeof value;
}
function storedRows(stored: Stored, window: { startSec: number; endSec: number }): SpeechWindowRow[] {
  if (stored.kind === "absent") return [];
  const shape = stored.kind === "sql_null" ? null : jsonType(stored.value);
  const elements = stored.kind === "json" && Array.isArray(stored.value) ? stored.value : [];
  const kept = elements.flatMap((value, index) => {
    const object = value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
    const numeric = object !== null && typeof object.startSec === "number" && typeof object.endSec === "number";
    const keep = !numeric || ((object!.startSec as number) < window.endSec + 1 && (object!.endSec as number) > window.startSec - 1);
    return keep ? [{ shape, ord: BigInt(index + 1), utterance: value }] : [];
  });
  return kept.length ? kept : [{ shape, ord: null, utterance: null }];
}
function fakeTx(stored: Stored) {
  const statements: string[] = [];
  const tx = { $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
    statements.push(strings.join("?"));
    // values: endSec + 1, startSec - 1, projectId
    return storedRows(stored, { startSec: (values[1] as number) + 1, endSec: (values[0] as number) - 1 });
  } };
  return { tx: tx as never, statements };
}

/** mulberry32: deterministic seeds. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const said = (index: number, startSec: number, endSec: number, text = "w", withWords = true) => ({ index, speaker: 0, speakerLabel: "A", startSec, endSec, text, confidence: 1,
  ...(withWords ? { words: [{ word: text, startSec, endSec, confidence: null }] } : {}) });

const ids = { preparation: "02fd9a96-e78d-455f-a676-3b3909a1589a", project: "36b818df-487f-4429-ab59-53be156ab532", clip: "5b0e2f6a-4a3d-4a53-8f55-1d3f6b0f7a11" };
const source = { storageKey: "projects/p/source.mp4", etag: '"src"', byteLength: 1000, sha256: "5".repeat(64) };
const sourceProbe = { durationSec: 600, audio: null, video: { width: 1920, height: 1080, frameRate: { numerator: 30, denominator: 1 }, startTimecode: null },
  facts: { format: { name: "fixture", startTimeSec: 0, durationSec: 600, sizeBytes: 1000, bitRate: null }, attachedPictureCount: 0, videos: [], audios: [] } } as PreparationLiveFacts["sourceProbe"];
const facts = (speech: PreparationLiveFacts["speech"]): PreparationLiveFacts => ({ projectId: ids.project, clipId: ids.clip, sourceRevision: 3, source, sourceProbe, speech,
  toolchainFingerprint: "b".repeat(64), engineHash: "e".repeat(64) });

async function sealed(live: PreparationLiveFacts, window: MsWindow) {
  const key = await preparationKey(live, window, null);
  if (!key) return null;
  const bindingHash = await clipPreparationBinding({ ...key, preparationId: ids.preparation });
  const encoded = await encodeClipPreparationInput({ ...key, preparationId: ids.preparation, bindingHash });
  return { bindingHash, bytes: Buffer.from(encoded.bytes).toString("hex") };
}

describe("windowed speech is byte-identical to the whole-transcript path", () => {
  function transcript(next: () => number) {
    const count = 1 + Math.floor(next() * 40), stored: ReturnType<typeof said>[] = [];
    for (let index = 0; index < count; index++) {
      const startSec = Number((next() * 590).toFixed(3)), length = next() < 0.1 ? 0 : Number((next() * 8).toFixed(3));
      stored.push(said(index, startSec, Number((startSec + length).toFixed(3)), `t${index}`, next() > 0.3));
    }
    return stored;
  }

  test("over 200 seeded transcripts and windows, with ties, boundaries and defaulted words", async () => {
    for (let seed = 1; seed <= 200; seed++) {
      const next = random(seed);
      const startMs = Math.floor(next() * 560_000), window = { startMs, endMs: startMs + 1000 + Math.floor(next() * 39_000) };
      const preview = previewWindowOf(window);
      const stored: unknown[] = transcript(next);
      // Tied keys: equal startSec and index with different text, in both orders.
      const tie = Number((preview.startSec + 0.5).toFixed(3));
      const ties = [said(900, tie, tie + 1, "first"), said(900, tie, tie + 1, "second", false)];
      stored.splice(Math.floor(next() * stored.length), 0, ...(seed % 2 ? ties : [...ties].reverse()));
      // Boundaries: exactly on each edge, within 1 s outside it, and zero-length.
      stored.push(said(901, preview.endSec, preview.endSec + 2), said(902, preview.startSec - 2, preview.startSec), said(903, preview.endSec + 0.5, preview.endSec + 0.9),
        said(904, preview.startSec - 0.9, preview.startSec - 0.1), said(905, preview.startSec, preview.startSec), said(906, preview.endSec - 0.001, preview.endSec - 0.001, "z", false));
      const whole = transcriptUtteranceSchema.array().parse(stored);
      const today = await sealed(facts(speechOfUtterances(whole)), window);
      const windowed = await sealed(facts(transcriptSpeechReader(fakeTx({ kind: "json", value: stored }).tx, ids.project)), window);
      expect(windowed).toEqual(today);
      expect(today).not.toBeNull();
    }
  });
});

describe("readSpeechWindow", () => {
  const window = { startSec: 10, endSec: 20 };

  test("orders by ordinality in SQL and keeps the returned order in JS", async () => {
    const { tx, statements } = fakeTx({ kind: "json", value: [said(1, 12, 13, "b"), said(1, 12, 13, "a")] });
    const speech = await readSpeechWindow(tx, ids.project, window);
    expect(statements[0]).toContain("WITH ORDINALITY");
    expect(statements[0]).toContain("ORDER BY e.ord");
    // Tied (startSec, index): stored order survives; nothing re-sorts by text.
    expect(speech!.map(utterance => utterance.text)).toEqual(["b", "a"]);
  });

  test("no row, SQL NULL, JSON null and an array with nothing in the window all read as no speech", async () => {
    for (const stored of [{ kind: "absent" }, { kind: "sql_null" }, { kind: "json", value: null }, { kind: "json", value: [said(0, 100, 101)] }, { kind: "json", value: [] }] as Stored[]) {
      expect(await readSpeechWindow(fakeTx(stored).tx, ids.project, window)).toEqual([]);
    }
  });

  test("an object, string, number or boolean stored value is invalid", async () => {
    for (const value of [{ utterances: [] }, "text", 3, true]) expect(await readSpeechWindow(fakeTx({ kind: "json", value }).tx, ids.project, window)).toBeNull();
  });

  test("a JSON null element, a non-object element, or times that are not numbers refuse every window", async () => {
    for (const bad of [null, "x", [1], { ...said(0, 0, 1), startSec: "12" }, { ...said(0, 0, 1), endSec: undefined }]) {
      expect(await readSpeechWindow(fakeTx({ kind: "json", value: [said(1, 12, 13), bad] }).tx, ids.project, window)).toBeNull();
      expect(await readSpeechWindow(fakeTx({ kind: "json", value: [said(1, 500, 501), bad] }).tx, ids.project, { startSec: 400, endSec: 410 })).toBeNull();
    }
  });

  test("an invalid element with numeric times refuses the windows it is returned for, within the 1 s margin, and no others", async () => {
    const invalid = { ...said(5, 20.5, 21), text: "" };
    const stored: Stored = { kind: "json", value: [said(1, 12, 13), invalid] };
    expect(await readSpeechWindow(fakeTx(stored).tx, ids.project, window)).toBeNull();
    expect(await readSpeechWindow(fakeTx(stored).tx, ids.project, { startSec: 100, endSec: 110 })).toEqual([]);
    // An invalid nested word is invalid the same way.
    const badWord = { ...said(6, 15, 16), words: [{ word: "", startSec: 15, endSec: 16, confidence: null }] };
    expect(await readSpeechWindow(fakeTx({ kind: "json", value: [badWord] }).tx, ids.project, window)).toBeNull();
  });

  test("the reader reads each window once per transaction", async () => {
    const { tx, statements } = fakeTx({ kind: "json", value: [said(1, 12, 13)] });
    const speech = transcriptSpeechReader(tx, ids.project), a = { startMs: 6000, endMs: 24_000 };
    expect(await speech(a)).toEqual(await speech({ ...a }));
    expect(statements).toHaveLength(1);
    await speech({ startMs: 7000, endMs: 24_000 });
    expect(statements).toHaveLength(2);
  });
});

describe("callers keep their outcome for malformed speech", () => {
  const window = { startMs: 6000, endMs: 24_000 };
  const row = { id: ids.preparation, projectId: ids.project, clipId: ids.clip, deploymentEpoch: 1, sourceRevision: 3, engineHash: "e".repeat(64), bindingHash: "a".repeat(64),
    windowStartMs: window.startMs, windowEndMs: window.endMs, audiogramColor: null };
  const malformed = facts(async () => null);
  const retained: Stored = { kind: "json", value: [said(0, 8, 12), { ...said(1, 14, 15), text: "" }] };

  test("rebuild is null, a completed row is unusable, and an in-flight row is superseded by its rebuild", async () => {
    expect(await rebuildPreparationInput(row, malformed)).toBeNull();
    expect(await preparationUnusable({ ...row, status: "completed" }, malformed)).toBe(true);
  });

  test.each(["failed", "superseded", "completed", "queued", "running"])("a %s linked row with an invalid element retained in its window is input_invalid before anything else", async status => {
    const live = facts(transcriptSpeechReader(fakeTx(retained).tx, ids.project));
    expect(await linkedPreparationAdmission({ ...row, status }, live, () => { throw new Error("serves must not be evaluated"); })).toEqual({ kind: "input_invalid" });
    // The same transcript does not refuse a linked row whose window the invalid element is outside of.
    const far = { ...row, status, windowStartMs: 300_000, windowEndMs: 320_000 };
    expect(await linkedPreparationAdmission(far, live, async () => true)).not.toEqual({ kind: "input_invalid" });
  });

  test("admission over the group's own window throws clip_preparation_input_invalid", async () => {
    const service = new ClipPreparationService({} as never, { toolchainFingerprint: "b".repeat(64), engineHash: "e".repeat(64), storage: { write: async () => { throw new Error("unused"); } }, register: async () => {} });
    const document = editorDocumentSchema.parse({ ...documents.cases["solo-auto-vertical"].document, clipStartSec: 10, clipEndSec: 20, transcriptSlice: [] });
    const state = { groupId: "g", projectId: ids.project, clipId: ids.clip, groupStatus: "queued", linkedPreparationId: null, deploymentEpoch: 1, clock: new Date(), groupDeadlineAt: new Date(),
      clipPreviewStorageKey: null, live: malformed, edit: { editorRevision: 1, wholeSource: false, llmModel: "fixture", document } };
    const internals = service as unknown as { adoptionFor(tx: unknown, state: unknown): Promise<unknown>; newInput(state: unknown, window: MsWindow, color: string | null): Promise<unknown> };
    await expect(internals.adoptionFor({}, state)).rejects.toEqual(new ClipPreparationError("clip_preparation_input_invalid"));
    await expect(internals.newInput(state, window, null)).rejects.toEqual(new ClipPreparationError("clip_preparation_input_invalid"));
  });
});

describe("the group deadline", () => {
  const clock = new Date("2026-12-14T12:00:00.000Z");

  test("a missing deadline is refused outside restore; restore computes one and writes nothing; a frozen one is returned", () => {
    expect(() => groupDeadlineFor({ operationDeadlineAt: null }, clock)).toThrow("clip_preparation_input_invalid");
    expect(groupDeadlineFor({ operationDeadlineAt: null }, clock, { readOnly: true })).toEqual(new Date(clock.getTime() + 45 * 60_000));
    const frozen = new Date("2026-12-14T12:30:00.000Z");
    expect(groupDeadlineFor({ operationDeadlineAt: frozen }, clock)).toBe(frozen);
    expect(groupDeadlineFor({ operationDeadlineAt: frozen }, clock, { readOnly: true })).toBe(frozen);
  });
});
