import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { CLIP_SELECTION_PASSES, DEFAULT_CAPTION_PRESET, selectionContentPackSchema, studioEditsSchema, type ClipSelectionInput, type SelectionContentPack, type TranscriptUtterance } from "@narriflow/validators";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { buildClipEditorRequest, CLIP_EDITOR_REQUEST_VERSION } from "./clip-editor-pass";
import { CLIP_EDITOR_JSON_SCHEMA, CLIP_EDITOR_SYSTEM_PROMPT } from "./clip-editor-prompt";
import { createClipSelectionControl, type ClipSelectionControlPorts } from "./clip-selection-control";
import type { PreparedClipSelectionFinalization } from "./clip-selection-finalization";
import * as selectionInput from "./clip-selection-input";
import { buildClipSelectionPlan } from "./clip-selection-plan";
import { createClipSelectionPreparation, plannedProposerRows } from "./clip-selection-preparation";
import { createClipSelectionProvider, PROVIDER_RESPONSE_MAX_BYTES } from "./clip-selection-provider";
import { CLIP_DETECTION_JSON_SCHEMA, normalizeLlmClip, SYSTEM_PROMPT } from "./clip-selection-policy";
import * as selectionWindow from "./clip-selection-window";
import * as executionDispatch from "./execution-dispatch";
import * as executionObjectCleanup from "./execution-object-cleanup";
import * as mediaCleanup from "./media-cleanup";
import { WorkflowFailure } from "./workflow-attempt-contract";

