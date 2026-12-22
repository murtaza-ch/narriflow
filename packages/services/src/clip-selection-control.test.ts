import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { DEFAULT_CAPTION_PRESET, contentPackSchema, studioEditsSchema, type ClipSelectionInput, type ContentPack, type TranscriptUtterance } from "@narriflow/validators";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { buildClipEditorRequest, CLIP_EDITOR_REQUEST_VERSION } from "./clip-editor-pass";
import { CLIP_EDITOR_JSON_SCHEMA, CLIP_EDITOR_SYSTEM_PROMPT } from "./clip-editor-prompt";
import { createClipSelectionControl, type ClipSelectionControlPorts } from "./clip-selection-control";
import type { PreparedClipSelectionFinalization } from "./clip-selection-finalization";
import { IsolateSlots } from "@narriflow/db/client";
import * as clipDetectionPersistence from "./clip-detection-persistence";
import * as selectionInput from "./clip-selection-input";
import { buildClipSelectionPlan, clipSelectionSlots } from "./clip-selection-plan";
import { createClipSelectionPreparation, plannedProposerRows } from "./clip-selection-preparation";
import { createClipSelectionProvider, PROVIDER_RESPONSE_MAX_BYTES } from "./clip-selection-provider";
import { CLIP_DETECTION_JSON_SCHEMA, normalizeLlmClip } from "./clip-selection-policy";
import * as selectionWindow from "./clip-selection-window";
import * as executionDispatch from "./execution-dispatch";
import * as executionObjectCleanup from "./execution-object-cleanup";
import * as mediaCleanup from "./media-cleanup";
import { WorkflowFailure } from "./workflow-attempt-contract";

const { clipSelectionBytesHash, clipSelectionWindowInputHash, encodeClipSelectionInput } = selectionInput;
const parent = { id: "00000000-0000-4000-8000-000000000001", projectId: "00000000-0000-4000-8000-000000000002", generation: 1, deploymentEpoch: 1, inputHash: "a".repeat(64) };
const schemaHash = (schema: unknown) => clipSelectionBytesHash(new TextEncoder().encode(JSON.stringify(schema)));
const autoContract = await selectionInput.clipSelectionContract(["auto"]);
const editorPass: ClipSelectionInput["editorPass"] = { provider: { model: "gpt-6.1-terra", reasoningEffort: "low" }, ...autoContract.editorPass };
/** The passes of an Auto run over more than ten minutes, as every fixture below is unless it says otherwise. */
const PASSES = 5;
const AI_FILLERS: ContentPack["speechCleanup"] = { mode: "ai", pauses: "off", fillers: "balanced", badTakes: false };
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
  return { version: 8, parent, transcript: { id: "00000000-0000-4000-8000-000000000003", generation: 1, attemptId: null, contentHash: "b".repeat(64), sourceRevision: 1, sourceAudioId: null, sourceAudioBindingHash: null },
    planning: { projectTitle: "Title", contentPack: contentPackSchema.parse({ outputTypes: ["short_clip"], platformPlaybookVersion: "platform-playbook-v1" }),
      sourceDurationSec: 700, sourceProbeDurationSec: 700, fullText: "We grew fast.", speakerCount: 1, sourceLanguageCode: "en", audienceDataLine: null,
      utterances: [{ index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: 1, endSec: 4, text: "We grew fast.", confidence: null, words: [] }] },
    editor: { captionPreset: DEFAULT_CAPTION_PRESET, studioEdits: studioEditsSchema.parse({}), sourceDurationSec: 700, wholeSource: false,
      cleanup: { settings: { mode: "off" }, pauseRanges: null, audioEvents: null, languageCode: "en" }, emojiPicks: null, defaultScenes: { intro: null, outro: null } },
    provider: { model: "gpt-6-luna", reasoningEffort: "medium", maxOutputTokens: 32000 }, systemPrompts: autoContract.systemPrompts, responseSchemaHash, editorPass };
}

async function proposerFixture(responseSchemaHash?: string, utterances?: ClipSelectionInput["planning"]["utterances"]) {
  const frozen = capsule(responseSchemaHash ?? await schemaHash(CLIP_DETECTION_JSON_SCHEMA));
  const encoded = await encodeClipSelectionInput(utterances ? { ...frozen, planning: { ...frozen.planning, utterances } } : frozen);
  const input = { storageKey: "input", etag: '"e"', sha256: encoded.sha256, byteLength: encoded.byteLength };
  const window = { selectionHash: encoded.sha256, windowIndex: 0, startSec: 0, endSec: 700 };
  const reference = { subject: { id: "00000000-0000-4000-8000-000000000004" }, inputHash: await clipSelectionWindowInputHash(window) } as unknown as ExecutionDispatchReference;
  // A 700 s source is one plan window, so the run holds one proposer row per pass.
  return { encoded, input, reference, metadata: { parent, status: "queued", role: "proposer", windowCount: PASSES, ...window, input, proposer: null } };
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
  await createClipSelectionControl(ports).runWindow(reference, { owner: crypto.randomUUID() });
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
  // A single-pass row, a three-pass row, and a row that claims a sixth pass, over the same one-window plan.
  for (const windowCount of [1, 3, PASSES + 1]) expect(await runWindow(hash, { windowCount })).toEqual(["retry:selection_input_invalid"]);
  expect(await runWindow(hash, { windowCount: PASSES })).toEqual(["start"]);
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
      start: async (_attempt: unknown, options: unknown) => { startOptions = options; return { kind: "started", attempt: 1, now: T0, leaseExpiresAt: at(100_000), operationDeadlineAt: at(300_000) }; },
      retry: async (_attempt: unknown, value: unknown) => { failure = value; return { kind: "retried", dispatchIds: [] }; },
    },
    storage: { read: async () => encoded.bytes },
    deliver: async () => {},
    releaseDatabase: async () => {},
    provider,
  } as unknown as ClipSelectionControlPorts;
  await createClipSelectionControl(ports).runWindow(reference, { owner: crypto.randomUUID() });
  expect(body).toMatchObject({ model: "gpt-6-luna", text: { format: { name: "clip_detection" } }, max_output_tokens: 32_000 });
  expect(failure).toEqual({ code: "openai_request_failed", dueAt: at(60_000) });
  expect(startOptions).toEqual({ minRemainingMs: 60_001 });
});

test("a proposer's call ends 150 s after it starts, or 50 s before its lease when the start reply is slow", async () => {
  const { encoded, input, reference, metadata } = await proposerFixture();
  for (const [leaseMs, delayMs, abortMs] of [[220_000, 0, 150_000], [100_000, 20_000, 30_000]] as const) {
    let clock = T0.getTime();
    const timeouts = spyOn(AbortSignal, "timeout");
    restores.push(timeouts);
    const ports = {
      preparation: { readWindow: async () => metadata },
      lifecycle: {
        admit: async () => ({ kind: "acquired", attempt: {}, input, dispatchIds: [] }),
        start: async () => { clock += delayMs; return { kind: "started", attempt: 1, now: T0, leaseExpiresAt: at(leaseMs), operationDeadlineAt: at(600_000) }; },
        retry: async () => ({ kind: "retried", dispatchIds: [] }),
      },
      storage: { read: async () => encoded.bytes },
      deliver: async () => {},
      releaseDatabase: async () => {},
      provider: { generate: async () => ({ kind: "retry", code: "openai_request_failed", dueAt: at(1), providerRequestId: null, rateLimitHeaders: {} }) },
      now: () => new Date(clock),
    } as unknown as ClipSelectionControlPorts;
    await createClipSelectionControl(ports).runWindow(reference, { owner: crypto.randomUUID() });
    expect(timeouts.mock.calls).toEqual([[abortMs]]);
    timeouts.mockRestore();
  }
});

test("a proposer releases its database client before it reads its capsule and again before the call, and settles on a fresh one", async () => {
  const { encoded, input, reference, metadata } = await proposerFixture();
  const events: string[] = [];
  const ports = {
    preparation: { readWindow: async () => { events.push("read"); return metadata; } },
    lifecycle: {
      admit: async () => { events.push("admit"); return { kind: "acquired", attempt: {}, input, dispatchIds: [] }; },
      start: async () => { events.push("start"); return { kind: "started", attempt: 1, now: T0, leaseExpiresAt: at(180_000), operationDeadlineAt: at(600_000) }; },
      retry: async () => { events.push("retry"); return { kind: "retried", dispatchIds: [] }; },
    },
    storage: { read: async () => { events.push("storage read"); return encoded.bytes; } },
    deliver: async () => {},
    releaseDatabase: async () => { events.push("release"); },
    provider: { generate: async () => { events.push("generate"); return { kind: "retry", code: "openai_request_failed", dueAt: at(1), providerRequestId: null, rateLimitHeaders: {} }; } },
  } as unknown as ClipSelectionControlPorts;
  await createClipSelectionControl(ports).runWindow(reference, { owner: crypto.randomUUID() });
  expect(events).toEqual(["read", "admit", "release", "storage read", "start", "release", "generate", "retry"]);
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
        start: async () => { clock += 25_000; return { kind: "started", attempt: 1, now: T0, leaseExpiresAt: at(leaseMs), operationDeadlineAt: at(deadlineMs) }; },
        retry: async (_attempt: unknown, value: unknown) => { failure = value; return { kind: "retried", dispatchIds: [] }; },
      },
      storage: { read: async () => encoded.bytes },
      deliver: async () => {},
      releaseDatabase: async () => {},
      provider: { generate: async () => { requests++; throw new Error("unused"); } },
      now: () => new Date(clock),
    } as unknown as ClipSelectionControlPorts;
    expect(await createClipSelectionControl(ports).runWindow(reference, { owner: crypto.randomUUID() })).toEqual({ kind: "complete", outcome: "retried" });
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
 * slot; the default is one 700 s window with two candidates. A slot in `failedSlots` is a proposer that failed. */
