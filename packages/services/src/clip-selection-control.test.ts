import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { contentPackSchema, DEFAULT_CAPTION_PRESET, studioEditsSchema, type ClipSelectionInput, type ContentPack, type TranscriptUtterance } from "@narriflow/validators";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { buildClipEditorRequest } from "./clip-editor-pass";
import { CLIP_EDITOR_JSON_SCHEMA, CLIP_EDITOR_SYSTEM_PROMPT } from "./clip-editor-prompt";
import { createClipSelectionControl, type ClipSelectionControlPorts } from "./clip-selection-control";
import type { PreparedClipSelectionFinalization } from "./clip-selection-finalization";
import * as selectionInput from "./clip-selection-input";
import { buildClipSelectionPlan } from "./clip-selection-plan";
import { createClipSelectionPreparation } from "./clip-selection-preparation";
import { createClipSelectionProvider, PROVIDER_RESPONSE_MAX_BYTES } from "./clip-selection-provider";
import { CLIP_DETECTION_JSON_SCHEMA, normalizeLlmClip, SYSTEM_PROMPT } from "./clip-selection-policy";
import * as selectionWindow from "./clip-selection-window";
import * as executionDispatch from "./execution-dispatch";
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
    planning: { projectTitle: "Title", contentPack: contentPackSchema.parse({ outputTypes: ["short_clip"], clipCountTarget: 3, clipDurationSecTarget: 45, platformPlaybookVersion: "platform-playbook-v1" }),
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
  return { encoded, input, reference, metadata: { parent, status: "queued", role: "proposer", ...window, input, proposers: [] } };
}