const { clipSelectionBytesHash, clipSelectionWindowInputHash, encodeClipSelectionInput } = selectionInput;
const parent = { id: "00000000-0000-4000-8000-000000000001", projectId: "00000000-0000-4000-8000-000000000002", generation: 1, deploymentEpoch: 1, inputHash: "a".repeat(64) };
const schemaHash = (schema: unknown) => clipSelectionBytesHash(new TextEncoder().encode(JSON.stringify(schema)));
const editorPass: ClipSelectionInput["editorPass"] = { provider: { model: "gpt-6.1-terra", reasoningEffort: "low" }, ...await selectionInput.clipEditorContract() };
const T0 = new Date("2026-10-31T00:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => { for (const spy of restores.splice(0)) spy.mockRestore(); });

/** The response schema as it was before Clip Emphasis Words. */
function previousSchema() {
  const schema = structuredClone(CLIP_DETECTION_JSON_SCHEMA) as unknown as { properties: { clips: { items: { required: string[]; properties: Record<string, unknown> } } } };
  const items = schema.properties.clips.items;
  items.required = items.required.filter((name) => name !== "emphasis_words");
  delete items.properties.emphasis_words;
  return schema;
}

function capsule(responseSchemaHash: string): ClipSelectionInput {
  return { version: 2, parent, transcript: { id: "00000000-0000-4000-8000-000000000003", generation: 1, attemptId: null, contentHash: "b".repeat(64), sourceRevision: 1, sourceAudioId: null, sourceAudioBindingHash: null },
    planning: { projectTitle: "Title", contentPack: selectionContentPackSchema.parse({ outputTypes: ["short_clip"], clipDurationSecTarget: 45, platformPlaybookVersion: "platform-playbook-v1" }),
      sourceDurationSec: 600, sourceProbeDurationSec: 600, fullText: "We grew fast.", speakerCount: 1, sourceLanguageCode: "en", audienceDataLine: null,
      utterances: [{ index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 1, endSec: 4, text: "We grew fast.", confidence: null, words: [] }] },
    editor: { captionPreset: DEFAULT_CAPTION_PRESET, studioEdits: studioEditsSchema.parse({}), sourceDurationSec: 600, wholeSource: false,
      cleanup: { removeSilences: false, removeFillerWords: false, quietRanges: null, languageCode: "en", aiFillers: null }, emojiPicks: null, defaultScenes: { intro: null, outro: null } },
    provider: { model: "gpt-6-luna", reasoningEffort: "medium", maxOutputTokens: 32000 }, systemPrompt: SYSTEM_PROMPT, responseSchemaHash, editorPass };
}

async function proposerFixture(responseSchemaHash?: string) {
  const encoded = await encodeClipSelectionInput(capsule(responseSchemaHash ?? await schemaHash(CLIP_DETECTION_JSON_SCHEMA)));
  const input = { storageKey: "input", etag: '"e"', sha256: encoded.sha256, byteLength: encoded.byteLength };
  const window = { selectionHash: encoded.sha256, windowIndex: 0, startSec: 0, endSec: 600 };
  const reference = { subject: { id: "00000000-0000-4000-8000-000000000004" }, inputHash: await clipSelectionWindowInputHash(window) } as unknown as ExecutionDispatchReference;
  // A 600 s source is one plan window, so the run holds one proposer row per pass.
  return { encoded, input, reference, metadata: { parent, status: "queued", role: "proposer", windowCount: CLIP_SELECTION_PASSES, ...window, input, proposer: null } };
}

async function runWindow(responseSchemaHash: string, overrides: Record<string, unknown> = {}) {
  const fixture = await proposerFixture(responseSchemaHash);
  const { encoded, input, reference } = fixture, metadata = { ...fixture.metadata, ...overrides };
  const calls: string[] = [];
  const ports = {
    preparation: { readWindow: async () => metadata },
    lifecycle: {
      admit: async () => ({ kind: "acquired", attempt: {}, input, windowIndex: 0, operationDeadlineAt: new Date(), leaseExpiresAt: new Date(), dispatchIds: [] }),
      retry: async (_attempt: unknown, failure: { code: string }) => { calls.push(`retry:${failure.code}`); return { kind: "retried", dispatchIds: [] }; },
      start: async () => { calls.push("start"); return { kind: "superseded" }; },
      expire: async () => ({ kind: "superseded", dispatchIds: [] }),
    },
    storage: { read: async () => encoded.bytes, write: async () => { throw new Error("unused"); } },
    deliver: async () => {},
    releaseDatabase: async () => {},
    provider: { generate: async () => { throw new Error("unused"); } },
  } as unknown as ClipSelectionControlPorts;
  await createClipSelectionControl(ports).runWindow(reference);
  return calls;
}

test("the response schema hash covers Clip Emphasis Words", async () => {
  expect(await schemaHash(CLIP_DETECTION_JSON_SCHEMA)).not.toBe(await schemaHash(previousSchema()));
});

test("a window frozen under the previous response schema never reaches the provider", async () => {
  expect(await runWindow(await schemaHash(previousSchema()))).toEqual(["retry:selection_input_invalid"]);
  expect(await runWindow(await schemaHash(CLIP_DETECTION_JSON_SCHEMA))).toEqual(["start"]);
});

test("a proposer row whose own proposer count is not the plan's passes × windows never reaches the provider", async () => {
  const hash = await schemaHash(CLIP_DETECTION_JSON_SCHEMA);
  // A single-pass row, and a row that claims a sixth pass, over the same one-window plan.
  for (const windowCount of [1, CLIP_SELECTION_PASSES + 1]) expect(await runWindow(hash, { windowCount })).toEqual(["retry:selection_input_invalid"]);
  expect(await runWindow(hash, { windowCount: CLIP_SELECTION_PASSES })).toEqual(["start"]);
});

test("a window sends its frozen output ceiling and caps a Retry-After at its deadline, not its lease", async () => {
  const { encoded, input, reference, metadata } = await proposerFixture();
  let body: unknown, failure: unknown, startOptions: unknown;
  const provider: ClipSelectionControlPorts["provider"] = { generate: request => createClipSelectionProvider({ ...request.configuration, apiKey: "test", now: () => T0,
    fetch: async (_url, init) => { body = JSON.parse(String(init?.body)); return Response.json({}, { status: 429, headers: { "retry-after": "60" } }); } }).generate(request) };
  const ports = {
    preparation: { readWindow: async () => metadata },
    lifecycle: {
      admit: async () => ({ kind: "acquired", attempt: {}, input, dispatchIds: [] }),
      start: async (_attempt: unknown, options: unknown) => { startOptions = options; return { kind: "started", now: T0, leaseExpiresAt: at(100_000), operationDeadlineAt: at(300_000) }; },
      retry: async (_attempt: unknown, value: unknown) => { failure = value; return { kind: "retried", dispatchIds: [] }; },
    },
    storage: { read: async () => encoded.bytes },
    deliver: async () => {},
    releaseDatabase: async () => {},
    provider,
  } as unknown as ClipSelectionControlPorts;
  await createClipSelectionControl(ports).runWindow(reference);
  expect(body).toMatchObject({ model: "gpt-6-luna", text: { format: { name: "clip_detection" } }, max_output_tokens: 32_000 });
  expect(failure).toEqual({ code: "openai_request_failed", dueAt: at(60_000) });
  expect(startOptions).toEqual({ minRemainingMs: 50_001 });
});

test("a proposer's call ends 150 s after it starts, or 40 s before its lease when the start reply is slow", async () => {
  const { encoded, input, reference, metadata } = await proposerFixture();
  for (const [leaseMs, delayMs, abortMs] of [[200_000, 0, 150_000], [100_000, 20_000, 40_000]] as const) {
    let clock = T0.getTime();
    const timeouts = spyOn(AbortSignal, "timeout");
    restores.push(timeouts);
    const ports = {
      preparation: { readWindow: async () => metadata },
      lifecycle: {
        admit: async () => ({ kind: "acquired", attempt: {}, input, dispatchIds: [] }),
        start: async () => { clock += delayMs; return { kind: "started", now: T0, leaseExpiresAt: at(leaseMs), operationDeadlineAt: at(600_000) }; },
        retry: async () => ({ kind: "retried", dispatchIds: [] }),
      },
      storage: { read: async () => encoded.bytes },
      deliver: async () => {},
      releaseDatabase: async () => {},
      provider: { generate: async () => ({ kind: "retry", code: "openai_request_failed", dueAt: at(1), providerRequestId: null, rateLimitHeaders: {} }) },
      now: () => new Date(clock),
    } as unknown as ClipSelectionControlPorts;
    await createClipSelectionControl(ports).runWindow(reference);
    expect(timeouts.mock.calls).toEqual([[abortMs]]);
    timeouts.mockRestore();
  }
});

test("a proposer releases its database client after the start and before the call, and settles on a fresh one", async () => {
  const { encoded, input, reference, metadata } = await proposerFixture();
  const events: string[] = [];
  const ports = {
    preparation: { readWindow: async () => { events.push("read"); return metadata; } },
    lifecycle: {
      admit: async () => { events.push("admit"); return { kind: "acquired", attempt: {}, input, dispatchIds: [] }; },
      start: async () => { events.push("start"); return { kind: "started", now: T0, leaseExpiresAt: at(180_000), operationDeadlineAt: at(600_000) }; },
      retry: async () => { events.push("retry"); return { kind: "retried", dispatchIds: [] }; },
    },
    storage: { read: async () => { events.push("storage read"); return encoded.bytes; } },
    deliver: async () => {},
    releaseDatabase: async () => { events.push("release"); },
    provider: { generate: async () => { events.push("generate"); return { kind: "retry", code: "openai_request_failed", dueAt: at(1), providerRequestId: null, rateLimitHeaders: {} }; } },
  } as unknown as ClipSelectionControlPorts;
  await createClipSelectionControl(ports).runWindow(reference);
  expect(events).toEqual(["read", "admit", "storage read", "start", "release", "generate", "retry"]);
});

test("a start reply that arrives after the lease ends sends no paid request", async () => {
  const { encoded, input, reference, metadata } = await proposerFixture();
  for (const [leaseMs, deadlineMs, expected] of [
    [20_000, 300_000, { code: "executor_lease_expired", dueAt: at(25_000) }],
    [300_000, 20_000, { code: "operation_deadline_exceeded" }],
    // `admit` caps a lease at the deadline, so equal times mean the deadline ran out: no fresh lease can help.
    [20_000, 20_000, { code: "operation_deadline_exceeded" }],
  ] as const) {
    let clock = T0.getTime(), requests = 0, failure: unknown;
    const ports = {
      preparation: { readWindow: async () => metadata },
      lifecycle: {
        admit: async () => ({ kind: "acquired", attempt: {}, input, dispatchIds: [] }),
        // The database stamps the start, then its reply takes 25 s to arrive: past a 20 s budget.
        start: async () => { clock += 25_000; return { kind: "started", now: T0, leaseExpiresAt: at(leaseMs), operationDeadlineAt: at(deadlineMs) }; },
        retry: async (_attempt: unknown, value: unknown) => { failure = value; return { kind: "retried", dispatchIds: [] }; },
      },
      storage: { read: async () => encoded.bytes },
      deliver: async () => {},
      releaseDatabase: async () => {},
      provider: { generate: async () => { requests++; throw new Error("unused"); } },
      now: () => new Date(clock),
    } as unknown as ClipSelectionControlPorts;
    expect(await createClipSelectionControl(ports).runWindow(reference)).toEqual({ kind: "complete", outcome: "retried" });
    expect(requests).toBe(0);
    expect(failure).toEqual(expected);
  }
});

/* ------------------------------------ the editor pool ------------------------------------ */

/** Sentence i speaks from 10i to 10i+9. */
const sentences: TranscriptUtterance[] = Array.from({ length: 400 }, (_, i) => ({ index: i, speaker: 0, speakerLabel: "Speaker 1", startSec: i * 10, endSec: i * 10 + 9,
  text: `Line${i} ends${i}.`, confidence: null, words: [{ word: `Line${i}`, startSec: i * 10, endSec: i * 10 + 4, confidence: null }, { word: `ends${i}.`, startSec: i * 10 + 5, endSec: i * 10 + 9, confidence: null }] }));
const raw = (startSec: number, endSec: number) => ({ title: "Proposed", start_time: startSec, end_time: endSec, hook_text: "A hook", payoff_text: "A payoff", reasoning: "A reason", category: "insight",
  platform_fit: ["tiktok"], hook_strength: 60, emotional_intensity: 50, story_completeness_score: 90, broll_cues: [] });
const pick = (rank: number, candidate: number, start: number, end: number, title: string) => ({ rank, candidate_id: candidate, start_sentence: start, end_sentence: end, payoff_sentence: end,
  hook_line: "hook line", why: "Why it works", title, hook_score: 80, completeness_score: 85, moment_score: 70, overall_score: 80 - rank });
const editorAnswer = (clips: unknown[], candidates = 2) => JSON.stringify({ candidates: Array.from({ length: candidates }, (_, index) => ({ candidate_id: index + 1, point: "A point", flaw: "none", duplicate_of: 0, score: 70 })), clips });
/** Ranked against source order, so the rank order shows. */
const twoPicks = editorAnswer([pick(1, 2, 12, 16, "Ranked first"), pick(2, 1, 0, 4, "Ranked second")]);
const completed = (content: string) => ({ kind: "completed" as const, content, tokensUsed: 70, inputTokens: 50, outputTokens: 20, providerRequestId: "req-e", rateLimitHeaders: {} });

/** `windows` gives each plan window's raw clips, and every pass's proposer returned them unless `slotPools` overrides a
 * slot; the default is one 400 s window with two candidates. A slot in `failedSlots` is a proposer that failed. */
async function selectionWorld(options: { clips?: unknown[]; windows?: unknown[][]; slotPools?: Record<number, unknown[]>; failedSlots?: number[]; durationSec?: number;
  contentPack?: Partial<SelectionContentPack>; editorPass?: Partial<ClipSelectionInput["editorPass"]> } = {}) {
  const base = capsule(await schemaHash(CLIP_DETECTION_JSON_SCHEMA));
  // A Captioned Video is the whole source and at most three minutes long.
  const captioned = options.contentPack?.mode === "caption_only", durationSec = options.durationSec ?? (captioned ? 150 : 400);
  const frozen: ClipSelectionInput = { ...base, editorPass: { ...editorPass, ...options.editorPass },
    planning: { ...base.planning, sourceDurationSec: durationSec, sourceProbeDurationSec: durationSec, utterances: sentences.slice(0, durationSec / 10), fullText: "transcript",
      contentPack: { ...base.planning.contentPack, minDurationSec: 25, preferredMinDurationSec: 30, preferredMaxDurationSec: 180, maxDurationSec: 180, ...options.contentPack } },
    editor: { ...base.editor, sourceDurationSec: durationSec, wholeSource: captioned } };
  const encoded = await encodeClipSelectionInput(frozen);
  const input = { storageKey: "input", etag: '"e"', sha256: encoded.sha256, byteLength: encoded.byteLength };
  const planWindows = options.windows ?? [options.clips ?? [raw(0, 49), raw(120, 169)]];
  const windowCount = captioned ? 1 : CLIP_SELECTION_PASSES * planWindows.length;
  const pool = (slot: number) => options.slotPools?.[slot] ?? planWindows[slot % planWindows.length]!;
  const failed = new Set(options.failedSlots ?? []);
  const objects = new Map<string, Uint8Array>([["input", encoded.bytes]]);
  const slots = Array.from({ length: windowCount }, (_, slot) => slot);
  const windows = await Promise.all(slots.filter(slot => !failed.has(slot)).map(async windowIndex => {
    const result = await selectionInput.encodeClipSelectionResult({ parentId: parent.id, parentGeneration: 1, selectionHash: input.sha256, windowIndex },
      JSON.stringify({ clips: pool(windowIndex) }), { tokensUsed: 100, providerRequestId: `req-p${windowIndex}` });
    objects.set(`result-${windowIndex}`, result.bytes);
    return { id: `w-${windowIndex}`, generation: 1, windowIndex, tokensUsed: 100, providerRequestId: `req-p${windowIndex}`,
      result: { storageKey: `result-${windowIndex}`, etag: '"r"', sha256: result.sha256, byteLength: result.byteLength } };
  }));
  const proof = { selectionHash: input.sha256, input, windowCount, windows };
  const storage: ClipSelectionControlPorts["storage"] = {
    read: async reference => { const bytes = objects.get(reference.storageKey); if (!bytes) throw new Error("missing"); return bytes; },
    write: async (key, bytes) => { objects.set(key, bytes); return { etag: '"w"', byteLength: bytes.byteLength, sha256: await clipSelectionBytesHash(bytes) }; },
  };
  const plan = () => {
    const value = buildClipSelectionPlan(frozen.planning);
    if (value.kind !== "selection") throw new Error("Expected a selection plan");
    return value;
  };
  const receiptOf = (slot: number) => windows.find(receipt => receipt.windowIndex === slot)!;
  /** The editor row over proposer slot `slot`: its slot, input hash and request. */
  const editorOf = async (slot: number) => {
    const windowIndex = windowCount + slot, window = plan().windows[slot % planWindows.length]!;
    return { windowIndex, startSec: window.startSec, endSec: window.endSec, proposer: receiptOf(slot),
      inputHash: await selectionInput.clipSelectionEditorInputHash({ selectionHash: input.sha256, windowIndex, proposerResultHash: receiptOf(slot).result.sha256, requestVersion: CLIP_EDITOR_REQUEST_VERSION }) };
  };
  /** The editor request over proposer slot `slot`; its candidates carry the plan window. */
  const request = (slot = 0) => buildClipEditorRequest({ plan: plan(), rawClips: pool(slot).map(clip => ({ windowIndex: slot % planWindows.length, clip: normalizeLlmClip(clip as never)! })),
    projectTitle: "Title", sourceLanguageCode: "en", clipLengthPreset: frozen.planning.contentPack.clipLengthPreset });
  // A Captioned Video has no editor row; the default editor reads the first completed proposer.
  const inputHash = captioned || !windows.length ? "" : (await editorOf(windows[0]!.windowIndex)).inputHash;
  return { frozen, input, objects, storage, proof, windowCount, slots, failed, editorOf, inputHash, request,
    reference: { subject: { id: `w-${windowCount}` }, inputHash } as unknown as ExecutionDispatchReference };
}
type World = Awaited<ReturnType<typeof selectionWorld>>;

interface EditorScript {
  admit?: unknown;
  start?: { kind: string; now?: Date; leaseExpiresAt?: Date; operationDeadlineAt?: Date };
  /** How long the start reply takes on the Worker's clock. */
  delayMs?: number;
  settleMs?: number;
  generate?: ClipSelectionControlPorts["provider"]["generate"];
  planResultWrite?: () => Promise<{ storageKey: string }>;
  complete?: unknown;
  retry?: unknown;
  /** The row's own proposer count, when it is not the world's. */
  windowCount?: number;
}
function editorWindow(world: World, script: EditorScript = {}) {
  const log = { starts: [] as unknown[], requests: [] as Parameters<ClipSelectionControlPorts["provider"]["generate"]>[0][], retries: [] as unknown[], completes: [] as unknown[], roles: [] as string[],
    events: [] as string[] };
  let clock = T0.getTime();
  const planResultWrite = script.planResultWrite ?? (async () => { clock += script.settleMs ?? 0; return { storageKey: "editor-result" }; });
  const ports = {
    preparation: { readWindow: async () => ({ parent, status: "queued", role: "editor", selectionHash: world.input.sha256, windowCount: script.windowCount ?? world.windowCount,
      windowIndex: world.windowCount, startSec: 0, endSec: 400, input: world.input, proposer: world.proof.windows[0] }) },
    lifecycle: {
      admit: async () => script.admit ?? { kind: "acquired", attempt: {}, dispatchIds: [] },
      expire: async () => ({ kind: "superseded", dispatchIds: [] }),
      start: async (_attempt: unknown, options: unknown) => { log.events.push("start"); log.starts.push(options); clock += script.delayMs ?? 0;
        return script.start ?? { kind: "started", now: T0, leaseExpiresAt: at(240_000), operationDeadlineAt: at(960_000) }; },
      retry: async (_attempt: unknown, value: unknown) => { log.events.push("retry"); log.retries.push(value); return script.retry ?? { kind: "retried", dispatchIds: [] }; },
      planResultWrite: async () => { log.events.push("plan write"); return planResultWrite(); },
      complete: async (_attempt: unknown, value: unknown) => { log.events.push("complete"); log.completes.push(value); return script.complete ?? { kind: "completed", dispatchIds: [] }; },
    },
    storage: { ...world.storage, read: async (reference: Parameters<World["storage"]["read"]>[0]) => { log.events.push(`read ${reference.storageKey}`); return world.storage.read(reference); } },
    deliver: async () => {},
    releaseDatabase: async () => { log.events.push("release"); },
    provider: { generate: async (request: Parameters<ClipSelectionControlPorts["provider"]["generate"]>[0]) => { log.events.push("generate"); log.requests.push(request);
      return script.generate ? script.generate(request) : completed(twoPicks); } },
    observeProvider: ({ role }: { role: string }) => { log.roles.push(role); },
    now: () => new Date(clock),
  } as unknown as ClipSelectionControlPorts;
  return { log, run: () => createClipSelectionControl(ports).runWindow(world.reference) };
}

describe("the editor window", () => {
  test("sends the frozen prompt, model, effort and schema once, and stores the audit under the whole binding", async () => {
    const world = await selectionWorld();
    const { log, run } = editorWindow(world);
    expect(await run()).toEqual({ kind: "complete", outcome: "completed" });
    expect(log.starts).toEqual([{ minRemainingMs: 130_000 }]);
    expect(log.requests).toHaveLength(1);
    expect(log.requests[0]).toMatchObject({ configuration: { model: "gpt-6.1-terra", reasoningEffort: "low" }, systemPrompt: CLIP_EDITOR_SYSTEM_PROMPT, userPrompt: world.request().userPrompt,
      schemaName: "clip_editor", schema: CLIP_EDITOR_JSON_SCHEMA, maxOutputTokens: world.request().maxOutputTokens, operationDeadlineAt: at(960_000) });
    expect(log.roles).toEqual(["editor"]);
    expect(log.completes[0]).toMatchObject({ storageKey: "editor-result", tokensUsed: 70, providerRequestId: "req-e" });
    const stored = world.objects.get("editor-result")!;
    const result = await selectionInput.decodeClipSelectionEditorResult(stored, { sha256: await clipSelectionBytesHash(stored), byteLength: stored.byteLength },
      { parentId: parent.id, parentGeneration: 1, selectionHash: world.input.sha256, windowIndex: world.windowCount, proposerResultHash: world.proof.windows[0]!.result.sha256, requestVersion: 3 });
    expect(result).toMatchObject({ inputTokens: 50, outputTokens: 20, tokensUsed: 70 });
    expect(result.audit.proposer).toEqual({ model: "gpt-6-luna", tokensUsed: 100 });
  });

  test("holds nothing but its request during the call: the database is released first, and the capsule and proposer result are read again for the answer", async () => {
    const world = await selectionWorld();
    const { log, run } = editorWindow(world);
    expect(await run()).toEqual({ kind: "complete", outcome: "completed" });
    expect(log.events).toEqual(["read input", "read result-0", "start", "release", "generate", "read input", "read result-0", "plan write", "complete"]);
  });

  test("ends the call 150 s after the start, or 60 s before a nearer lease or deadline, less a slow start reply", async () => {
    const world = await selectionWorld();
    for (const [leaseMs, deadlineMs, delayMs, abortMs] of [[240_000, 960_000, 0, 150_000], [220_000, 960_000, 0, 150_000], [180_000, 960_000, 0, 120_000],
      [240_000, 190_000, 0, 130_000], [240_000, 960_000, 40_000, 140_000]] as const) {
      const timeouts = spyOn(AbortSignal, "timeout");
      restores.push(timeouts);
      await editorWindow(world, { delayMs, start: { kind: "started", now: T0, leaseExpiresAt: at(leaseMs), operationDeadlineAt: at(deadlineMs) } }).run();
      expect(timeouts.mock.calls).toEqual([[abortMs]]);
      timeouts.mockRestore();
    }
  });

  test("sends nothing when under 60 s is left before the cutoff", async () => {
    const world = await selectionWorld();
    for (const [leaseMs, deadlineMs, expected] of [
      [240_000, 960_000, { code: "executor_lease_expired", dueAt: at(121_000) }],
      [240_000, 180_000, { code: "operation_deadline_exceeded" }],
    ] as const) {
      const { log, run } = editorWindow(world, { delayMs: 121_000, start: { kind: "started", now: T0, leaseExpiresAt: at(leaseMs), operationDeadlineAt: at(deadlineMs) } });
      await run();
      expect(log.requests).toHaveLength(0);
      expect(log.retries).toEqual([expected]);
    }
  });

  test("an uncharged start refusal settles by whichever limit ran out", async () => {
    const world = await selectionWorld();
    for (const [leaseMs, deadlineMs, expected] of [
      [100_000, 500_000, { code: "executor_lease_expired", dueAt: T0 }],
      [100_000, 100_000, { code: "operation_deadline_exceeded" }],
    ] as const) {
      const { log, run } = editorWindow(world, { start: { kind: "insufficient_time", now: T0, leaseExpiresAt: at(leaseMs), operationDeadlineAt: at(deadlineMs) } });
      expect(await run()).toEqual({ kind: "complete", outcome: "retried" });
      expect(log.requests).toHaveLength(0);
      expect(log.retries).toEqual([expected]);
    }
  });

  test("a replayed start waits for the lease, and a refused admission neither starts nor calls the provider", async () => {
    const world = await selectionWorld();
    const replay = editorWindow(world, { start: { kind: "already_started", now: T0, leaseExpiresAt: at(240_000), operationDeadlineAt: at(960_000) } });
    expect(await replay.run()).toEqual({ kind: "wait", dueAt: at(240_000) });
    expect(replay.log.requests).toHaveLength(0);
    for (const kind of ["failed", "superseded"]) {
      const { log, run } = editorWindow(world, { admit: { kind, dispatchIds: [] } });
      expect(await run()).toEqual({ kind: "complete", outcome: kind as "failed" });
      expect(log.starts).toHaveLength(0);
      expect(log.requests).toHaveLength(0);
    }
  });

  test("a slow settlement completes, and a lost owner ends superseded after the call", async () => {
    const world = await selectionWorld();
    expect(await editorWindow(world, { settleMs: 100_000 }).run()).toEqual({ kind: "complete", outcome: "completed" });
    for (const script of [
      { planResultWrite: async () => { throw new Error("Selection owner lost"); }, retry: { kind: "superseded", dispatchIds: [] } },
      { complete: { kind: "superseded", dispatchIds: [] } },
    ]) {
      const { log, run } = editorWindow(world, script);
      expect(await run()).toEqual({ kind: "complete", outcome: "superseded" });
      expect(log.requests).toHaveLength(1);
    }
  });

  test("a provider retry result is passed on unchanged, once", async () => {
    const world = await selectionWorld();
    const { log, run } = editorWindow(world, { generate: async () => ({ kind: "retry", code: "openai_request_failed", dueAt: at(30_000), providerRequestId: null, rateLimitHeaders: {} }) });
    await run();
    expect(log.requests).toHaveLength(1);
    expect(log.retries).toEqual([{ code: "openai_request_failed", dueAt: at(30_000) }]);
    expect(log.completes).toHaveLength(0);
  });

  test("an unusable answer asks for the second attempt in 30 s, and an oversize body settles with the provider's code", async () => {
    const world = await selectionWorld();
    const envelope = editorWindow(world, { generate: async () => completed("{}") });
    await envelope.run();
    expect(envelope.log.retries).toEqual([{ code: "selection_editor_result_invalid", dueAt: at(30_000) }]);

    const overflow = spyOn(selectionInput, "encodeClipSelectionEditorResult").mockRejectedValue(new Error("Selection object exceeds its bound"));
    restores.push(overflow);
    const encoder = editorWindow(world);
    await encoder.run();
    expect(encoder.log.retries).toEqual([{ code: "selection_editor_result_invalid", dueAt: at(30_000) }]);
    expect(encoder.log.requests).toHaveLength(1);
    overflow.mockRestore();

    const oversize = editorWindow(world, { generate: request => createClipSelectionProvider({ ...request.configuration, apiKey: "test", now: () => T0,
      fetch: async () => new Response("x".repeat(PROVIDER_RESPONSE_MAX_BYTES + 1)) }).generate(request) });
    await oversize.run();
    expect(oversize.log.retries).toEqual([{ code: "openai_response_too_large" }]);
  });

  test("a call that fails is settled for a retry, and the next attempt sends the same request and completes", async () => {
    const world = await selectionWorld();
    for (const generate of [async () => { throw new Error("socket closed"); }, async () => completed("{}")]) {
      const first = editorWindow(world, { generate });
      expect(await first.run()).toEqual({ kind: "complete", outcome: "retried" });
      expect(first.log.retries).toMatchObject([{ dueAt: at(30_000) }]);
      expect(first.log.completes).toHaveLength(0);
      const second = editorWindow(world);
      expect(await second.run()).toEqual({ kind: "complete", outcome: "completed" });
      expect(second.log.requests[0]!.userPrompt).toBe(first.log.requests[0]!.userPrompt);
      expect(second.log.completes).toHaveLength(1);
    }
  });

  test("an answer that picks nothing completes", async () => {
    const world = await selectionWorld();
    const { log, run } = editorWindow(world, { generate: async () => completed(editorAnswer([])) });
    expect(await run()).toEqual({ kind: "complete", outcome: "completed" });
    expect(log.retries).toHaveLength(0);
  });

  test("an editor row whose own proposer count is not the plan's passes × windows is refused before the start", async () => {
    const world = await selectionWorld();
    for (const windowCount of [1, world.windowCount + 1]) {
      const { log, run } = editorWindow(world, { windowCount });
      await run();
      expect(log.retries).toEqual([{ code: "selection_input_invalid" }]);
      expect(log.starts).toHaveLength(0);
      expect(log.requests).toHaveLength(0);
    }
  });

  test("a changed frozen template or another input hash is refused before the start", async () => {
    const changed = await selectionWorld({ editorPass: { userTemplate: "changed" } });
    const world = await selectionWorld();
    for (const target of [changed, { ...world, reference: { subject: { id: "w-1" }, inputHash: "9".repeat(64) } as unknown as ExecutionDispatchReference }]) {
      const { log, run } = editorWindow(target);
      await run();
      expect(log.retries).toEqual([{ code: "selection_input_invalid" }]);
      expect(log.starts).toHaveLength(0);
      expect(log.requests).toHaveLength(0);
    }
  });
});

/* -------------------------------------- the parent -------------------------------------- */

const parentReference = { subject: { id: parent.id }, inputHash: parent.inputHash } as unknown as ExecutionDispatchReference;
const prepared = { kind: "prepared", windowCount: 1, windows: [], dispatchIds: [] };
const waiting = { kind: "wait", dueAt: at(60_000), dispatchIds: [] };
const advanced = { kind: "phase_advanced", dispatchIds: [] };
const proposing = { kind: "proposing", dueWindows: [] };
const editing = { kind: "editing", dueWindows: [] };

function parentRun(script: { storage?: ClipSelectionControlPorts["storage"]; prepare?: unknown[]; reads?: unknown[]; ensures?: unknown[]; finals?: unknown[]; deliver?: (ids: readonly string[]) => Promise<void> }) {
  const log = { delivered: [] as string[][], finals: [] as Array<PreparedClipSelectionFinalization | null>, ensures: [] as Array<Record<string, unknown>> };
  const prepare = [...script.prepare ?? []], reads = [...script.reads ?? []], ensures = [...script.ensures ?? []], finals = [...script.finals ?? []];
  const next = (queue: unknown[], name: string) => { if (!queue.length) throw new Error(`Unexpected ${name}`); return queue.shift(); };
  const ports = {
    preparation: {
      prepare: async () => prepare.shift() ?? prepared,
      readFinalization: async () => next(reads, "readFinalization"),
      ensureEditorWindows: async (_reference: unknown, request: Record<string, unknown>) => { log.ensures.push(request); return next(ensures, "ensureEditorWindows"); },
    },
    lifecycle: { expire: async () => ({ kind: "superseded", dispatchIds: [] }) },
    finalization: { finalizeClipSelection: async (_reference: unknown, evidence: PreparedClipSelectionFinalization | null) => { log.finals.push(evidence); return next(finals, "finalizeClipSelection"); } },
    storage: script.storage,
    deliver: script.deliver ?? (async (ids: readonly string[]) => { log.delivered.push([...ids]); }),
    releaseDatabase: async () => {},
    provider: { generate: async () => { throw new Error("The parent never calls the provider"); } },
  } as unknown as ClipSelectionControlPorts;
  const control = createClipSelectionControl(ports);
  return { log, run: () => control.runParent(parentReference) };
}
const needsEditor = (world: World) => ({ kind: "needs_editor", parent, proof: world.proof });
const created = { kind: "created", dispatchIds: ["editor-driver", "editor-deadline"] };

/** Runs the parent over a finished set of editor rows and returns the outcome it finalizes. */
async function finalizeEdited(world: World, state: unknown) {
  const { log, run } = parentRun({ storage: world.storage, reads: [state], finals: [{ kind: "completed", dispatchIds: [] }] });
  await run();
  return log.finals[0]!.outcome;
}

describe("the parent loop", () => {
  test("the last proposer finishing under a wait leads to the editor window in the same command", async () => {
    const world = await selectionWorld();
    const { log, run } = parentRun({ storage: world.storage, reads: [proposing, needsEditor(world), editing], finals: [advanced, waiting], ensures: [created] });
    expect(await run()).toEqual({ kind: "wait", dueAt: at(60_000) });
    expect(log.finals).toEqual([null, null]);
    // `phase_advanced` carries nothing to deliver.
    expect(log.delivered).toEqual([["editor-driver", "editor-deadline"]]);
    // One editor per pass over the one plan window, each in its proposer's slot plus the proposer count.
    const editors = await Promise.all(world.slots.map(world.editorOf));
    expect(log.ensures).toEqual([{ proof: world.proof, editors: editors.map((editor, slot) => ({ windowIndex: editor.windowIndex, inputHash: editor.inputHash,
      estimatedTokens: Math.ceil((CLIP_EDITOR_SYSTEM_PROMPT.length + world.request(slot).userPrompt.length) / 4) + world.request(slot).maxOutputTokens })) }]);
    expect(editors.map(editor => editor.windowIndex)).toEqual([5, 6, 7, 8, 9]);
  });

  test("two parents that both saw the finished pool make one editor row", async () => {
    const world = await selectionWorld();
    let inserted = 0, reads = 0;
    const results: string[] = [];
    const ports = {
      preparation: {
        prepare: async () => prepared,
        readFinalization: async () => (reads++ < 2 ? needsEditor(world) : editing),
        ensureEditorWindows: async () => { const kind = inserted ? "exists" : "created"; if (!inserted) inserted++; results.push(kind); return { kind, dispatchIds: ["editor-driver"] }; },
      },
      finalization: { finalizeClipSelection: async () => waiting },
      storage: world.storage,
      deliver: async () => {},
    } as unknown as ClipSelectionControlPorts;
    const control = createClipSelectionControl(ports);
    await Promise.all([control.runParent(parentReference), control.runParent(parentReference)]);
    expect(inserted).toBe(1);
    expect(results.sort()).toEqual(["created", "exists"]);
  });

  test("a delivery failure after the insert leaves the command, and the replay delivers the editor again", async () => {
    const world = await selectionWorld();
    for (const failure of [new executionDispatch.ExecutionDispatchPendingError(at(30_000)), new executionDispatch.ExecutionDispatchError("confirmation_unknown")]) {
      const delivered: string[][] = [];
      let broken = true;
      const { run } = parentRun({ storage: world.storage, prepare: [prepared, { ...prepared, dispatchIds: ["editor-driver"] }], reads: [needsEditor(world), editing], ensures: [created], finals: [waiting],
        deliver: async ids => { if (broken) { broken = false; throw failure; } delivered.push([...ids]); } });
      await expect(run()).rejects.toBe(failure);
      expect(await run()).toEqual({ kind: "wait", dueAt: at(60_000) });
      expect(delivered).toEqual([["editor-driver"]]);
    }
  });

  test("each answer of the editor-window command has one meaning", async () => {
    const world = await selectionWorld();
    const exists = parentRun({ storage: world.storage, reads: [needsEditor(world), editing], ensures: [{ kind: "exists", statuses: ["queued"], dispatchIds: ["held"] }], finals: [waiting] });
    expect(await exists.run()).toEqual({ kind: "wait", dueAt: at(60_000) });
    expect(exists.log.delivered).toEqual([["held"]]);

    // A restore replaced the generation: no finalizer call.
    const superseded = parentRun({ storage: world.storage, reads: [needsEditor(world)], ensures: [{ kind: "superseded", dispatchIds: [] }] });
    expect(await superseded.run()).toEqual({ kind: "complete", outcome: "superseded" });
    expect(superseded.log.finals).toEqual([]);

    // Another invocation or a cancel ended the run first: the terminal replay delivers its dispatches.
    const terminal = parentRun({ storage: world.storage, reads: [needsEditor(world)], ensures: [{ kind: "terminal", dispatchIds: [] }], finals: [{ kind: "completed", dispatchIds: ["render"] }] });
    expect(await terminal.run()).toEqual({ kind: "complete", outcome: "completed" });
    expect(terminal.log.finals).toEqual([null]);
    expect(terminal.log.delivered).toEqual([["render"]]);
  });

  test("a moved phase takes another pass, and a run that is already terminal only replays", async () => {
    // The editor finished under a wait, and proposer-only evidence arrived after another invocation made the editor.
    const world = await selectionWorld({ clips: [] });
    const moved = parentRun({ storage: world.storage, reads: [editing, needsEditor(world), editing], finals: [advanced, advanced, waiting] });
    expect(await moved.run()).toEqual({ kind: "wait", dueAt: at(60_000) });
    expect(moved.log.finals.map(evidence => evidence?.outcome.kind ?? null)).toEqual([null, "empty_pool", null]);
    expect(moved.log.delivered).toEqual([]);

    const replay = parentRun({ prepare: [{ kind: "completed", dispatchIds: [] }], finals: [{ kind: "completed", dispatchIds: ["render"] }] });
    expect(await replay.run()).toEqual({ kind: "complete", outcome: "completed" });
    expect(replay.log.delivered).toEqual([["render"]]);
  });

  test("a fifth pass is left to the step retry", async () => {
    const { log, run } = parentRun({ reads: [proposing, proposing, proposing, proposing], finals: [advanced, advanced, advanced, advanced] });
    await expect(run()).rejects.toMatchObject({ code: "selection_phase_busy", disposition: "retryable" });
    expect(log.finals).toHaveLength(4);
    expect(log.delivered).toEqual([]);
  });

  test("a pool that needs no editor ends without an editor row", async () => {
    for (const [options, outcome] of [
      [{ clips: [], contentPack: { mode: "caption_only" as const } }, "caption_only"],
      [{ clips: [] }, "empty_pool"],
      [{ clips: Array.from({ length: 201 }, () => raw(0, 49)) }, "failure"],
    ] as const) {
      const world = await selectionWorld(options as never);
      const { log, run } = parentRun({ storage: world.storage, reads: [needsEditor(world)], finals: [{ kind: "failed", dispatchIds: [] }] });
      await run();
      expect(log.ensures).toEqual([]);
      const evidence = log.finals[0]!;
      expect(evidence.outcome.kind).toBe(outcome);
      expect(evidence.proof).toBe(world.proof);
      if (evidence.outcome.kind === "caption_only") expect(evidence.outcome.clips).toHaveLength(1);
      if (evidence.outcome.kind === "failure") expect(evidence.outcome.code).toBe("selection_request_too_large");
    }
  });

  test("a caption-only pool whose proof names other than one proposer row fails the run instead of finalizing", async () => {
    const world = await selectionWorld({ clips: [], contentPack: { mode: "caption_only" } });
    const proof = { ...world.proof, windowCount: CLIP_SELECTION_PASSES };
    const { log, run } = parentRun({ storage: world.storage, reads: [{ kind: "needs_editor", parent, proof }], finals: [{ kind: "failed", dispatchIds: [] }] });
    await run();
    expect(log.ensures).toEqual([]);
    expect(log.finals[0]).toEqual({ proof, outcome: { kind: "failure", code: "selection_result_invalid" } });
  });

  test("a failed proposer and an oversized pool lose only their own editor rows", async () => {
    const oversized = Array.from({ length: 201 }, () => raw(0, 49));
    const world = await selectionWorld({ failedSlots: [1], slotPools: { 3: oversized } });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    restores.push(warn);
    const { log, run } = parentRun({ storage: world.storage, reads: [needsEditor(world), editing], ensures: [created], finals: [waiting] });
    await run();
    expect(world.proof.windows.map(receipt => receipt.windowIndex)).toEqual([0, 2, 3, 4]);
    expect((log.ensures[0]!.editors as Array<{ windowIndex: number }>).map(editor => editor.windowIndex)).toEqual([5, 7, 9]);
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual({ level: "warn", message: "clip_selection_oversized_pools", workflowRunId: parent.id, oversizedPools: 1 });
    // Only when no editor can be made does an oversized pool fail the run.
    const allOversized = await selectionWorld({ failedSlots: [0, 1, 2], slotPools: { 3: oversized, 4: oversized } });
    const failing = parentRun({ storage: allOversized.storage, reads: [needsEditor(allOversized)], finals: [{ kind: "failed", dispatchIds: [] }] });
    await failing.run();
    expect(failing.log.finals[0]!.outcome).toEqual({ kind: "failure", code: "selection_request_too_large" });
  });

  test("evidence that cannot be read fails the run only when the loss is permanent", async () => {
    const world = await selectionWorld();
    const failing = (error: Error): ClipSelectionControlPorts["storage"] => ({ ...world.storage, read: async () => { throw error; } });
    const permanent = parentRun({ storage: failing(new WorkflowFailure("selection_object_missing", "permanent", "gone")), reads: [needsEditor(world)], finals: [{ kind: "failed", dispatchIds: [] }] });
    await permanent.run();
    expect(permanent.log.finals[0]!.outcome).toEqual({ kind: "failure", code: "selection_result_invalid" });
    const transient = parentRun({ storage: failing(new Error("timeout")), reads: [needsEditor(world)] });
    await expect(transient.run()).rejects.toMatchObject({ code: "selection_result_unavailable", disposition: "retryable" });
    expect(transient.log.finals).toEqual([]);
  });

  /** Runs the editor window for real, then returns what `readFinalization` reports over its row. */
  async function editedState(answer: string) {
    const world = await selectionWorld();
    const window = editorWindow(world, { generate: async () => completed(answer) });
    await window.run();
    const stored = world.objects.get("editor-result")!;
    const editor = { id: `w-${world.windowCount}`, generation: 1, windowIndex: world.windowCount, inputHash: world.inputHash, tokensUsed: 70, providerRequestId: "req-e",
      result: { storageKey: "editor-result", etag: '"w"', sha256: await clipSelectionBytesHash(stored), byteLength: stored.byteLength } };
    return { world, state: { kind: "edited", parent, proof: { ...world.proof, editors: [editor] } } };
  }

  test("the editor's picks become rows in merged order, with the audit's and the merge's counts", async () => {
    const { world, state } = await editedState(twoPicks);
    const outcome = await finalizeEdited(world, state);
    if (outcome.kind !== "edited") throw new Error(`Expected edited, got ${outcome.kind}`);
    expect(outcome.clips.map(clip => clip.title)).toEqual(["Ranked first", "Ranked second"]);
    // Five proposers at 100 tokens each, and the one editor.
    for (const clip of outcome.clips) expect(clip).toMatchObject({ llmProvider: "openai", llmModel: "gpt-6.1-terra", llmTokensUsed: 570 });
    expect(outcome.counts).toEqual({ editors: 1, passes: 5, failedProposers: 0, oversizedPools: 0, uncoveredWindows: [], screened: 0, candidates: 2, delivered: 2, rejected: 0,
      noValidCuts: 0, merged: 2, mergeRejected: { same_payoff_line: 0, near_duplicate: 0, below_score_floor: 0, over_safety_cap: 0 }, editorInputTokens: 50, editorOutputTokens: 20 });
  });

  test("an editor that picked nothing finalizes with no rows", async () => {
    const { world, state } = await editedState(editorAnswer([]));
    expect(await finalizeEdited(world, state)).toMatchObject({ kind: "edited", clips: [], counts: { delivered: 0, noValidCuts: 1, merged: 0 } });
  });

  test("an editor result bound to other proposer results fails the run", async () => {
    const { world, state } = await editedState(twoPicks);
    const stored = JSON.parse(new TextDecoder().decode(world.objects.get("editor-result")!));
    const other = await selectionInput.encodeClipSelectionEditorResult({ ...stored, proposerResultHash: "f".repeat(64) });
    world.objects.set("editor-result", other.bytes);
    const [editor] = (state.proof as unknown as { editors: Array<{ result: { sha256: string; byteLength: number } }> }).editors;
    Object.assign(editor!.result, { sha256: other.sha256, byteLength: other.byteLength });
    expect(await finalizeEdited(world, state)).toEqual({ kind: "failure", code: "selection_result_invalid" });
  });
});

/* ------------------------------- the editor rows' creation ------------------------------- */

/** The world's proposer rows, as the database holds them: completed ones with their results, failed ones without. */
function proposerRows(world: World): Array<Record<string, unknown>> {
  const plan = buildClipSelectionPlan(world.frozen.planning);
  if (plan.kind !== "selection") throw new Error("Expected a selection plan");
  return world.slots.map(slot => {
    const receipt = world.proof.windows.find(item => item.windowIndex === slot), window = plan.windows[slot % plan.windows.length]!;
    return { id: receipt?.id ?? `w-${slot}`, generation: 1, projectId: parent.projectId, workflowRunId: parent.id, workflowGeneration: 1, deploymentEpoch: 1, windowIndex: slot,
      windowCount: world.windowCount, startSec: window.startSec, endSec: window.endSec, status: receipt ? "completed" : "failed", selectionHash: world.input.sha256,
      transcriptId: "t", transcriptGeneration: 1, transcriptAttemptId: null, transcriptContentHash: "c", sourceRevision: 1, sourceAudioId: null, sourceAudioBindingHash: null,
      inputStorageKey: world.input.storageKey, inputEtag: world.input.etag, inputChecksumSha256: world.input.sha256, inputByteLength: BigInt(world.input.byteLength),
      resultStorageKey: receipt?.result.storageKey ?? null, resultEtag: receipt?.result.etag ?? null, resultHash: receipt?.result.sha256 ?? null,
      resultByteLength: receipt ? BigInt(receipt.result.byteLength) : null, tokensUsed: receipt?.tokensUsed ?? null, providerRequestId: receipt?.providerRequestId ?? null };
  });
}

/** A preparation over the world's completed proposer rows, with a transaction double that records inserts. */
function editorCreation(world: World) {
  const rows = proposerRows(world);
  const inserts: Array<Record<string, unknown>> = [];
  const tx = { $queryRaw: async () => [], clipSelectionWindow: { findMany: async () => [...rows],
    create: async ({ data }: { data: Record<string, unknown> }) => { inserts.push(data); const row = { id: `w-${String(data.windowIndex)}`, status: "queued", ...data }; rows.push(row); return row; } } };
  restores.push(spyOn(selectionWindow, "lockClipSelectionParent").mockImplementation((async () => ({ run: { id: parent.id, generation: 1, deploymentEpoch: 1, status: "waiting" }, now: T0, transcript: {} })) as never));
  restores.push(spyOn(selectionWindow, "clipSelectionLineageCurrent").mockImplementation(() => true));
  restores.push(spyOn(selectionWindow, "registerClipSelectionWindow").mockImplementation((async (_tx: unknown, row: { id: string }) => ({ dispatchId: `driver-${row.id}`, subject: { kind: "clip_selection_window", id: row.id } })) as never));
  restores.push(spyOn(executionDispatch, "appendExecutionDispatch").mockImplementation((async (_tx: unknown, input: { subject: { id: string } }) => ({ reference: { dispatchId: `deadline-${input.subject.id}` } })) as never));
  const preparation = createClipSelectionPreparation({ database: () => ({ $transaction: async (body: (client: unknown) => Promise<unknown>) => body(tx) }) as never, storage: world.storage,
    provider: world.frozen.provider, editorProvider: editorPass.provider });
  return { preparation, inserts };
}

test("the editor row is created once, with two attempts and its own 16-minute deadline", async () => {
  const world = await selectionWorld();
  const { preparation, inserts } = editorCreation(world);
  const request = { proof: world.proof, editors: [{ windowIndex: 5, inputHash: world.inputHash, estimatedTokens: 1234 }] };

  expect(await preparation.ensureEditorWindows(parentReference, request)).toEqual({ kind: "created", dispatchIds: ["driver-w-5", "deadline-w-5"] });
  expect(await preparation.ensureEditorWindows(parentReference, request)).toEqual({ kind: "exists", statuses: ["queued"], dispatchIds: ["driver-w-5", "deadline-w-5"] });
  expect(inserts).toHaveLength(1);
  expect(inserts[0]).toMatchObject({ windowIndex: 5, windowCount: 5, maxAttempts: 2, inputHash: world.inputHash, estimatedTokens: 1234, startSec: 0, endSec: 400,
    selectionHash: world.input.sha256, inputStorageKey: "input", operationDeadlineAt: at(960_000), createdAt: T0, providerQueuedAt: T0 });
});

/* ---------------------------------- several windows ---------------------------------- */

/** Three 1240 s plan windows, so 15 proposer rows; in every pass the middle window returned no usable candidate. */
const threeWindows = (options: { failedSlots?: number[] } = {}) => selectionWorld({ durationSec: 3720, windows: [[raw(0, 49), raw(120, 169)], [], [raw(2600, 2649), raw(2700, 2749)]], ...options });

describe("one editor row per proposer row with candidates", () => {
  test("the parent asks for the slots of windows 0 and 2 in every pass, each bound to its own proposer result", async () => {
    const world = await threeWindows();
    const { log, run } = parentRun({ storage: world.storage, reads: [needsEditor(world), editing], ensures: [created], finals: [waiting] });
    await run();
    const slots = world.slots.filter(slot => slot % 3 !== 1), editors = await Promise.all(slots.map(world.editorOf));
    expect(log.ensures).toEqual([{ proof: world.proof, editors: editors.map((editor, index) => ({ windowIndex: editor.windowIndex, inputHash: editor.inputHash,
      estimatedTokens: Math.ceil((CLIP_EDITOR_SYSTEM_PROMPT.length + world.request(slots[index]).userPrompt.length) / 4) + world.request(slots[index]).maxOutputTokens })) }]);
    expect(editors.map(editor => editor.windowIndex)).toEqual([15, 17, 18, 20, 21, 23, 24, 26, 27, 29]);
    // Five passes send the same prompt over a window, but each editor binds its own proposer's result.
    expect(new Set(editors.map(editor => editor.inputHash)).size).toBe(10);
    // Each request holds its own proposer row's candidates, marked with the plan window; context may reach past the window's edge.
    expect(world.request(2).candidates.map(candidate => candidate.windowIndex)).toEqual([2, 2]);
    expect(world.request(14).candidates.map(candidate => candidate.windowIndex)).toEqual([2, 2]);
    expect(world.request(0).userPrompt).not.toContain("#260 ");
  });

  test("creates the whole set in one call, refuses a bad slot or input hash before any insert, and reports an existing set", async () => {
    const world = await threeWindows();
    const editors = await Promise.all([0, 2].map(world.editorOf));
    const request = { proof: world.proof, editors: editors.map(editor => ({ windowIndex: editor.windowIndex, inputHash: editor.inputHash, estimatedTokens: 1000 })) };
    // Slot 2 failed in this world, so no editor may sit over it.
    const gap = await threeWindows({ failedSlots: [2] });
    for (const wrong of [
      { editors: [request.editors[0]!, { ...request.editors[1]!, inputHash: "9".repeat(64) }], error: "selection_editor_input_conflict" },
      { editors: [request.editors[1]!, request.editors[0]!], error: "selection_editor_slot_invalid" },
      { editors: [request.editors[0]!, { ...request.editors[1]!, windowIndex: 30 }], error: "selection_editor_slot_invalid" },
      { editors: [{ ...request.editors[0]!, windowIndex: 2 }], error: "selection_editor_slot_invalid" },
      { editors: [], error: "selection_editor_slot_invalid" },
      { target: gap, editors: [{ windowIndex: 17, inputHash: "9".repeat(64), estimatedTokens: 1000 }], error: "selection_editor_slot_invalid" },
    ]) {
      const target = wrong.target ?? world;
      const { preparation, inserts } = editorCreation(target);
      await expect(preparation.ensureEditorWindows(parentReference, { proof: target.proof, editors: wrong.editors })).rejects.toThrow(wrong.error);
      expect(inserts).toEqual([]);
      for (const spy of restores.splice(0)) spy.mockRestore();
    }
    const { preparation, inserts } = editorCreation(world);
    expect(await preparation.ensureEditorWindows(parentReference, request)).toEqual({ kind: "created", dispatchIds: ["driver-w-15", "deadline-w-15", "driver-w-17", "deadline-w-17"] });
    expect(inserts.map(row => [row.windowIndex, row.windowCount, row.startSec, row.endSec, row.inputHash])).toEqual(editors.map(editor => [editor.windowIndex, 15, editor.startSec, editor.endSec, editor.inputHash]));
    expect(await preparation.ensureEditorWindows(parentReference, request)).toEqual({ kind: "exists", statuses: ["queued", "queued"],
      dispatchIds: ["driver-w-15", "deadline-w-15", "driver-w-17", "deadline-w-17"] });
    expect(inserts).toHaveLength(2);
  });

  test("each editor row reads only its own window, and finalization merges the rows", async () => {
    const world = await threeWindows();
    const stored: Array<{ storageKey: string; sha256: string; byteLength: number }> = [];
    for (const [index, answer] of [[0, editorAnswer([pick(1, 1, 0, 4, "Window zero"), pick(2, 2, 12, 16, "Window zero again")])],
      [2, editorAnswer([pick(1, 2, 270, 274, "Window two"), pick(2, 1, 258, 264, "Window two again")])]] as const) {
      const editor = await world.editorOf(index);
      let request: Parameters<ClipSelectionControlPorts["provider"]["generate"]>[0] | undefined;
      const ports = {
        preparation: { readWindow: async () => ({ parent, status: "queued", role: "editor", selectionHash: world.input.sha256, windowCount: world.windowCount, windowIndex: editor.windowIndex,
          startSec: editor.startSec, endSec: editor.endSec,
          input: world.input, proposer: editor.proposer }) },
        lifecycle: {
          admit: async () => ({ kind: "acquired", attempt: {}, dispatchIds: [] }),
          start: async () => ({ kind: "started", now: T0, leaseExpiresAt: at(240_000), operationDeadlineAt: at(960_000) }),
          planResultWrite: async () => ({ storageKey: `editor-${editor.windowIndex}` }),
          complete: async () => ({ kind: "completed", dispatchIds: [] }),
          retry: async (_attempt: unknown, value: unknown) => { throw new Error(`Unexpected retry ${JSON.stringify(value)}`); },
        },
        storage: world.storage, deliver: async () => {}, releaseDatabase: async () => {},
        provider: { generate: async (value: typeof request) => { request = value; return completed(answer); } },
      } as unknown as ClipSelectionControlPorts;
      const reference = { subject: { id: `w-${editor.windowIndex}` }, inputHash: editor.inputHash } as unknown as ExecutionDispatchReference;
      expect(await createClipSelectionControl(ports).runWindow(reference)).toEqual({ kind: "complete", outcome: "completed" });
      expect(request!.userPrompt).toBe(world.request(index).userPrompt);
      const bytes = world.objects.get(`editor-${editor.windowIndex}`)!;
      stored.push({ storageKey: `editor-${editor.windowIndex}`, sha256: await clipSelectionBytesHash(bytes), byteLength: bytes.byteLength });
    }
    const editors = await Promise.all([0, 2].map(async (index, at) => {
      const editor = await world.editorOf(index);
      return { id: `w-${editor.windowIndex}`, generation: 1, windowIndex: editor.windowIndex, inputHash: editor.inputHash, tokensUsed: 70, providerRequestId: "req-e",
        result: { ...stored[at]!, etag: '"w"' } };
    }));
    const outcome = await finalizeEdited(world, { kind: "edited", parent, proof: { ...world.proof, editors } });
    if (outcome.kind !== "edited") throw new Error(`Expected edited, got ${outcome.kind}`);
    // Scores 79, 78 in each row: sorted by score, then window.
    expect(outcome.clips.map(clip => clip.title)).toEqual(["Window zero", "Window two", "Window zero again", "Window two again"]);
    // Window 1 had no candidate in any pass, so no editor row covered it.
    expect(outcome.counts).toMatchObject({ editors: 2, passes: 5, failedProposers: 0, uncoveredWindows: [1], candidates: 4, delivered: 4, merged: 4, editorInputTokens: 100, editorOutputTokens: 40 });
    expect(outcome.clips[0]).toMatchObject({ llmTokensUsed: 1500 + 140 });
  });
});

test("two plan windows stage ten proposer rows, pass-major, each with its own input hash and its plan window's prompt", async () => {
  const world = await selectionWorld({ durationSec: 2400, windows: [[], []] });
  const rows = plannedProposerRows(world.frozen.planning);
  const plan = buildClipSelectionPlan(world.frozen.planning);
  if (plan.kind !== "selection") throw new Error("Expected a selection plan");
  expect(plan.windows).toHaveLength(2);
  expect(rows.map(row => row.windowIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  for (const row of rows) {
    const window = plan.windows[row.windowIndex % 2]!;
    expect([row.startSec, row.endSec, row.userPrompt]).toEqual([window.startSec, window.endSec, rows[row.windowIndex % 2]!.userPrompt]);
  }
  expect(rows[0]!.userPrompt).not.toBe(rows[1]!.userPrompt);
  const hashes = await Promise.all(rows.map(row => clipSelectionWindowInputHash({ selectionHash: world.input.sha256, windowIndex: row.windowIndex, startSec: row.startSec, endSec: row.endSec })));
  expect(new Set(hashes).size).toBe(10);
  // A Captioned Video stages its one placeholder row.
  const captioned = await selectionWorld({ contentPack: { mode: "caption_only" } });
  expect(plannedProposerRows(captioned.frozen.planning).map(row => [row.windowIndex, row.userPrompt])).toEqual([[0, null]]);
});

test("preparation persists K × W proposer rows, each carrying windowCount K × W, and registers each one's driver and deadline", async () => {
  // A 2400 s source is two plan windows.
  const rows: Array<Record<string, unknown>> = [];
  const objects = new Map<string, Uint8Array>();
  const tx = { $queryRaw: async () => [], workflowRun: { update: async () => ({}) }, mediaCleanupObligation: { updateMany: async () => ({ count: 0 }) },
    transcript: { findUniqueOrThrow: async () => ({ id: "00000000-0000-4000-8000-000000000003", selectionGeneration: 1, workflowAttemptId: null, selectionContentHash: "b".repeat(64), sourceRevision: 1,
      sourceAudioId: null, sourceAudio: null, durationSeconds: 2400, utterancesJson: sentences.slice(0, 240), text: "transcript", speakerCount: 1, languageCode: "en" }) },
    clipSelectionWindow: { findMany: async () => [...rows], create: async ({ data }: { data: Record<string, unknown> }) => { const row = { status: "queued", generation: 1, retryAt: null, ...data }; rows.push(row); return row; } } };
  const base = capsule(await schemaHash(CLIP_DETECTION_JSON_SCHEMA));
  restores.push(spyOn(selectionWindow, "lockClipSelectionParent").mockImplementation((async () => ({ now: T0, transcript: { id: base.transcript.id },
    run: { id: parent.id, generation: 1, deploymentEpoch: 1, status: "queued", contentPack: { ...base.planning.contentPack, draft: false } },
    project: { id: parent.projectId, workspaceId: "workspace", title: "Title", sourceDurationSeconds: 2400, sourceProbe: null, brandSnapshot: null, brandProfileSnapshot: null, brandProfileId: null } })) as never));
  restores.push(spyOn(mediaCleanup, "admitMediaCleanupObligations").mockImplementation((async () => {}) as never));
  restores.push(spyOn(executionObjectCleanup, "lockPlannedExecutionObject").mockImplementation((async () => {}) as never));
  restores.push(spyOn(selectionWindow, "registerClipSelectionWindow").mockImplementation((async (_tx: unknown, row: { id: string }) => ({ dispatchId: `driver-${row.id}`, subject: { kind: "clip_selection_window", id: row.id } })) as never));
  restores.push(spyOn(executionDispatch, "appendExecutionDispatch").mockImplementation((async (_tx: unknown, input: { subject: { id: string } }) => ({ reference: { dispatchId: `deadline-${input.subject.id}` } })) as never));
  const storage: ClipSelectionControlPorts["storage"] = {
    read: async reference => objects.get(reference.storageKey)!,
    write: async (key, bytes) => { objects.set(key, bytes); return { etag: '"w"', byteLength: bytes.byteLength, sha256: await clipSelectionBytesHash(bytes) }; },
  };
  const preparation = createClipSelectionPreparation({ database: () => ({ $transaction: async (body: (client: unknown) => Promise<unknown>) => body(tx) }) as never, storage,
    provider: base.provider, editorProvider: editorPass.provider });
  const prepared = await preparation.prepare(parentReference);
  if (prepared.kind !== "prepared") throw new Error(`Expected prepared, got ${prepared.kind}`);
  const count = CLIP_SELECTION_PASSES * 2;
  expect(prepared.windowCount).toBe(count);
  expect(rows.map(row => [row.windowIndex, row.windowCount])).toEqual(Array.from({ length: count }, (_, slot) => [slot, count]));
  expect(rows.map(row => row.startSec)).toEqual(Array.from({ length: count }, (_, slot) => rows[slot % 2]!.startSec));
  expect(prepared.dispatchIds).toHaveLength(2 * count);
  expect(new Set(rows.map(row => row.inputHash)).size).toBe(count);
});

test("a kept clip takes its own pass's seed when two passes share a plan window, a candidate id and the cut's context", async () => {
  // One 400 s plan window. Pass 1's candidate 1 is another moment with another category and emotional intensity, and its
  // cut lies inside pass 0's context too, so only the pass tells the two seeds apart.
  const world = await selectionWorld({ slotPools: { 1: [{ ...raw(60, 109), category: "story", emotional_intensity: 90 }, raw(120, 169)] } });
  for (const slot of [0, 1]) {
    const request = world.request(slot);
    expect(request.candidates.map(candidate => candidate.id)).toContain(1);
    expect(request.contextIds).toEqual(expect.arrayContaining([0, 4, 6, 10]));
  }
  expect(world.request(0).candidates.find(candidate => candidate.id === 1)!.seed).toMatchObject({ category: "insight", emotionalIntensity: 50 });
  const stored: Array<{ slot: number; storageKey: string; sha256: string; byteLength: number }> = [];
  for (const [slot, answer] of [[0, editorAnswer([pick(1, 1, 0, 4, "Pass zero")])], [1, editorAnswer([pick(1, 1, 6, 10, "Pass one")])]] as const) {
    const editor = await world.editorOf(slot);
    const ports = {
      preparation: { readWindow: async () => ({ parent, status: "queued", role: "editor", selectionHash: world.input.sha256, windowCount: world.windowCount, windowIndex: editor.windowIndex,
        startSec: editor.startSec, endSec: editor.endSec, input: world.input, proposer: editor.proposer }) },
      lifecycle: {
        admit: async () => ({ kind: "acquired", attempt: {}, dispatchIds: [] }),
        start: async () => ({ kind: "started", now: T0, leaseExpiresAt: at(240_000), operationDeadlineAt: at(960_000) }),
        planResultWrite: async () => ({ storageKey: `editor-${editor.windowIndex}` }),
        complete: async () => ({ kind: "completed", dispatchIds: [] }),
        retry: async (_attempt: unknown, value: unknown) => { throw new Error(`Unexpected retry ${JSON.stringify(value)}`); },
      },
      storage: world.storage, deliver: async () => {}, releaseDatabase: async () => {},
      provider: { generate: async () => completed(answer) },
    } as unknown as ClipSelectionControlPorts;
    expect(await createClipSelectionControl(ports).runWindow({ subject: { id: `w-${editor.windowIndex}` }, inputHash: editor.inputHash } as unknown as ExecutionDispatchReference))
      .toEqual({ kind: "complete", outcome: "completed" });
    const bytes = world.objects.get(`editor-${editor.windowIndex}`)!;
    stored.push({ slot, storageKey: `editor-${editor.windowIndex}`, sha256: await clipSelectionBytesHash(bytes), byteLength: bytes.byteLength });
  }
  const editors = await Promise.all(stored.map(async ({ slot, ...result }) => {
    const editor = await world.editorOf(slot);
    return { id: `w-${editor.windowIndex}`, generation: 1, windowIndex: editor.windowIndex, inputHash: editor.inputHash, tokensUsed: 70, providerRequestId: "req-e", result: { ...result, etag: '"w"' } };
  }));
  const outcome = await finalizeEdited(world, { kind: "edited", parent, proof: { ...world.proof, editors } });
  if (outcome.kind !== "edited") throw new Error(`Expected edited, got ${JSON.stringify(outcome)}`);
  // Equal score, window and row rank: the earlier pass first. Each clip carries its own pass's seed metadata.
  expect(outcome.clips.map(clip => [clip.title, Math.round(clip.startSec), clip.category, clip.emotionalIntensityScore])).toEqual([["Pass zero", 0, "insight", 50], ["Pass one", 60, "story", 90]]);
  expect(outcome.counts).toMatchObject({ editors: 2, passes: 5, merged: 2, uncoveredWindows: [] });
});

/* ------------------------- the editor set under a staging transaction ------------------------- */

type StagedTx = { attempt: number; release: () => void; staged: { rows: Array<Record<string, unknown>>; dispatches: string[]; inserts: number; registrations: number } };

/** A preparation whose transaction double stages every row and dispatch and commits them only when the body
 * returns. The parent lock is held from acquisition until commit or rollback, as PostgreSQL holds it. Each
 * transaction tags its row ids with its attempt number, so a leftover from a failed attempt is visible. */
function stagedEditorCreation(world: World) {
  const committed = { rows: proposerRows(world), dispatches: new Set<string>() };
  const db = { committed, inserts: 0, fault: null as { insert?: number; registration?: number } | null };
  let attempts = 0, tail = Promise.resolve();
  const turn = () => new Promise(resolve => setTimeout(resolve, 0));
  const begin = () => {
    const fault = db.fault;
    const tx = { attempt: ++attempts, release: () => {}, staged: { rows: [], dispatches: [], inserts: 0, registrations: 0 } } as StagedTx & Record<string, unknown>;
    const registration = (id: string) => {
      if (fault?.registration === ++tx.staged.registrations) throw new Error("injected registration failure");
      tx.staged.dispatches.push(id);
    };
    Object.assign(tx, { $queryRaw: async () => [], register: registration, clipSelectionWindow: {
      findMany: async () => [...committed.rows, ...tx.staged.rows],
      create: async ({ data }: { data: Record<string, unknown> }) => {
        await turn();
        if (fault?.insert === ++tx.staged.inserts) throw new Error("injected insert failure");
        const row = { id: `w-${String(data.windowIndex)}-t${tx.attempt}`, status: "queued", ...data };
        tx.staged.rows.push(row);
        db.inserts++;
        return row;
      } } });
    return tx;
  };
  restores.push(spyOn(selectionWindow, "lockClipSelectionParent").mockImplementation((async (tx: StagedTx) => {
    const held = tail;
    tail = new Promise<void>(resolve => { tx.release = resolve; });
    await held;
    return { run: { id: parent.id, generation: 1, deploymentEpoch: 1, status: "waiting" }, now: T0, transcript: {} };
  }) as never));
  restores.push(spyOn(selectionWindow, "clipSelectionLineageCurrent").mockImplementation(() => true));
  restores.push(spyOn(selectionWindow, "registerClipSelectionWindow").mockImplementation((async (tx: { register(id: string): void }, row: { id: string }) => {
    await turn();
    tx.register(`driver-${row.id}`);
    return { dispatchId: `driver-${row.id}`, subject: { kind: "clip_selection_window", id: row.id } };
  }) as never));
  restores.push(spyOn(executionDispatch, "appendExecutionDispatch").mockImplementation((async (tx: { register(id: string): void }, input: { subject: { id: string } }) => {
    tx.register(`deadline-${input.subject.id}`);
    return { reference: { dispatchId: `deadline-${input.subject.id}` } };
  }) as never));
  const database = { $transaction: async (body: (client: unknown) => Promise<unknown>) => {
    const tx = begin();
    try {
      const result = await body(tx);
      committed.rows.push(...tx.staged.rows);
      for (const id of tx.staged.dispatches) committed.dispatches.add(id);
      return result;
    } finally {
      tx.release();
    }
  } };
  const preparation = createClipSelectionPreparation({ database: () => database as never, storage: world.storage, provider: world.frozen.provider, editorProvider: editorPass.provider });
  const editors = () => committed.rows.filter(row => row.windowIndex as number >= (row.windowCount as number)).map(row => row.id);
  return { db, preparation, editors };
}

describe("the editor set under a staging transaction", () => {
  async function setRequest(world: World) {
    const editors = await Promise.all([0, 2].map(world.editorOf));
    return { proof: world.proof, editors: editors.map(editor => ({ windowIndex: editor.windowIndex, inputHash: editor.inputHash, estimatedTokens: 1000 })) };
  }

  test("a failure after the first editor insert commits nothing, and the retry creates the whole set alone", async () => {
    // The second insert fails; then the second editor's driver registration fails, after both inserts and the first editor's dispatches.
    for (const fault of [{ insert: 2 }, { registration: 3 }]) {
      const world = await threeWindows();
      const request = await setRequest(world);
      const { db, preparation, editors } = stagedEditorCreation(world);
      db.fault = fault;
      await expect(preparation.ensureEditorWindows(parentReference, request)).rejects.toThrow("injected");
      expect(db.inserts).toBeGreaterThanOrEqual(1);
      expect(editors()).toEqual([]);
      expect([...db.committed.dispatches]).toEqual([]);

      db.fault = null;
      const dispatchIds = ["driver-w-15-t2", "deadline-w-15-t2", "driver-w-17-t2", "deadline-w-17-t2"];
      expect(await preparation.ensureEditorWindows(parentReference, request)).toEqual({ kind: "created", dispatchIds });
      expect(editors()).toEqual(["w-15-t2", "w-17-t2"]);
      expect([...db.committed.dispatches]).toEqual(dispatchIds);
      for (const spy of restores.splice(0)) spy.mockRestore();
    }
  });

  test("an early request for an editor beside a running proposer is refused before any insert", async () => {
    // One plan window, five proposer slots: slot 0 completed, slot 1 still running, the rest failed. The proof binds slot 0 alone and matches.
    const world = await selectionWorld({ failedSlots: [1, 2, 3, 4] });
    const { db, preparation, editors } = stagedEditorCreation(world);
    db.committed.rows[1]!.status = "running";
    const editor = await world.editorOf(0);
    expect(editor.windowIndex).toBe(5);
    await expect(preparation.ensureEditorWindows(parentReference, { proof: world.proof, editors: [{ windowIndex: 5, inputHash: editor.inputHash, estimatedTokens: 1000 }] }))
      .rejects.toThrow("selection_editor_phase_invalid");
    expect(db.inserts).toBe(0);
    expect(editors()).toEqual([]);
    expect([...db.committed.dispatches]).toEqual([]);
  });

  test("two parents racing over a multi-editor set create it once; the parent lock is held until commit", async () => {
    const world = await threeWindows();
    const request = await setRequest(world);
    const { db, preparation, editors } = stagedEditorCreation(world);
    const results = await Promise.all([preparation.ensureEditorWindows(parentReference, request), preparation.ensureEditorWindows(parentReference, request)]);
    expect(results.map(result => result.kind).sort()).toEqual(["created", "exists"]);
    expect(db.inserts).toBe(2);
    expect(editors()).toEqual(["w-15-t1", "w-17-t1"]);
    const exists = results.find(result => result.kind === "exists")!;
    expect(exists).toEqual({ kind: "exists", statuses: ["queued", "queued"], dispatchIds: ["driver-w-15-t1", "deadline-w-15-t1", "driver-w-17-t1", "deadline-w-17-t1"] });
  });
});