async function selectionWorld(options: { clips?: unknown[]; windows?: unknown[][]; slotPools?: Record<number, unknown[]>; failedSlots?: number[]; durationSec?: number;
  contentPack?: Partial<ContentPack>; editorPass?: Partial<ClipSelectionInput["editorPass"]> } = {}) {
  const base = capsule(await schemaHash(CLIP_DETECTION_JSON_SCHEMA));
  // A Captioned Video is the whole source and at most three minutes long.
  const captioned = options.contentPack?.mode === "caption_only", durationSec = options.durationSec ?? (captioned ? 150 : 700), contentPack = { ...base.planning.contentPack, ...options.contentPack };
  const contract = await selectionInput.clipSelectionContract(contentPack.clipLengthRanges);
  const frozen: ClipSelectionInput = { ...base, ...contract, editorPass: { ...editorPass, ...contract.editorPass, ...options.editorPass },
    planning: { ...base.planning, sourceDurationSec: durationSec, sourceProbeDurationSec: durationSec, utterances: sentences.slice(0, durationSec / 10), fullText: "transcript",
      contentPack },
    editor: { ...base.editor, sourceDurationSec: durationSec, wholeSource: captioned, cleanup: { ...base.editor.cleanup, settings: contentPack.speechCleanup } } };
  const encoded = await encodeClipSelectionInput(frozen);
  const input = { storageKey: "input", etag: '"e"', sha256: encoded.sha256, byteLength: encoded.byteLength };
  const planWindows = options.windows ?? [options.clips ?? [raw(0, 49), raw(120, 169)]];
  const planned = buildClipSelectionPlan(frozen.planning);
  const windowCount = planned.kind === "selection" ? planned.passes * planWindows.length : 1;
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
    if (planned.kind !== "selection") throw new Error("Expected a selection plan");
    return planned;
  };
  const receiptOf = (slot: number) => windows.find(receipt => receipt.windowIndex === slot)!;
  /** The editor row over proposer slot `slot`: its slot, input hash and request. */
  const editorOf = async (slot: number) => {
    const windowIndex = windowCount + slot, { window } = clipSelectionSlots(plan())[slot]!;
    return { windowIndex, startSec: window.startSec, endSec: window.endSec, proposer: receiptOf(slot),
      inputHash: await selectionInput.clipSelectionEditorInputHash({ selectionHash: input.sha256, windowIndex, proposerResultHash: receiptOf(slot).result.sha256, requestVersion: CLIP_EDITOR_REQUEST_VERSION }) };
  };
  /** The editor request over proposer slot `slot`; its candidates carry the plan window. */
  const request = (slot = 0) => buildClipEditorRequest({ plan: plan(), search: clipSelectionSlots(plan())[slot]!.search, rawClips: pool(slot).map(clip => ({ windowIndex: slot % planWindows.length, clip: normalizeLlmClip(clip as never)! })),
    projectTitle: "Title", sourceLanguageCode: "en" });
  // A Captioned Video has no editor row; the default editor reads the first completed proposer.
  const inputHash = captioned || !windows.length ? "" : (await editorOf(windows[0]!.windowIndex)).inputHash;
  return { frozen, input, objects, storage, proof, windowCount, slots, failed, editorOf, inputHash, request,
    reference: { subject: { id: `w-${windowCount}` }, inputHash } as unknown as ExecutionDispatchReference };
}
type World = Awaited<ReturnType<typeof selectionWorld>>;

interface EditorScript {
  admit?: unknown;
  start?: { kind: string; attempt?: number; now?: Date; leaseExpiresAt?: Date; operationDeadlineAt?: Date };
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
      windowIndex: world.windowCount, startSec: 0, endSec: world.frozen.planning.sourceDurationSec, input: world.input, proposer: world.proof.windows[0] }) },
    lifecycle: {
      admit: async () => script.admit ?? { kind: "acquired", attempt: {}, dispatchIds: [] },
      expire: async () => ({ kind: "superseded", dispatchIds: [] }),
      start: async (_attempt: unknown, options: unknown) => { log.events.push("start"); log.starts.push(options); clock += script.delayMs ?? 0;
        return script.start ?? { kind: "started", attempt: 1, now: T0, leaseExpiresAt: at(240_000), operationDeadlineAt: at(960_000) }; },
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
  return { log, ports, run: () => createClipSelectionControl(ports).runWindow(world.reference, { owner: crypto.randomUUID() }) };
}