async function runWindow(responseSchemaHash: string) {
  const { encoded, input, reference, metadata } = await proposerFixture(responseSchemaHash);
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

test("a window sends its frozen output ceiling and caps a Retry-After at its deadline, not its lease", async () => {
  const { encoded, input, reference, metadata } = await proposerFixture();
  let body: unknown, failure: unknown, startOptions: unknown;
  const provider: ClipSelectionControlPorts["provider"] = { generate: request => createClipSelectionProvider({ ...request.configuration, apiKey: "test", now: () => T0,
    fetch: async (_url, init) => { body = JSON.parse(String(init?.body)); return Response.json({}, { status: 429, headers: { "retry-after": "60" } }); } }).generate(request) };
  const ports = {
    preparation: { readWindow: async () => metadata },
    lifecycle: {
      admit: async () => ({ kind: "acquired", attempt: {}, input, dispatchIds: [] }),
      start: async (_attempt: unknown, options: unknown) => { startOptions = options; return { kind: "started", now: T0, leaseExpiresAt: at(20_000), operationDeadlineAt: at(300_000) }; },
      retry: async (_attempt: unknown, value: unknown) => { failure = value; return { kind: "retried", dispatchIds: [] }; },
    },
    storage: { read: async () => encoded.bytes },
    deliver: async () => {},
    provider,
  } as unknown as ClipSelectionControlPorts;
  await createClipSelectionControl(ports).runWindow(reference);
  expect(body).toMatchObject({ model: "gpt-6-luna", text: { format: { name: "clip_detection" } }, max_output_tokens: 32_000 });
  expect(failure).toEqual({ code: "openai_request_failed", dueAt: at(60_000) });
  expect(startOptions).toEqual({ minRemainingMs: 1 });
});

test("a proposer's call ends 90 s after it starts, or with its lease when the start reply is slow", async () => {
  const { encoded, input, reference, metadata } = await proposerFixture();
  for (const [leaseMs, delayMs, abortMs] of [[120_000, 0, 90_000], [60_000, 20_000, 40_000]] as const) {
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
      provider: { generate: async () => ({ kind: "retry", code: "openai_request_failed", dueAt: at(1), providerRequestId: null, rateLimitHeaders: {} }) },
      now: () => new Date(clock),
    } as unknown as ClipSelectionControlPorts;
    await createClipSelectionControl(ports).runWindow(reference);
    expect(timeouts.mock.calls).toEqual([[abortMs]]);
    timeouts.mockRestore();
  }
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
const sentences: TranscriptUtterance[] = Array.from({ length: 40 }, (_, i) => ({ index: i, speaker: 0, speakerLabel: "Speaker 1", startSec: i * 10, endSec: i * 10 + 9,
  text: `Line${i} ends${i}.`, confidence: null, words: [{ word: `Line${i}`, startSec: i * 10, endSec: i * 10 + 4, confidence: null }, { word: `ends${i}.`, startSec: i * 10 + 5, endSec: i * 10 + 9, confidence: null }] }));
const raw = (startSec: number, endSec: number) => ({ title: "Proposed", start_time: startSec, end_time: endSec, hook_text: "A hook", payoff_text: "A payoff", reasoning: "A reason", category: "insight",
  platform_fit: ["tiktok"], hook_strength: 60, emotional_intensity: 50, story_completeness_score: 90, broll_cues: [] });
const pick = (rank: number, candidate: number, start: number, end: number, title: string) => ({ rank, candidate_id: candidate, start_sentence: start, end_sentence: end, payoff_sentence: end,
  hook_line: "hook line", why: "Why it works", title, hook_score: 80, completeness_score: 85, moment_score: 70, overall_score: 80 - rank });
const editorAnswer = (clips: unknown[], candidates = 2) => JSON.stringify({ candidates: Array.from({ length: candidates }, (_, index) => ({ candidate_id: index + 1, point: "A point", flaw: "none", duplicate_of: 0, score: 70 })), clips });
/** Ranked against source order, so the rank order shows. */
const twoPicks = editorAnswer([pick(1, 2, 12, 16, "Ranked first"), pick(2, 1, 0, 4, "Ranked second")]);
const completed = (content: string) => ({ kind: "completed" as const, content, tokensUsed: 70, inputTokens: 50, outputTokens: 20, providerRequestId: "req-e", rateLimitHeaders: {} });

async function selectionWorld(options: { clips?: unknown[]; contentPack?: Partial<ContentPack>; editorPass?: Partial<ClipSelectionInput["editorPass"]> } = {}) {
  const base = capsule(await schemaHash(CLIP_DETECTION_JSON_SCHEMA));
  // A Captioned Video is the whole source and at most three minutes long.
  const captioned = options.contentPack?.mode === "caption_only", durationSec = captioned ? 150 : 400;
  const frozen: ClipSelectionInput = { ...base, editorPass: { ...editorPass, ...options.editorPass },
    planning: { ...base.planning, sourceDurationSec: durationSec, sourceProbeDurationSec: durationSec, utterances: sentences.slice(0, durationSec / 10), fullText: "transcript",
      contentPack: { ...base.planning.contentPack, minDurationSec: 25, preferredMinDurationSec: 30, preferredMaxDurationSec: 180, maxDurationSec: 180, ...options.contentPack } },
    editor: { ...base.editor, sourceDurationSec: durationSec, wholeSource: captioned } };
  const encoded = await encodeClipSelectionInput(frozen);
  const input = { storageKey: "input", etag: '"e"', sha256: encoded.sha256, byteLength: encoded.byteLength };
  const result = await selectionInput.encodeClipSelectionResult({ parentId: parent.id, parentGeneration: 1, selectionHash: input.sha256, windowIndex: 0 },
    JSON.stringify({ clips: options.clips ?? [raw(0, 49), raw(120, 169)] }), { tokensUsed: 100, providerRequestId: "req-p" });
  const objects = new Map<string, Uint8Array>([["input", encoded.bytes], ["result-0", result.bytes]]);
  const receipt = { id: "w-0", generation: 1, windowIndex: 0, tokensUsed: 100, providerRequestId: "req-p", result: { storageKey: "result-0", etag: '"r"', sha256: result.sha256, byteLength: result.byteLength } };
  const proof = { selectionHash: input.sha256, input, windows: [receipt] };
  const storage: ClipSelectionControlPorts["storage"] = {
    read: async reference => { const bytes = objects.get(reference.storageKey); if (!bytes) throw new Error("missing"); return bytes; },
    write: async (key, bytes) => { objects.set(key, bytes); return { etag: '"w"', byteLength: bytes.byteLength, sha256: await clipSelectionBytesHash(bytes) }; },
  };
  const inputHash = await selectionInput.clipSelectionEditorInputHash({ selectionHash: input.sha256, proposerResultHashes: [result.sha256], requestVersion: 2 });
  const request = () => {
    const plan = buildClipSelectionPlan(frozen.planning);
    if (plan.kind !== "selection") throw new Error("Expected a selection plan");
    return buildClipEditorRequest({ plan, rawClips: (options.clips ?? [raw(0, 49), raw(120, 169)]).map(clip => ({ windowIndex: 0, clip: normalizeLlmClip(clip as never)! })),
      projectTitle: "Title", sourceLanguageCode: "en", clipLengthPreset: frozen.planning.contentPack.clipLengthPreset });
  };
  return { frozen, input, objects, storage, proof, inputHash, request, reference: { subject: { id: "w-1" }, inputHash } as unknown as ExecutionDispatchReference };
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
}
function editorWindow(world: World, script: EditorScript = {}) {
  const log = { starts: [] as unknown[], requests: [] as Parameters<ClipSelectionControlPorts["provider"]["generate"]>[0][], retries: [] as unknown[], completes: [] as unknown[], roles: [] as string[] };
  let clock = T0.getTime();
  const ports = {
    preparation: { readWindow: async () => ({ parent, status: "queued", role: "editor", selectionHash: world.input.sha256, windowIndex: 1, startSec: 0, endSec: 400, input: world.input, proposers: world.proof.windows }) },
    lifecycle: {
      admit: async () => script.admit ?? { kind: "acquired", attempt: {}, dispatchIds: [] },
      expire: async () => ({ kind: "superseded", dispatchIds: [] }),
      start: async (_attempt: unknown, options: unknown) => { log.starts.push(options); clock += script.delayMs ?? 0;
        return script.start ?? { kind: "started", now: T0, leaseExpiresAt: at(380_000), operationDeadlineAt: at(600_000) }; },
      retry: async (_attempt: unknown, value: unknown) => { log.retries.push(value); return script.retry ?? { kind: "retried", dispatchIds: [] }; },
      planResultWrite: script.planResultWrite ?? (async () => { clock += script.settleMs ?? 0; return { storageKey: "editor-result" }; }),
      complete: async (_attempt: unknown, value: unknown) => { log.completes.push(value); return script.complete ?? { kind: "completed", dispatchIds: [] }; },
    },
    storage: world.storage,
    deliver: async () => {},
    provider: { generate: async (request: Parameters<ClipSelectionControlPorts["provider"]["generate"]>[0]) => { log.requests.push(request); return script.generate ? script.generate(request) : completed(twoPicks); } },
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
    expect(log.starts).toEqual([{ minRemainingMs: 190_000 }]);
    expect(log.requests).toHaveLength(1);
    expect(log.requests[0]).toMatchObject({ configuration: { model: "gpt-6.1-terra", reasoningEffort: "low" }, systemPrompt: CLIP_EDITOR_SYSTEM_PROMPT, userPrompt: world.request().userPrompt,
      schemaName: "clip_editor", schema: CLIP_EDITOR_JSON_SCHEMA, maxOutputTokens: world.request().maxOutputTokens, operationDeadlineAt: at(600_000) });
    expect(log.roles).toEqual(["editor"]);
    expect(log.completes[0]).toMatchObject({ storageKey: "editor-result", tokensUsed: 70, providerRequestId: "req-e" });
    const stored = world.objects.get("editor-result")!;
    const result = await selectionInput.decodeClipSelectionEditorResult(stored, { sha256: await clipSelectionBytesHash(stored), byteLength: stored.byteLength },
      { parentId: parent.id, parentGeneration: 1, selectionHash: world.input.sha256, proposerResultHashes: [world.proof.windows[0]!.result.sha256], requestVersion: 2 });
    expect(result).toMatchObject({ inputTokens: 50, outputTokens: 20, tokensUsed: 70 });
    expect(result.audit.proposer).toEqual({ model: "gpt-6-luna", tokensUsed: 100 });
  });

  test("ends the call 240 s after the start, or 120 s before a nearer lease or deadline, less a slow start reply", async () => {
    const world = await selectionWorld();
    for (const [leaseMs, deadlineMs, delayMs, abortMs] of [[380_000, 600_000, 0, 240_000], [360_000, 600_000, 0, 240_000], [300_000, 600_000, 0, 180_000],
      [380_000, 250_000, 0, 130_000], [300_000, 600_000, 30_000, 150_000]] as const) {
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
      [300_000, 600_000, { code: "executor_lease_expired", dueAt: at(121_000) }],
      [380_000, 300_000, { code: "operation_deadline_exceeded" }],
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
    const replay = editorWindow(world, { start: { kind: "already_started", now: T0, leaseExpiresAt: at(380_000), operationDeadlineAt: at(600_000) } });
    expect(await replay.run()).toEqual({ kind: "wait", dueAt: at(380_000) });
    expect(replay.log.requests).toHaveLength(0);
    for (const kind of ["failed", "superseded"]) {
      const { log, run } = editorWindow(world, { admit: { kind, dispatchIds: [] } });
      expect(await run()).toEqual({ kind: "complete", outcome: kind as "failed" });
      expect(log.starts).toHaveLength(0);
      expect(log.requests).toHaveLength(0);
    }
  });

  test("a slow settlement completes, and a lost owner ends superseded after the one call", async () => {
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

  test("an unusable answer or an oversize body fails the one attempt with no due time", async () => {
    const world = await selectionWorld();
    const envelope = editorWindow(world, { generate: async () => completed("{}") });
    await envelope.run();
    expect(envelope.log.retries).toEqual([{ code: "selection_editor_result_invalid" }]);

    const overflow = spyOn(selectionInput, "encodeClipSelectionEditorResult").mockRejectedValue(new Error("Selection object exceeds its bound"));
    restores.push(overflow);
    const encoder = editorWindow(world);
    await encoder.run();
    expect(encoder.log.retries).toEqual([{ code: "selection_editor_result_invalid" }]);
    expect(encoder.log.requests).toHaveLength(1);
    overflow.mockRestore();

    const oversize = editorWindow(world, { generate: request => createClipSelectionProvider({ ...request.configuration, apiKey: "test", now: () => T0,
      fetch: async () => new Response("x".repeat(PROVIDER_RESPONSE_MAX_BYTES + 1)) }).generate(request) });
    await oversize.run();
    expect(oversize.log.retries).toEqual([{ code: "openai_response_too_large" }]);
  });

  test("an answer that picks nothing completes", async () => {
    const world = await selectionWorld();
    const { log, run } = editorWindow(world, { generate: async () => completed(editorAnswer([])) });
    expect(await run()).toEqual({ kind: "complete", outcome: "completed" });
    expect(log.retries).toHaveLength(0);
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
      ensureEditorWindow: async (_reference: unknown, request: Record<string, unknown>) => { log.ensures.push(request); return next(ensures, "ensureEditorWindow"); },
    },
    lifecycle: { expire: async () => ({ kind: "superseded", dispatchIds: [] }) },
    finalization: { finalizeClipSelection: async (_reference: unknown, evidence: PreparedClipSelectionFinalization | null) => { log.finals.push(evidence); return next(finals, "finalizeClipSelection"); } },
    storage: script.storage,
    deliver: script.deliver ?? (async (ids: readonly string[]) => { log.delivered.push([...ids]); }),
    provider: { generate: async () => { throw new Error("The parent never calls the provider"); } },
  } as unknown as ClipSelectionControlPorts;
  const control = createClipSelectionControl(ports);
  return { log, run: () => control.runParent(parentReference) };
}
const needsEditor = (world: World) => ({ kind: "needs_editor", parent, proof: world.proof });
const created = { kind: "created", dispatchIds: ["editor-driver", "editor-deadline"] };

describe("the parent loop", () => {
  test("the last proposer finishing under a wait leads to the editor window in the same command", async () => {
    const world = await selectionWorld();
    const { log, run } = parentRun({ storage: world.storage, reads: [proposing, needsEditor(world), editing], finals: [advanced, waiting], ensures: [created] });
    expect(await run()).toEqual({ kind: "wait", dueAt: at(60_000) });
    expect(log.finals).toEqual([null, null]);
    // `phase_advanced` carries nothing to deliver.
    expect(log.delivered).toEqual([["editor-driver", "editor-deadline"]]);
    const request = world.request();
    expect(log.ensures).toEqual([{ proof: world.proof, inputHash: world.inputHash, startSec: 0, endSec: 400,
      estimatedTokens: Math.ceil((CLIP_EDITOR_SYSTEM_PROMPT.length + request.userPrompt.length) / 4) + request.maxOutputTokens }]);
  });

  test("two parents that both saw the finished pool make one editor row", async () => {
    const world = await selectionWorld();
    let inserted = 0, reads = 0;
    const results: string[] = [];
    const ports = {
      preparation: {
        prepare: async () => prepared,
        readFinalization: async () => (reads++ < 2 ? needsEditor(world) : editing),
        ensureEditorWindow: async () => { const kind = inserted ? "exists" : "created"; if (!inserted) inserted++; results.push(kind); return { kind, dispatchIds: ["editor-driver"] }; },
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
    const exists = parentRun({ storage: world.storage, reads: [needsEditor(world), editing], ensures: [{ kind: "exists", status: "queued", dispatchIds: ["held"] }], finals: [waiting] });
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
    const editor = { id: "w-1", generation: 1, inputHash: world.inputHash, tokensUsed: 70, providerRequestId: "req-e",
      result: { storageKey: "editor-result", etag: '"w"', sha256: await clipSelectionBytesHash(stored), byteLength: stored.byteLength } };
    return { world, state: { kind: "edited", parent, proof: { ...world.proof, editor } } };
  }
  async function finalizeEdited(world: World, state: unknown) {
    const { log, run } = parentRun({ storage: world.storage, reads: [state], finals: [{ kind: "completed", dispatchIds: [] }] });
    await run();
    return log.finals[0]!.outcome;
  }

  test("the editor's picks become rows in rank order, with the audit's counts", async () => {
    const { world, state } = await editedState(twoPicks);
    const outcome = await finalizeEdited(world, state);
    if (outcome.kind !== "edited") throw new Error(`Expected edited, got ${outcome.kind}`);
    expect(outcome.clips.map(clip => clip.title)).toEqual(["Ranked first", "Ranked second"]);
    for (const clip of outcome.clips) expect(clip).toMatchObject({ llmProvider: "openai", llmModel: "gpt-6.1-terra", llmTokensUsed: 170 });
    expect(outcome.counts).toEqual({ requested: 3, delivered: 2, candidates: 2, rejected: 0, outcome: expect.any(String), editorInputTokens: 50, editorOutputTokens: 20 });
  });

  test("an editor that picked nothing finalizes with no rows", async () => {
    const { world, state } = await editedState(editorAnswer([]));
    expect(await finalizeEdited(world, state)).toMatchObject({ kind: "edited", clips: [], counts: { delivered: 0 } });
  });

  test("an editor result bound to other proposer results fails the run", async () => {
    const { world, state } = await editedState(twoPicks);
    const stored = JSON.parse(new TextDecoder().decode(world.objects.get("editor-result")!));
    const other = await selectionInput.encodeClipSelectionEditorResult({ ...stored, proposerResultHashes: ["f".repeat(64)] });
    world.objects.set("editor-result", other.bytes);
    const editor = (state.proof as unknown as { editor: { result: { sha256: string; byteLength: number } } }).editor;
    Object.assign(editor.result, { sha256: other.sha256, byteLength: other.byteLength });
    expect(await finalizeEdited(world, state)).toEqual({ kind: "failure", code: "selection_result_invalid" });
  });
});

/* ------------------------------- the editor row's creation ------------------------------- */

test("the editor row is created once, with one attempt and its own ten-minute deadline", async () => {
  const world = await selectionWorld();
  const [receipt] = world.proof.windows;
  const proposer = { id: receipt!.id, generation: receipt!.generation, projectId: parent.projectId, workflowRunId: parent.id, workflowGeneration: 1, deploymentEpoch: 1, windowIndex: 0, windowCount: 1,
    status: "completed", selectionHash: world.input.sha256, transcriptId: "t", transcriptGeneration: 1, transcriptAttemptId: null, transcriptContentHash: "c", sourceRevision: 1, sourceAudioId: null,
    sourceAudioBindingHash: null, inputStorageKey: world.input.storageKey, inputEtag: world.input.etag, inputChecksumSha256: world.input.sha256, inputByteLength: BigInt(world.input.byteLength),
    resultStorageKey: receipt!.result.storageKey, resultEtag: receipt!.result.etag, resultHash: receipt!.result.sha256, resultByteLength: BigInt(receipt!.result.byteLength),
    tokensUsed: receipt!.tokensUsed, providerRequestId: receipt!.providerRequestId };
  const rows: Array<Record<string, unknown>> = [proposer];
  const inserts: Array<Record<string, unknown>> = [];
  const tx = { $queryRaw: async () => [], clipSelectionWindow: { findMany: async () => [...rows],
    create: async ({ data }: { data: Record<string, unknown> }) => { inserts.push(data); const row = { id: "w-1", status: "queued", ...data }; rows.push(row); return row; } } };
  restores.push(spyOn(selectionWindow, "lockClipSelectionParent").mockImplementation((async () => ({ run: { id: parent.id, generation: 1, deploymentEpoch: 1, status: "waiting" }, now: T0, transcript: {} })) as never));
  restores.push(spyOn(selectionWindow, "clipSelectionLineageCurrent").mockImplementation((async () => true) as never));
  restores.push(spyOn(selectionWindow, "registerClipSelectionWindow").mockImplementation((async (_tx: unknown, row: { id: string }) => ({ dispatchId: `driver-${row.id}`, subject: { kind: "clip_selection_window", id: row.id } })) as never));
  restores.push(spyOn(executionDispatch, "appendExecutionDispatch").mockImplementation((async (_tx: unknown, input: { subject: { id: string } }) => ({ reference: { dispatchId: `deadline-${input.subject.id}` } })) as never));
  const preparation = createClipSelectionPreparation({ database: { $transaction: async (body: (client: unknown) => Promise<unknown>) => body(tx) } as never, storage: world.storage,
    provider: world.frozen.provider, editorProvider: editorPass.provider });
  const request = { proof: world.proof, inputHash: world.inputHash, estimatedTokens: 1234, startSec: 0, endSec: 400 };

  expect(await preparation.ensureEditorWindow(parentReference, request)).toEqual({ kind: "created", dispatchIds: ["driver-w-1", "deadline-w-1"] });
  expect(await preparation.ensureEditorWindow(parentReference, request)).toEqual({ kind: "exists", status: "queued", dispatchIds: ["driver-w-1", "deadline-w-1"] });
  expect(inserts).toHaveLength(1);
  expect(inserts[0]).toMatchObject({ windowIndex: 1, windowCount: 1, maxAttempts: 1, inputHash: world.inputHash, estimatedTokens: 1234, startSec: 0, endSec: 400,
    selectionHash: world.input.sha256, inputStorageKey: "input", operationDeadlineAt: at(600_000), createdAt: T0, providerQueuedAt: T0 });
});