describe("the editor window", () => {
  test("the first call keeps the default tier, and every retry asks for priority", async () => {
    const world = await selectionWorld();
    for (const [attempt, tier] of [[1, undefined], [2, "priority"], [3, "priority"]] as const) {
      const { log, run } = editorWindow(world, { start: { kind: "started", attempt, now: T0, leaseExpiresAt: at(240_000), operationDeadlineAt: at(960_000) } });
      await run();
      expect(log.requests.map(request => request.serviceTier)).toEqual([tier]);
    }
  });

  test("sends the frozen prompt, model, effort and schema once, and stores the audit under the whole binding", async () => {
    const world = await selectionWorld();
    const { log, run } = editorWindow(world);
    expect(await run()).toEqual({ kind: "complete", outcome: "completed" });
    expect(log.starts).toEqual([{ minRemainingMs: 140_000 }]);
    expect(log.requests).toHaveLength(1);
    expect(log.requests[0]).toMatchObject({ configuration: { model: "gpt-6.1-terra", reasoningEffort: "low" }, systemPrompt: CLIP_EDITOR_SYSTEM_PROMPT, userPrompt: world.request().userPrompt,
      schemaName: "clip_editor", schema: CLIP_EDITOR_JSON_SCHEMA, maxOutputTokens: world.request().maxOutputTokens, operationDeadlineAt: at(960_000) });
    expect(log.roles).toEqual(["editor"]);
    expect(log.completes[0]).toMatchObject({ storageKey: "editor-result", tokensUsed: 70, providerRequestId: "req-e" });
    const stored = world.objects.get("editor-result")!;
    const result = await selectionInput.decodeClipSelectionEditorResult(stored, { sha256: await clipSelectionBytesHash(stored), byteLength: stored.byteLength },
      { parentId: parent.id, parentGeneration: 1, selectionHash: world.input.sha256, windowIndex: world.windowCount, proposerResultHash: world.proof.windows[0]!.result.sha256, requestVersion: CLIP_EDITOR_REQUEST_VERSION });
    expect(result).toMatchObject({ inputTokens: 50, outputTokens: 20, tokensUsed: 70 });
    expect(result.audit.proposer).toEqual({ model: "gpt-6-luna", tokensUsed: 100 });
  });

  test("holds nothing but its request during the call: the database is released first, and the capsule and proposer result are read again for the answer", async () => {
    const world = await selectionWorld();
    const { log, run } = editorWindow(world);
    expect(await run()).toEqual({ kind: "complete", outcome: "completed" });
    expect(log.events).toEqual(["release", "read input", "read result-0", "start", "release", "generate", "release", "read input", "read result-0", "plan write", "complete"]);
  });

  test("ends the call 150 s after the start, or 70 s before a nearer lease or deadline, less a slow start reply", async () => {
    const world = await selectionWorld();
    for (const [leaseMs, deadlineMs, delayMs, abortMs] of [[240_000, 960_000, 0, 150_000], [220_000, 960_000, 0, 150_000], [180_000, 960_000, 0, 110_000],
      [240_000, 190_000, 0, 120_000], [240_000, 960_000, 40_000, 130_000]] as const) {
      const timeouts = spyOn(AbortSignal, "timeout");
      restores.push(timeouts);
      await editorWindow(world, { delayMs, start: { kind: "started", attempt: 1, now: T0, leaseExpiresAt: at(leaseMs), operationDeadlineAt: at(deadlineMs) } }).run();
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
      const { log, run } = editorWindow(world, { delayMs: 121_000, start: { kind: "started", attempt: 1, now: T0, leaseExpiresAt: at(leaseMs), operationDeadlineAt: at(deadlineMs) } });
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

  test("an unusable answer asks for the next attempt in 30 s, and an oversize body settles with the provider's code", async () => {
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

  describe("an empty answer of a search over three minutes", () => {
    const long = () => selectionWorld({ contentPack: { clipLengthRanges: ["3_to_5m"] }, durationSec: 1300, clips: [raw(120, 419)] });
    const weak = editorAnswer([{ ...pick(1, 1, 12, 41, "Closest run"), overall_score: 45 }], 1), nothing = editorAnswer([], 1);
    /** The calls answer in turn; the first one takes `firstMs`. */
    const asked = async (second: () => Promise<ReturnType<typeof completed>>, firstMs = 30_000) => {
      const world = await long();
      let calls = 0, clock = T0.getTime();
      const { log, ports } = editorWindow(world, { generate: async () => { if (calls++) return { ...await second(), tokensUsed: 80, providerRequestId: "req-2" }; clock += firstMs; return completed(nothing); } });
      const timeouts = spyOn(AbortSignal, "timeout");
      restores.push(timeouts);
      const result = await createClipSelectionControl({ ...ports, now: () => new Date(clock) }).runWindow(world.reference, { owner: crypto.randomUUID() });
      const aborts = timeouts.mock.calls.map(([ms]) => ms), bytes = world.objects.get("editor-result");
      timeouts.mockRestore();
      return { log, result, aborts, stored: bytes && JSON.parse(new TextDecoder().decode(bytes)) };
    };

    test("is asked once more in the same attempt, and the row keeps that clip and both calls' tokens", async () => {
      const { log, result, aborts, stored } = await asked(async () => completed(weak));
      expect(result).toEqual({ kind: "complete", outcome: "completed" });
      expect(log.starts).toHaveLength(1);
      expect(log.requests).toHaveLength(2);
      expect(log.requests[1]!.userPrompt).toStartWith(`${log.requests[0]!.userPrompt}\n\nLast resort: `);
      expect({ ...log.requests[1]!, userPrompt: "", signal: null }).toEqual({ ...log.requests[0]!, userPrompt: "", signal: null });
      // 30 s are gone, so the lease leaves the second call 140 s.
      expect(aborts).toEqual([150_000, 140_000]);
      expect(stored).toMatchObject({ inputTokens: 100, outputTokens: 40, tokensUsed: 150, providerRequestId: "req-2", audit: { clips: [{ title: "Closest run", overallScore: 45 }] } });
      expect(log.completes).toMatchObject([{ tokensUsed: 150, providerRequestId: "req-2" }]);
    });

    test("stays as it is when the second call fails, and when its answer cannot be used", async () => {
      const failed = await asked(async () => { throw new Error("socket closed"); });
      expect(failed.result).toEqual({ kind: "complete", outcome: "completed" });
      expect(failed.stored).toMatchObject({ tokensUsed: 70, providerRequestId: "req-e", audit: { clips: [] } });
      // Lines 12-14 are 29 s, outside the length.
      const emptyAgain = JSON.stringify({ candidates: [{ candidate_id: 1, point: "Another point", flaw: "none", duplicate_of: 0, score: 5 }], clips: [] });
      for (const answer of ["{}", editorAnswer([pick(1, 1, 12, 14, "Too short")], 1), emptyAgain]) {
        const unusable = await asked(async () => completed(answer));
        expect(unusable.result).toEqual({ kind: "complete", outcome: "completed" });
        expect(unusable.stored).toMatchObject({ tokensUsed: 150, audit: { clips: [], verdicts: [{ point: "A point", score: 70 }] } });
        expect(unusable.log.completes).toMatchObject([{ tokensUsed: 150, providerRequestId: "req-2" }]);
        expect(unusable.log.retries).toHaveLength(0);
      }
    });

    test("is not asked again when under 60 s is left", async () => {
      const { log, stored } = await asked(async () => completed(weak), 110_001);
      expect(log.requests).toHaveLength(1);
      expect(stored).toMatchObject({ tokensUsed: 70, audit: { clips: [] } });
    });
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

function parentRun(script: { storage?: ClipSelectionControlPorts["storage"]; prepare?: unknown[]; refusals?: unknown[]; reads?: unknown[]; ensures?: unknown[]; finals?: unknown[]; deliver?: (ids: readonly string[]) => Promise<void>;
  speechCleanup?: ClipSelectionControlPorts["speechCleanup"]; decodes?: IsolateSlots }) {
  const log = { delivered: [] as string[][], refused: [] as string[], finals: [] as Array<PreparedClipSelectionFinalization | null>, ensures: [] as Array<Record<string, unknown>> };
  const prepare = [...script.prepare ?? []], reads = [...script.reads ?? []], ensures = [...script.ensures ?? []], finals = [...script.finals ?? []], refusals = [...script.refusals ?? []];
  const next = (queue: unknown[], name: string) => { if (!queue.length) throw new Error(`Unexpected ${name}`); return queue.shift(); };
  const ports = {
    preparation: {
      prepare: async () => { const step = prepare.shift() ?? prepared; if (step instanceof Error) throw step; return step; },
      readFinalization: async () => next(reads, "readFinalization"),
      ensureEditorWindows: async (_reference: unknown, request: Record<string, unknown>) => { log.ensures.push(request); return next(ensures, "ensureEditorWindows"); },
    },
    lifecycle: { expire: async () => ({ kind: "superseded", dispatchIds: [] }) },
    finalization: { finalizeClipSelection: async (_reference: unknown, evidence: PreparedClipSelectionFinalization | null) => { log.finals.push(evidence); return next(finals, "finalizeClipSelection"); },
      refuseClipSelection: async (_reference: unknown, code: string) => { log.refused.push(code); return next(refusals, "refuseClipSelection"); } },
    storage: script.storage,
    deliver: script.deliver ?? (async (ids: readonly string[]) => { log.delivered.push([...ids]); }),
    releaseDatabase: async () => {},
    provider: { generate: async () => { throw new Error("The parent never calls the provider"); } },
    speechCleanup: script.speechCleanup, decodes: script.decodes,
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

describe("the decode gate", () => {
  const gate = (waitMs: number) => new IsolateSlots({ label: "selection_decode", capacity: 2, reclaimMs: 30_000, waitMs: { request: waitMs, background: waitMs } });
  const settled = async (done: () => boolean) => { for (let turn = 0; turn < 2_000 && !done(); turn++) await Bun.sleep(1); expect(done()).toBe(true); };

  /** Five editor windows of one isolate. Reads of the capsule and calls of the provider each stop until they are let go. */
  async function rows(decodes: IsolateSlots) {
    const world = await selectionWorld(), state = { reading: 0, mostReading: 0, calling: 0, released: 0, releasedBeforeRead: true };
    let openReads!: () => void, openCalls!: () => void;
    const reads = new Promise<void>(resolve => { openReads = resolve; }), calls = new Promise<void>(resolve => { openCalls = resolve; });
    const run = () => {
      let released = false;
      const { ports } = editorWindow(world, { generate: async () => { state.calling++; await calls; return completed(twoPicks); } });
      return createClipSelectionControl({ ...ports, decodes, releaseDatabase: async () => { released = true; },
        storage: { ...world.storage, read: async reference => {
          if (reference.storageKey !== "input") return world.storage.read(reference);
          state.releasedBeforeRead &&= released;
          state.mostReading = Math.max(state.mostReading, ++state.reading);
          await reads;
          state.reading--;
          return world.storage.read(reference);
        } } }).runWindow(world.reference, { owner: crypto.randomUUID() });
    };
    return { state, openReads, openCalls, results: Array.from({ length: 5 }, run) };
  }

  test("two windows decode at once, with no database client held, and none holds the gate during its call", async () => {
    const decodes = gate(10_000), { state, openReads, openCalls, results } = await rows(decodes);
    await settled(() => state.reading === 2);
    await Bun.sleep(60);
    expect(state).toMatchObject({ reading: 2, mostReading: 2, calling: 0, releasedBeforeRead: true });
    openReads();
    // All five are at the provider together, so the gate is free while they wait.
    await settled(() => state.calling === 5);
    expect(decodes.live).toBe(0);
    openCalls();
    expect(await Promise.all(results)).toEqual(Array(5).fill({ kind: "complete", outcome: "completed" }));
    expect(state.mostReading).toBeLessThanOrEqual(2);
    expect(decodes.live).toBe(0);
  });

  test("a window that waited the longest goes ahead over the cap and says so", async () => {
    const lines: Array<Record<string, unknown>> = [], warn = spyOn(console, "warn").mockImplementation(line => { lines.push(JSON.parse(String(line))); });
    restores.push(warn);
    const { state, openReads, openCalls, results } = await rows(gate(30));
    await settled(() => state.reading === 5);
    openReads(); openCalls();
    expect(await Promise.all(results)).toEqual(Array(5).fill({ kind: "complete", outcome: "completed" }));
    const over = lines.filter(line => line.message === "selection_decode_overdraft");
    expect(over.length).toBeGreaterThanOrEqual(3);
    expect(over[0]).toMatchObject({ level: "warn", live: 3 });
    expect(Number(over[0]!.waitedMs)).toBeGreaterThanOrEqual(30);
    expect(lines.filter(line => line.message === "selection_decode_close")).toHaveLength(10);
  });

  test("a decode that fails gives its place back", async () => {
    const world = await selectionWorld(), decodes = gate(10_000);
    world.objects.set("input", new TextEncoder().encode("{}"));
    const { ports, log } = editorWindow(world);
    await createClipSelectionControl({ ...ports, decodes }).runWindow(world.reference, { owner: crypto.randomUUID() });
    expect(log.retries).toEqual([{ code: "selection_input_invalid" }]);
    expect(decodes.live).toBe(0);
  });
});

test("a delivery that fails after the admission leaves the step, and the same owner's next try settles at once", async () => {
  const world = await selectionWorld(), owner = crypto.randomUUID(), owners: string[] = [], delivered: string[][] = [];
  const pending = new executionDispatch.ExecutionDispatchPendingError(at(30_000));
  const { ports, log } = editorWindow(world);
  const admissions = [{ kind: "acquired", attempt: {}, dispatchIds: ["lease"] }, { kind: "superseded", dispatchIds: ["requeued"] }];
  const control = createClipSelectionControl({ ...ports,
    lifecycle: { ...ports.lifecycle, admit: (async (_reference: unknown, invocation: { owner: string }) => { owners.push(invocation.owner); return admissions.shift()!; }) as never },
    deliver: async ids => { if (ids[0] === "lease") throw pending; delivered.push([...ids]); } });
  await expect(control.runWindow(world.reference, { owner })).rejects.toBe(pending);
  expect(await control.runWindow(world.reference, { owner })).toEqual({ kind: "complete", outcome: "superseded" });
  expect(owners).toEqual([owner, owner]);
  expect(delivered).toEqual([["requeued"]]);
  expect(log.requests).toHaveLength(0);
});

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
      releaseDatabase: async () => {},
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

  test("a source or setting that can never be searched ends the run with its reason", async () => {
    for (const code of ["clip_length_exceeds_source", "source_has_no_speech"]) {
      const { log, run } = parentRun({ prepare: [{ kind: "refused", errorCode: code, dispatchIds: [] }], refusals: [{ kind: "failed", dispatchIds: [] }] });
      expect(await run()).toEqual({ kind: "complete", outcome: "failed" });
      expect(log).toEqual({ delivered: [], refused: [code], finals: [], ensures: [] });
    }
  });

  test("a refusal that finds rows takes another pass, and a thrown failure is left to the step retry", async () => {
    const raced = parentRun({ prepare: [{ kind: "refused", errorCode: "source_has_no_speech", dispatchIds: [] }], refusals: [advanced], reads: [proposing], finals: [waiting] });
    expect(await raced.run()).toEqual({ kind: "wait", dueAt: at(60_000) });
    expect(raced.log.finals).toEqual([null]);
    // A new object that failed its check is stored again under a fresh key, even though that one object is lost for good.
    for (const error of [new WorkflowFailure("selection_input_changed", "retryable", "again"), new WorkflowFailure("selection_storage_changed", "permanent", "gone"), new Error("connection reset")]) {
      const { log, run } = parentRun({ prepare: [error] });
      await expect(run()).rejects.toBe(error);
      expect(log.refused).toEqual([]);
    }
  });

  test("a run that waits for its video sleeps, and reads nothing else", async () => {
    const { log, run } = parentRun({ prepare: [{ kind: "wait", dueAt: at(15_000), dispatchIds: [] }] });
    expect(await run()).toEqual({ kind: "wait", dueAt: at(15_000) });
    expect(log).toEqual({ delivered: [], refused: [], finals: [], ensures: [] });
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
    const proof = { ...world.proof, windowCount: PASSES };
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
  async function editedState(answer: string, options: Parameters<typeof selectionWorld>[0] = {}) {
    const world = await selectionWorld(options);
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

  /** AI speech cleanup ports that record what they are asked; every subject reserves a hold (or meets `busy`, another owner's
   * live hold) and the model finds nothing unless `removals` says what it removes from the transcript it is shown. */
  function cleanupPorts(decodes?: IsolateSlots, options: { busy?: Date; removals?: (user: string) => unknown[] } = {}) {
    const calls = { reserved: [] as Array<{ startSec: number; endSec: number }>, asked: 0, liveDecodes: [] as number[], released: [] as string[] };
    const ports: NonNullable<ClipSelectionControlPorts["speechCleanup"]> = {
      reserve: async ({ windows }) => windows.map((window, index) => {
        calls.reserved.push(window);
        return { subject: { subjectHash: `s${index}`, startMs: 0, endMs: 0, windowMs: 0, debitSeconds: 60 },
          admission: options.busy ? { kind: "in_progress", analysisId: `a${index}`, expiresAt: options.busy }
            : { kind: "reserved", hold: { analysisId: `a${index}`, attemptToken: `t${index}`, expiresAt: at(300_000), debitSeconds: 60, periodStart: T0 } } };
      }),
      requestModel: async ({ user }) => { calls.asked++; calls.liveDecodes.push(decodes?.live ?? -1); return { kind: "ok", report: { removals: options.removals?.(user) ?? [] }, tokens: 1 }; },
      release: async (holds, reason) => { calls.released.push(...holds.map(hold => `${hold.analysisId}:${reason}`)); return holds.length; },
      modelVersion: "gpt-6.1-terra:low",
      now: () => T0.getTime(),
      log: () => {},
    };
    return { calls, ports };
  }

  test("AI cleanup runs for the delivered clips only, after the decode permit is released, and settles with them", async () => {
    // Two picks and a Clip Limit of one: one delivered clip and one spare.
    const { world, state } = await editedState(twoPicks, { contentPack: { speechCleanup: AI_FILLERS, maxClips: 1 } });
    const decodes = new IsolateSlots({ label: "selection_decode", capacity: 2, reclaimMs: 30_000, waitMs: { request: 1_000, background: 1_000 } });
    const cleanup = cleanupPorts(decodes);
    const { log, run } = parentRun({ storage: world.storage, reads: [state], finals: [{ kind: "completed", dispatchIds: [] }], speechCleanup: cleanup.ports, decodes });
    await run();
    const outcome = log.finals[0]!.outcome;
    if (outcome.kind !== "edited") throw new Error(`Expected edited, got ${outcome.kind}`);
    expect(outcome.clips).toHaveLength(1);
    expect(outcome.spares).toHaveLength(1);
    // Only the delivered clip's window is reserved and asked, with no capsule decode held.
    expect(cleanup.calls.reserved).toEqual([{ startSec: outcome.clips[0]!.startSec, endSec: outcome.clips[0]!.endSec }]);
    expect(cleanup.calls.asked).toBe(1);
    expect(cleanup.calls.liveDecodes).toEqual([0]);
    expect(outcome.speechCleanup).toHaveLength(1);
    expect(outcome.speechCleanup![0]).toMatchObject({ clipIndex: 0, hold: { analysisId: "a0", attemptToken: "t0" }, result: { status: "nothing", items: [] },
      modelVersion: "gpt-6.1-terra:low", ruleClip: { index: 0 } });
    // The command's end releases what it staged; the ledger leaves a settled row alone.
    expect(cleanup.calls.released).toEqual(["a0:command_ended"]);
  });

  test("a clip that gets its AI row settles its result whatever the run's settings cut", async () => {
    // The model calls the clip's first word a hesitation; Fillers off with Bad takes on applies no hesitation, and the
    // result still settles with the clip: every analysis a clip gets its AI row from is charged.
    const firstWord = (user: string) => { const text = /Line\d+/.exec(user)![0]; return [{ kind: "hesitation", from: 0, to: 0, text }]; };
    const cases = [AI_FILLERS, { mode: "ai", pauses: "off", fillers: "off", badTakes: true }] as const;
    for (const speechCleanup of cases) {
      const { world, state } = await editedState(twoPicks, { contentPack: { speechCleanup, maxClips: 1 } });
      const cleanup = cleanupPorts(undefined, { removals: firstWord });
      const { log, run } = parentRun({ storage: world.storage, reads: [state], finals: [{ kind: "completed", dispatchIds: [] }], speechCleanup: cleanup.ports });
      await run();
      const outcome = log.finals[0]!.outcome;
      if (outcome.kind !== "edited") throw new Error(`Expected edited, got ${outcome.kind}`);
      expect(outcome.speechCleanup).toHaveLength(1);
      expect(outcome.speechCleanup![0]).toMatchObject({ result: { status: "ok", items: [{ kind: "hesitation" }] } });
      expect(outcome.speechCleanup![0]).not.toHaveProperty("chargeable");
    }
  });

  test("a clip whose AI cuts pass the limit keeps its Rule-based row, and its hold goes back unpaid at once", async () => {
    const { world, state } = await editedState(twoPicks, { contentPack: { speechCleanup: AI_FILLERS, maxClips: 1 } });
    const rule = await finalizeEdited(world, state);
    restores.push(spyOn(clipDetectionPersistence, "clipAiCleanup").mockImplementation(() => ({ cuts: [], overLimit: true })));
    const cleanup = cleanupPorts(undefined, { removals: (user) => [{ kind: "hesitation", from: 0, to: 0, text: /Line\d+/.exec(user)![0] }] });
    const { log, run } = parentRun({ storage: world.storage, reads: [state], finals: [{ kind: "completed", dispatchIds: [] }], speechCleanup: cleanup.ports });
    await run();
    const outcome = log.finals[0]!.outcome;
    if (outcome.kind !== "edited" || rule.kind !== "edited") throw new Error("Expected edited");
    expect(outcome.speechCleanup).toBeUndefined();
    expect(outcome.clips).toEqual(rule.clips);
    expect(cleanup.calls.released).toEqual(["a0:over_limit", "a0:command_ended"]);
  });

  test("another owner's live hold on a delivered clip defers the command: nothing is asked or finalized", async () => {
    const { world, state } = await editedState(twoPicks, { contentPack: { speechCleanup: AI_FILLERS, maxClips: 1 } });
    const cleanup = cleanupPorts(undefined, { busy: at(45_000) });
    const { log, run } = parentRun({ storage: world.storage, reads: [state], speechCleanup: cleanup.ports });
    expect(await run()).toEqual({ kind: "wait", dueAt: at(45_000) });
    expect(log.finals).toEqual([]);
    expect([cleanup.calls.asked, cleanup.calls.released]).toEqual([0, []]);
  });

  test("a pack without AI cleanup, or without the port, never reserves or asks", async () => {
    const { world, state } = await editedState(twoPicks, { contentPack: { speechCleanup: { mode: "rule", pauses: "balanced", fillers: [] } } });
    const cleanup = cleanupPorts();
    const { log, run } = parentRun({ storage: world.storage, reads: [state], finals: [{ kind: "completed", dispatchIds: [] }], speechCleanup: cleanup.ports });
    await run();
    expect(log.finals[0]!.outcome).toMatchObject({ kind: "edited" });
    expect((log.finals[0]!.outcome as { speechCleanup?: unknown }).speechCleanup).toBeUndefined();
    expect(cleanup.calls).toEqual({ reserved: [], asked: 0, liveDecodes: [], released: [] });
  });

  test("a caption-only whole source gets Rule-based cleanup and never reaches the model", async () => {
    const world = await selectionWorld({ clips: [], contentPack: { mode: "caption_only", speechCleanup: AI_FILLERS } });
    const cleanup = cleanupPorts();
    const { log, run } = parentRun({ storage: world.storage, reads: [needsEditor(world)], finals: [{ kind: "completed", dispatchIds: [] }], speechCleanup: cleanup.ports });
    await run();
    expect(log.finals[0]!.outcome).toMatchObject({ kind: "caption_only" });
    expect(cleanup.calls).toEqual({ reserved: [], asked: 0, liveDecodes: [], released: [] });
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
    const receipt = world.proof.windows.find(item => item.windowIndex === slot), { window } = clipSelectionSlots(plan)[slot]!;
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

test("the editor row is created once, with three attempts and its own 30-minute deadline", async () => {
  const world = await selectionWorld();
  const { preparation, inserts } = editorCreation(world);
  const request = { proof: world.proof, editors: [{ windowIndex: 5, inputHash: world.inputHash, estimatedTokens: 1234 }] };

  expect(await preparation.ensureEditorWindows(parentReference, request)).toEqual({ kind: "created", dispatchIds: ["driver-w-5", "deadline-w-5"] });
  expect(await preparation.ensureEditorWindows(parentReference, request)).toEqual({ kind: "exists", statuses: ["queued"], dispatchIds: ["driver-w-5", "deadline-w-5"] });
  expect(inserts).toHaveLength(1);
  expect(inserts[0]).toMatchObject({ windowIndex: 5, windowCount: 5, maxAttempts: 3, inputHash: world.inputHash, estimatedTokens: 1234, startSec: 0, endSec: 700,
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
          start: async () => ({ kind: "started", attempt: 1, now: T0, leaseExpiresAt: at(240_000), operationDeadlineAt: at(960_000) }),
          planResultWrite: async () => ({ storageKey: `editor-${editor.windowIndex}` }),
          complete: async () => ({ kind: "completed", dispatchIds: [] }),
          retry: async (_attempt: unknown, value: unknown) => { throw new Error(`Unexpected retry ${JSON.stringify(value)}`); },
        },
        storage: world.storage, deliver: async () => {}, releaseDatabase: async () => {},
        provider: { generate: async (value: typeof request) => { request = value; return completed(answer); } },
      } as unknown as ClipSelectionControlPorts;
      const reference = { subject: { id: `w-${editor.windowIndex}` }, inputHash: editor.inputHash } as unknown as ExecutionDispatchReference;
      expect(await createClipSelectionControl(ports).runWindow(reference, { owner: crypto.randomUUID() })).toEqual({ kind: "complete", outcome: "completed" });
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
  const plan = buildClipSelectionPlan(world.frozen.planning);
  if (plan.kind !== "selection") throw new Error("Expected a selection plan");
  const rows = plannedProposerRows(world.frozen.planning, plan);
  const { windows } = plan.searches[0]!;
  expect(windows).toHaveLength(2);
  expect(rows.map(row => row.windowIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  for (const row of rows) {
    const window = windows[row.windowIndex % 2]!;
    expect([row.startSec, row.endSec, row.userPrompt]).toEqual([window.startSec, window.endSec, rows[row.windowIndex % 2]!.userPrompt]);
  }
  expect(rows[0]!.userPrompt).not.toBe(rows[1]!.userPrompt);
  const hashes = await Promise.all(rows.map(row => clipSelectionWindowInputHash({ selectionHash: world.input.sha256, windowIndex: row.windowIndex, startSec: row.startSec, endSec: row.endSec })));
  expect(new Set(hashes).size).toBe(10);
  // A Captioned Video stages its one placeholder row.
  const captioned = await selectionWorld({ contentPack: { mode: "caption_only" } });
  expect(plannedProposerRows(captioned.frozen.planning, buildClipSelectionPlan(captioned.frozen.planning)).map(row => [row.windowIndex, row.userPrompt])).toEqual([[0, null]]);
});

/** A preparation of a new run over the first `durationSec` of the source, with every port observed. */
async function freshPreparation(options: { contentPack?: Partial<ContentPack>; durationSec: number; probeDurationSec?: number; audioSec?: number; ingestStatus?: string; sourceStorageKey?: string | null; write?: () => void }) {
  const rows: Array<Record<string, unknown>> = [], events: string[] = [];
  const objects = new Map<string, Uint8Array>();
  let transcriptReads = 0;
  const tx = { $queryRaw: async () => [], workflowRun: { update: async () => ({}) }, mediaCleanupObligation: { updateMany: async () => ({ count: 0 }) },
    transcript: { findUniqueOrThrow: async () => ({ id: "00000000-0000-4000-8000-000000000003", read: ++transcriptReads, selectionGeneration: 1, workflowAttemptId: null, selectionContentHash: "b".repeat(64), sourceRevision: 1,
      sourceAudioId: options.audioSec ? "00000000-0000-4000-8000-000000000004" : null, sourceAudio: options.audioSec ? { durationSeconds: options.audioSec, pauseRanges: null, bindingHash: "c".repeat(64) } : null, durationSeconds: options.durationSec, utterancesJson: sentences.slice(0, Math.floor((options.audioSec ?? options.durationSec) / 10)), text: "transcript", speakerCount: 1, languageCode: "en" }) },
    clipSelectionWindow: { findMany: async () => [...rows], create: async ({ data }: { data: Record<string, unknown> }) => { const row = { status: "queued", generation: 1, retryAt: null, ...data }; rows.push(row); return row; } } };
  const base = capsule(await schemaHash(CLIP_DETECTION_JSON_SCHEMA));
  restores.push(spyOn(selectionWindow, "lockClipSelectionParent").mockImplementation((async () => ({ now: T0, transcript: { id: base.transcript.id },
    run: { id: parent.id, generation: 1, deploymentEpoch: 1, status: "queued", contentPack: { ...base.planning.contentPack, addEmojis: true, ...options.contentPack, draft: false } },
    project: { id: parent.projectId, workspaceId: "workspace", title: "Title", ingestStatus: options.ingestStatus ?? "ready", sourceStorageKey: options.sourceStorageKey === undefined ? "source" : options.sourceStorageKey, sourceDurationSeconds: options.durationSec,
      sourceProbe: options.probeDurationSec === undefined ? null : { durationSec: options.probeDurationSec, video: null, audio: null }, brandSnapshot: null, brandProfileSnapshot: null, brandProfileId: null } })) as never));
  restores.push(spyOn(mediaCleanup, "admitMediaCleanupObligations").mockImplementation((async () => {}) as never));
  restores.push(spyOn(executionObjectCleanup, "lockPlannedExecutionObject").mockImplementation((async () => {}) as never));
  restores.push(spyOn(selectionWindow, "registerClipSelectionWindow").mockImplementation((async (_tx: unknown, row: { id: string }) => ({ dispatchId: `driver-${row.id}`, subject: { kind: "clip_selection_window", id: row.id } })) as never));
  restores.push(spyOn(executionDispatch, "appendExecutionDispatch").mockImplementation((async (_tx: unknown, input: { subject: { id: string } }) => ({ reference: { dispatchId: `deadline-${input.subject.id}` } })) as never));
  restores.push(spyOn(console, "warn").mockImplementation(() => {}));
  const storage: ClipSelectionControlPorts["storage"] = {
    read: async reference => objects.get(reference.storageKey)!,
    write: async (key, bytes) => { events.push("write"); options.write?.(); objects.set(key, bytes); return { etag: '"w"', byteLength: bytes.byteLength, sha256: await clipSelectionBytesHash(bytes) }; },
  };
  const preparation = createClipSelectionPreparation({ database: () => ({ $transaction: async (body: (client: unknown) => Promise<unknown>) => body(tx) }) as never, storage,
    provider: base.provider, editorProvider: editorPass.provider, guidance: { promptLine: async () => { events.push("guidance"); return null; } },
    emojiTagger: { tag: async () => { events.push("tag"); return { picks: [], chunks: 1, tagged: 0, failed: 0, skipped: 0, tokensUsed: 0 }; } } });
  return { rows, events, objects, transcriptReads: () => transcriptReads, prepare: () => preparation.prepare(parentReference) };
}

test("preparation persists K × W proposer rows, each carrying windowCount K × W, and registers each one's driver and deadline", async () => {
  // A 2400 s source is two plan windows.
  for (const [maxClips, passes] of [[null, 5], [10, 3], [3, 2]] as const) {
    const { rows, prepare } = await freshPreparation({ durationSec: 2400, contentPack: { maxClips } });
    const prepared = await prepare();
    if (prepared.kind !== "prepared") throw new Error(`Expected prepared, got ${prepared.kind}`);
    const count = passes * 2;
    expect(prepared.windowCount).toBe(count);
    expect(rows.map(row => [row.windowIndex, row.windowCount])).toEqual(Array.from({ length: count }, (_, slot) => [slot, count]));
    expect(rows.map(row => row.startSec)).toEqual(Array.from({ length: count }, (_, slot) => rows[slot % 2]!.startSec));
    expect(prepared.dispatchIds).toHaveLength(2 * count);
    expect(new Set(rows.map(row => row.inputHash)).size).toBe(count);
    for (const spy of restores.splice(0)) spy.mockRestore();
  }
});

test("preparation freezes the prompts of the chosen clip lengths, and the contract check accepts exactly those", async () => {
  for (const clipLengthRanges of [["auto"], ["under_30s", "90s_to_3m"]] as ContentPack["clipLengthRanges"][]) {
    const { rows, objects, prepare } = await freshPreparation({ durationSec: 700, contentPack: { clipLengthRanges } });
    await prepare();
    const bytes = objects.get(rows[0]!.inputStorageKey as string)!;
    const frozen = await selectionInput.decodeClipSelectionInput(bytes, { sha256: await clipSelectionBytesHash(bytes), byteLength: bytes.byteLength }, { ...parent });
    const contract = await selectionInput.clipSelectionContract(clipLengthRanges);
    expect(frozen).toMatchObject({ version: 8, systemPrompts: contract.systemPrompts, editorPass: contract.editorPass });
    expect(await selectionInput.clipSelectionContractMatches(frozen)).toBe(true);
    const other: ContentPack["clipLengthRanges"] = clipLengthRanges[0] === "auto" ? ["under_30s"] : ["auto"];
    expect(await selectionInput.clipSelectionContractMatches({ ...frozen, planning: { ...frozen.planning, contentPack: { ...frozen.planning.contentPack, clipLengthRanges: other } } })).toBe(false);
    for (const spy of restores.splice(0)) spy.mockRestore();
  }
});

test("a source shorter than every chosen length fails before anything is tagged, stored or inserted", async () => {
  const contentPack: Partial<ContentPack> = { clipLengthRanges: ["30_to_59s"] };
  const short = await freshPreparation({ durationSec: 30, probeDurationSec: 29.999, contentPack });
  expect(await short.prepare()).toEqual({ kind: "refused", errorCode: "clip_length_exceeds_source", dispatchIds: [] });
  expect([short.events, short.rows]).toEqual([[], []]);
  for (const spy of restores.splice(0)) spy.mockRestore();

  const long = await freshPreparation({ durationSec: 30, probeDurationSec: 30, contentPack });
  expect(await long.prepare()).toMatchObject({ kind: "prepared", windowCount: 3 });
  expect(long.events).toEqual(["guidance", "tag", "write"]);
  expect(long.rows).toHaveLength(3);
});

test("a stored object that fails its check is an error to retry, never a refusal of the source", async () => {
  const lost = new WorkflowFailure("selection_storage_changed", "permanent", "gone");
  const { rows, prepare } = await freshPreparation({ durationSec: 700, write: () => { throw lost; } });
  await expect(prepare()).rejects.toBe(lost);
  expect(rows).toEqual([]);
});

test("a run waits for its video, whatever is chosen, and reads, stores and spends nothing until then", async () => {
  for (const contentPack of [{}, { clipLengthRanges: ["30_to_59s"] }, { mode: "caption_only" }] as Partial<ContentPack>[]) {
    const { events, rows, transcriptReads, prepare } = await freshPreparation({ durationSec: 700, ingestStatus: "normalizing", sourceStorageKey: null, contentPack });
    expect(await prepare()).toEqual({ kind: "wait", dueAt: at(15_000), dispatchIds: [] });
    expect([events, rows, transcriptReads()]).toEqual([[], [], 0]);
    for (const spy of restores.splice(0)) spy.mockRestore();
  }
});

test("caption-only output ends where the video does, not its longer audio", async () => {
  const { rows, prepare } = await freshPreparation({ durationSec: 60, probeDurationSec: 60, audioSec: 60.011, contentPack: { mode: "caption_only" } });
  expect((await prepare()).kind).toBe("prepared");
  expect(rows.map(row => [row.startSec, row.endSec])).toEqual([[0, 60]]);
});

test("a project whose original video was removed is refused before its clips are touched", async () => {
  const { events, rows, prepare } = await freshPreparation({ durationSec: 700, sourceStorageKey: null });
  expect(await prepare()).toEqual({ kind: "refused", errorCode: "source_video_unavailable", dispatchIds: [] });
  expect([events, rows]).toEqual([[], []]);
});

/** Runs the real editor window over each of these proposer slots, then returns what `readFinalization` reports. A slot
 * outside `answers` had an editor that failed, or none. */
async function editedBy(world: World, answers: Record<number, string>) {
  const editors = [];
  for (const [key, answer] of Object.entries(answers)) {
    const editor = await world.editorOf(Number(key)), storageKey = `editor-${editor.windowIndex}`;
    let paid: unknown;
    const ports = {
      preparation: { readWindow: async () => ({ parent, status: "queued", role: "editor", selectionHash: world.input.sha256, windowCount: world.windowCount, windowIndex: editor.windowIndex,
        startSec: editor.startSec, endSec: editor.endSec, input: world.input, proposer: editor.proposer }) },
      lifecycle: {
        admit: async () => ({ kind: "acquired", attempt: {}, dispatchIds: [] }),
        start: async () => ({ kind: "started", attempt: 1, now: T0, leaseExpiresAt: at(240_000), operationDeadlineAt: at(960_000) }),
        planResultWrite: async () => ({ storageKey }),
        complete: async (_attempt: unknown, { tokensUsed, providerRequestId }: { tokensUsed: number; providerRequestId: string }) => { paid = { tokensUsed, providerRequestId }; return { kind: "completed", dispatchIds: [] }; },
        retry: async (_attempt: unknown, value: unknown) => { throw new Error(`Unexpected retry ${JSON.stringify(value)}`); },
      },
      storage: world.storage, deliver: async () => {}, releaseDatabase: async () => {},
      provider: { generate: async () => completed(answer) },
    } as unknown as ClipSelectionControlPorts;
    expect(await createClipSelectionControl(ports).runWindow({ subject: { id: `w-${editor.windowIndex}` }, inputHash: editor.inputHash } as unknown as ExecutionDispatchReference, { owner: crypto.randomUUID() }))
      .toEqual({ kind: "complete", outcome: "completed" });
    const bytes = world.objects.get(storageKey)!;
    editors.push({ id: `w-${editor.windowIndex}`, generation: 1, windowIndex: editor.windowIndex, inputHash: editor.inputHash, ...paid as { tokensUsed: number; providerRequestId: string },
      result: { storageKey, etag: '"w"', sha256: await clipSelectionBytesHash(bytes), byteLength: bytes.byteLength } });
  }
  return { kind: "edited", parent, proof: { ...world.proof, editors } };
}
async function editedOutcome(world: World, answers: Record<number, string>) {
  const outcome = await finalizeEdited(world, await editedBy(world, answers));
  if (outcome.kind !== "edited") throw new Error(`Expected edited, got ${JSON.stringify(outcome)}`);
  return outcome;
}

test("a kept clip takes its own pass's seed when two passes share a plan window, a candidate id and the cut's context", async () => {
  // One 700 s plan window. Pass 1's candidate 1 is another moment with another category and emotional intensity, and its
  // cut lies inside pass 0's context too, so only the pass tells the two seeds apart.
  const world = await selectionWorld({ slotPools: { 1: [{ ...raw(60, 109), category: "story", emotional_intensity: 90 }, raw(120, 169)] } });
  for (const slot of [0, 1]) {
    const request = world.request(slot);
    expect(request.candidates.map(candidate => candidate.id)).toContain(1);
    expect(request.contextIds).toEqual(expect.arrayContaining([0, 4, 6, 10]));
  }
  expect(world.request(0).candidates.find(candidate => candidate.id === 1)!.seed).toMatchObject({ category: "insight", emotionalIntensity: 50 });
  const outcome = await editedOutcome(world, { 0: editorAnswer([pick(1, 1, 0, 4, "Pass zero")]), 1: editorAnswer([pick(1, 1, 6, 10, "Pass one")]) });
  // Equal score, window and row rank: the earlier pass first. Each clip carries its own pass's seed metadata.
  expect(outcome.clips.map(clip => [clip.title, Math.round(clip.startSec), clip.category, clip.emotionalIntensityScore])).toEqual([["Pass zero", 0, "insight", 50], ["Pass one", 60, "story", 90]]);
  expect(outcome.counts).toMatchObject({ editors: 2, passes: 5, merged: 2, uncoveredWindows: [] });
});

describe("lengths of all three families in one run", () => {
  const contentPack: Partial<ContentPack> = { clipLengthRanges: ["30_to_59s", "3_to_5m", "10_to_15m"], maxClips: 3 };
  // Lines 12-41 are 299 s of speech, so 3-5m, and lines 50-112 are 629 s, so a chapter. The short moments are 49, 39 and 49 s.
  const shortPool = [raw(0, 49), raw(370, 409), raw(400, 449)], longPool = [raw(120, 419)], chapterPool = [raw(500, 1129)];
  // One short pass, then two long ones, then two chapter ones, over one window.
  const mixed = (over: { slotPools?: Record<number, unknown[]>; failedSlots?: number[] } = {}) => selectionWorld({ contentPack, durationSec: 1300, failedSlots: over.failedSlots,
    slotPools: { 0: shortPool, 1: longPool, 2: longPool, 3: chapterPool, 4: chapterPool, ...over.slotPools } });

  test("every row sends its own family's prompts, and the parent prices each editor by them", async () => {
    const world = await mixed();
    const rows = plannedProposerRows(world.frozen.planning, buildClipSelectionPlan(world.frozen.planning));
    expect(rows.map(row => row.family)).toEqual(["short", "long", "long", "chapter", "chapter"]);
    for (const [slot, row] of rows.entries()) {
      const prompts = world.frozen.systemPrompts[row.family!]!, requests: Array<{ systemPrompt: string; userPrompt: string }> = [];
      const ports = {
        preparation: { readWindow: async () => ({ parent, status: "queued", role: "proposer", selectionHash: world.input.sha256, windowCount: 5, windowIndex: slot, startSec: row.startSec, endSec: row.endSec,
          input: world.input, proposer: null }) },
        lifecycle: {
          admit: async () => ({ kind: "acquired", attempt: {}, dispatchIds: [] }),
          start: async () => ({ kind: "started", attempt: 1, now: T0, leaseExpiresAt: at(240_000), operationDeadlineAt: at(960_000) }),
          planResultWrite: async () => ({ storageKey: `proposer-${slot}` }), complete: async () => ({ kind: "completed", dispatchIds: [] }),
          retry: async (_attempt: unknown, value: unknown) => { throw new Error(`Unexpected retry ${JSON.stringify(value)}`); },
        },
        storage: world.storage, deliver: async () => {}, releaseDatabase: async () => {},
        provider: { generate: async (value: { systemPrompt: string; userPrompt: string }) => { requests.push(value); return completed(JSON.stringify({ clips: shortPool })); } },
      } as unknown as ClipSelectionControlPorts;
      const inputHash = await clipSelectionWindowInputHash({ selectionHash: world.input.sha256, windowIndex: slot, startSec: row.startSec, endSec: row.endSec });
      expect(await createClipSelectionControl(ports).runWindow({ subject: { id: `w-${slot}` }, inputHash } as unknown as ExecutionDispatchReference, { owner: crypto.randomUUID() })).toEqual({ kind: "complete", outcome: "completed" });
      expect(requests).toEqual([expect.objectContaining({ systemPrompt: prompts.proposer, userPrompt: row.userPrompt })]);
    }
    const { log, run } = parentRun({ storage: world.storage, reads: [needsEditor(world), editing], ensures: [created], finals: [waiting] });
    await run();
    expect((log.ensures[0]!.editors as Array<{ estimatedTokens: number }>).map(editor => editor.estimatedTokens)).toEqual(rows.map((row, slot) =>
      Math.ceil((world.frozen.systemPrompts[row.family!]!.editor.length + world.request(slot).userPrompt.length) / 4) + world.request(slot).maxOutputTokens));
  });

  test("a failed row and an empty one cost only themselves, the rest merge into one list, and the limit keeps the best of each length", async () => {
    const world = await mixed({ failedSlots: [2], slotPools: { 4: [] } });
    const { log, run } = parentRun({ storage: world.storage, reads: [needsEditor(world), editing], ensures: [created], finals: [waiting] });
    await run();
    expect((log.ensures[0]!.editors as Array<{ windowIndex: number }>).map(editor => editor.windowIndex)).toEqual([5, 6, 8]);
    const outcome = await editedOutcome(world, {
      0: editorAnswer([pick(1, 1, 0, 4, "Short, apart"), pick(2, 2, 37, 40, "Short, inside"), pick(3, 3, 40, 44, "Short, across the edge")], 3),
      1: editorAnswer([pick(1, 1, 12, 41, "Long")], 1),
      3: editorAnswer([{ ...pick(1, 1, 50, 112, "Chapter"), overall_score: 70 }], 1),
    });
    // The chapter scores below both short ones and still has its place. 37-40 lies inside 12-41 at a fraction of its length. 40-44 shares 19 of its 49 s with it.
    expect(outcome.clips.map(clip => clip.title)).toEqual(["Long", "Short, apart", "Chapter"]);
    expect(outcome.spares.map(clip => clip.title)).toEqual(["Short, inside"]);
    expect(outcome.counts).toMatchObject({ editors: 3, passes: 5, failedProposers: 1, delivered: 5, merged: 4, uncoveredWindows: [], mergeRejected: { near_duplicate: 1, same_payoff_line: 0 } });
    expect(outcome.uncheckedWindows).toBe(0);
    for (const [index, score] of [[0, 79], [2, 70]] as const) expect(outcome.clips[index]).toMatchObject({ durationOptimalityScore: 100, tiktokScore: score, youtubeScore: score, instagramScore: score });
    const audits = [5, 6, 8].map(slot => JSON.parse(new TextDecoder().decode(world.objects.get(`editor-${slot}`)!)).audit);
    expect(audits.map(audit => [audit.promptVersion, audit.contextSec, audit.clipLengthRanges])).toEqual([["v4.1-E", 120, contentPack.clipLengthRanges], ["long-v2", 300, contentPack.clipLengthRanges], ["chapter-v1", 300, contentPack.clipLengthRanges]]);
  });

  test("a window one search could not check is an unchecked window, counted once", async () => {
    const answers = { 0: editorAnswer([pick(1, 1, 0, 4, "Short")], 3) };
    expect(await editedOutcome(await mixed({ failedSlots: [3, 4] }), { ...answers, 1: editorAnswer([], 1) })).toMatchObject({ uncheckedWindows: 1, counts: { uncoveredWindows: [0], failedProposers: 2 } });
    expect(await editedOutcome(await mixed({ failedSlots: [1, 2, 3, 4] }), answers)).toMatchObject({ uncheckedWindows: 1, counts: { uncoveredWindows: [0], failedProposers: 4 } });
  });
});

describe("every chosen length is owed a clip", () => {
  // Two passes of each chapter length over one window; only the first of each finds anything. Lines 50-90 are 409 s of speech and lines 50-112 are 629 s.
  const chapters = (over: { maxClips?: number; failedSlots?: number[] } = {}) => selectionWorld({ durationSec: 1300, failedSlots: over.failedSlots,
    contentPack: { clipLengthRanges: ["5_to_10m", "10_to_15m"], maxClips: over.maxClips ?? null }, slotPools: { 0: [raw(500, 909)], 1: [], 2: [raw(500, 1129)], 3: [] } });
  const answer = (end: number, score: number, title: string) => editorAnswer([{ ...pick(1, 1, 50, end, title), overall_score: score }], 1);
  const shorter = answer(90, 78, "Shorter"), longer = answer(112, 75, "Longer");
  const found = async (world: World, answers: Record<number, string>) => {
    const outcome = await editedOutcome(world, answers);
    return [outcome.clips.map(clip => clip.title), outcome.spares.map(clip => clip.title), outcome.belowFloor, outcome.emptyLengths];
  };

  test("two lengths found in one stretch of the video both ship", async () => {
    expect(await found(await chapters(), { 0: shorter, 2: longer })).toEqual([["Shorter", "Longer"], [], false, []]);
  });

  test("a weak clip ships for its length and marks the run", async () => {
    expect(await found(await chapters(), { 0: shorter, 2: answer(112, 45, "Weak") })).toEqual([["Shorter", "Weak"], [], true, []]);
  });

  test("a length the limit left out says so; its clip is spared when it is good and dropped when it is weak", async () => {
    const left = [{ range: "10_to_15m", reason: "over_limit" }];
    expect(await found(await chapters({ maxClips: 1 }), { 0: shorter, 2: longer })).toEqual([["Shorter"], ["Longer"], false, left]);
    expect(await found(await chapters({ maxClips: 1 }), { 0: shorter, 2: answer(112, 45, "Weak") })).toEqual([["Shorter"], [], false, left]);
  });

  test("a length with no cut says whether its own search finished", async () => {
    expect(await found(await chapters(), { 0: shorter, 2: editorAnswer([], 1) })).toEqual([["Shorter"], [], false, [{ range: "10_to_15m", reason: "no_cut" }]]);
    expect(await found(await chapters({ failedSlots: [2, 3] }), { 0: shorter })).toEqual([["Shorter"], [], false, [{ range: "10_to_15m", reason: "search_failed" }]]);
    // Its proposer found a moment and its editor failed.
    expect(await found(await chapters(), { 0: shorter })).toEqual([["Shorter"], [], false, [{ range: "10_to_15m", reason: "search_failed" }]]);
  });

  test("a length the video has no room for is owed nothing", async () => {
    // The short search still names 90s-3m in a one-minute video.
    const world = await selectionWorld({ durationSec: 60, clips: [raw(0, 19)], contentPack: { clipLengthRanges: ["under_30s", "90s_to_3m"] } });
    expect((await editedOutcome(world, { 0: editorAnswer([pick(1, 1, 0, 1, "Short")], 1) })).emptyLengths).toEqual([]);
  });
});

describe("what a run delivers", () => {
  const titles = (clips: Array<{ title?: string | null }>) => clips.map(clip => clip.title ?? null);

  test("runs of two, three and five passes judge, bind and finalize over their own proposer count", async () => {
    for (const [maxClips, durationSec, passes] of [[3, 700, 2], [10, 700, 3], [null, 600, 3], [null, 700, 5]] as const) {
      const world = await selectionWorld({ contentPack: { maxClips }, durationSec });
      expect(world.windowCount).toBe(passes);
      const { log, run } = parentRun({ storage: world.storage, reads: [needsEditor(world), editing], ensures: [created], finals: [waiting] });
      await run();
      expect((log.ensures[0]!.editors as Array<{ windowIndex: number }>).map(editor => editor.windowIndex)).toEqual(world.slots.map(slot => passes + slot));
      // The last pass's editor is bound by the same count.
      expect((await editedOutcome(world, { [passes - 1]: twoPicks })).counts).toMatchObject({ editors: 1, passes, merged: 2 });
      // Rows that claim another count are refused, on the pools and on the editors.
      const other = { ...world.proof, windowCount: passes + 1 };
      const empty = parentRun({ storage: world.storage, reads: [{ kind: "needs_editor", parent, proof: other }], finals: [{ kind: "failed", dispatchIds: [] }] });
      await empty.run();
      expect(empty.log.finals[0]!.outcome).toEqual({ kind: "failure", code: "selection_result_invalid" });
    }
  });

  test("a limit delivers the best clips and prepares the rest as spares; no limit spares nothing", async () => {
    const two = editorAnswer([pick(1, 2, 12, 16, "Best"), pick(2, 1, 0, 4, "Second")]);
    const limited = await editedOutcome(await selectionWorld({ contentPack: { maxClips: 1 } }), { 0: two });
    expect([titles(limited.clips), titles(limited.spares)]).toEqual([["Best"], ["Second"]]);
    // A spare is the row a delivered clip would be, and the counts still report the whole merge.
    expect(Object.keys(limited.spares[0]!)).toEqual(Object.keys(limited.clips[0]!));
    expect(limited).toMatchObject({ belowFloor: false, uncheckedWindows: 0, counts: { delivered: 2, merged: 2 } });
    const all = await editedOutcome(await selectionWorld(), { 0: two });
    expect([titles(all.clips), titles(all.spares)]).toEqual([["Best", "Second"], []]);
  });

  test("a limit with two chosen lengths keeps the best clip of each", async () => {
    // Lines 0-4 are 49 s of speech and lines 30-31 are 19 s.
    const world = await selectionWorld({ contentPack: { maxClips: 2, clipLengthRanges: ["under_30s", "30_to_59s"] }, clips: [raw(0, 49), raw(120, 169), raw(300, 319)] });
    const outcome = await editedOutcome(world, { 0: editorAnswer([pick(1, 1, 0, 4, "Long one"), pick(2, 2, 12, 16, "Long two"), pick(3, 3, 30, 31, "Short")], 3) });
    expect([titles(outcome.clips), titles(outcome.spares)]).toEqual([["Long one", "Short"], ["Long two"]]);
    expect(outcome.clips[1]).toMatchObject({ durationOptimalityScore: 100 });
  });

  test("a run whose every cut is under the floor delivers the best one, marked, with nothing to spare", async () => {
    const low = (rank: number, candidate: number, start: number, end: number, title: string) => ({ ...pick(rank, candidate, start, end, title), overall_score: 59 - rank });
    const outcome = await editedOutcome(await selectionWorld(), { 0: editorAnswer([low(1, 2, 12, 16, "Best"), low(2, 1, 0, 4, "Second")]) });
    expect([titles(outcome.clips), titles(outcome.spares)]).toEqual([["Best"], []]);
    expect(outcome).toMatchObject({ belowFloor: true, counts: { merged: 1, mergeRejected: { below_score_floor: 1 } } });
  });
});

describe("plan windows the run could not vouch for", () => {
  const found = [raw(0, 49), raw(120, 169)], foundLate = [raw(2600, 2649), raw(2700, 2749)];
  const emptyPool = async (world: World) => {
    const { log, run } = parentRun({ storage: world.storage, reads: [needsEditor(world)], finals: [{ kind: "failed", dispatchIds: [] }] });
    await run();
    return log.finals[0]!.outcome;
  };

  test("a run whose proposers all found nothing checked every window", async () => {
    expect(await emptyPool(await selectionWorld({ clips: [] }))).toEqual({ kind: "empty_pool", uncheckedWindows: 0, emptyLengths: [] });
    // One pass failed, another finished empty: the window was checked.
    expect(await emptyPool(await selectionWorld({ clips: [], failedSlots: [0, 1, 2, 3] }))).toEqual({ kind: "empty_pool", uncheckedWindows: 0, emptyLengths: [] });
  });

  test("a run with no candidate names every chosen length the video has room for", async () => {
    const contentPack: Partial<ContentPack> = { clipLengthRanges: ["30_to_59s", "5_to_10m", "10_to_15m"] };
    // Pass 0-2 look for 30-59s and passes 3 and 4 for 5-10 minutes: 10-15 has no room in 700 s.
    expect(await emptyPool(await selectionWorld({ clips: [], contentPack, failedSlots: [3, 4] }))).toEqual({ kind: "empty_pool", uncheckedWindows: 1,
      emptyLengths: [{ range: "30_to_59s", reason: "no_cut" }, { range: "5_to_10m", reason: "search_failed" }] });
  });

  test("a window whose every proposer failed is unchecked, in an empty run and beside an edited one", async () => {
    // Slots 1, 4, 7, 10 and 13 read plan window 1 of three.
    const failedSlots = [1, 4, 7, 10, 13];
    expect(await emptyPool(await selectionWorld({ durationSec: 3720, windows: [[], [], []], failedSlots }))).toEqual({ kind: "empty_pool", uncheckedWindows: 1, emptyLengths: [] });
    const world = await selectionWorld({ durationSec: 3720, windows: [found, [], foundLate], failedSlots });
    expect(await editedOutcome(world, { 0: twoPicks, 2: editorAnswer([]) })).toMatchObject({ uncheckedWindows: 1, counts: { uncoveredWindows: [1] } });
  });

  test("an empty pass does not vouch for a window where another pass found moments that no editor judged", async () => {
    // Window 2: pass 0 found moments and its editor failed; every other pass found nothing.
    const world = await selectionWorld({ durationSec: 3720, windows: [found, [], []], slotPools: { 2: foundLate } });
    expect(await editedOutcome(world, { 0: twoPicks })).toMatchObject({ uncheckedWindows: 1, counts: { uncoveredWindows: [1, 2] } });
    // The same window read by one completed editor is checked, whatever its siblings did.
    const siblings = await selectionWorld({ durationSec: 3720, windows: [found, [], foundLate] });
    expect(await editedOutcome(siblings, { 0: twoPicks, 5: editorAnswer([]) })).toMatchObject({ uncheckedWindows: 0, counts: { uncoveredWindows: [1] } });
  });
});

describe("the proposer's answer", () => {
  async function settle(content: string, utterances?: ClipSelectionInput["planning"]["utterances"]) {
    const { encoded, input, reference, metadata } = await proposerFixture(undefined, utterances);
    const settled: unknown[] = [];
    const ports = {
      preparation: { readWindow: async () => metadata },
      lifecycle: {
        admit: async () => ({ kind: "acquired", attempt: {}, input, dispatchIds: [] }),
        start: async () => ({ kind: "started", attempt: 1, now: T0, leaseExpiresAt: at(240_000), operationDeadlineAt: at(960_000) }),
        planResultWrite: async () => ({ storageKey: "result" }),
        complete: async () => { settled.push("completed"); return { kind: "completed", dispatchIds: [] }; },
        retry: async (_attempt: unknown, value: unknown) => { settled.push(value); return { kind: "retried", dispatchIds: [] }; },
      },
      storage: { read: async () => encoded.bytes, write: async (_key: string, bytes: Uint8Array) => ({ etag: '"w"', byteLength: bytes.byteLength, sha256: await clipSelectionBytesHash(bytes) }) },
      deliver: async () => {}, releaseDatabase: async () => {}, now: () => T0,
      provider: { generate: async () => completed(content) },
    } as unknown as ClipSelectionControlPorts;
    await createClipSelectionControl(ports).runWindow(reference, { owner: crypto.randomUUID() });
    return settled;
  }

  test("an explicitly empty list completes; a malformed or wholly unusable answer is a failed attempt that is tried again", async () => {
    expect(await settle('{"clips":[]}')).toEqual(["completed"]);
    expect(await settle(JSON.stringify({ clips: [raw(0, 49), { title: "Broken" }] }))).toEqual(["completed"]);
    for (const content of ["{}", "nonsense", JSON.stringify({ clips: [{ title: "Broken" }] }), JSON.stringify({ clips: [raw(49, 0)] })])
      expect(await settle(content)).toEqual([{ code: "selection_proposer_result_invalid", dueAt: at(30_000) }]);
  });

  test("an answer whose every moment fits no sentence run is tried again, since the editor would get nothing", async () => {
    const spoken = (index: number, startSec: number, endSec: number) => ({ index, speaker: 0, speakerLabel: "Speaker 1", startSec, endSec, text: "We grew fast.", confidence: null, words: [] });
    const gap = [spoken(0, 1, 20), spoken(1, 100, 119)];
    // In the silence the nearest start is the second sentence's and the nearest end is the first's.
    const silent = raw(62, 69);
    expect(await settle(JSON.stringify({ clips: [silent] }), gap)).toEqual([{ code: "selection_proposer_result_invalid", dueAt: at(30_000) }]);
    expect(await settle(JSON.stringify({ clips: [silent, raw(1, 20)] }), gap)).toEqual(["completed"]);
    expect(await settle(JSON.stringify({ clips: [silent] }), gap.slice(0, 1))).toEqual(["completed"]);
  });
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
