import { describe, expect, test } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import documents from "../../../apps/media/src/__fixtures__/render-golden/documents.json";
import { editorDocumentSchema, resolveClipRenderTiming } from "@narriflow/validators";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { clipPreparationBinding } from "./clip-preparation-input";
import { clipPreparationEngineHash } from "./clip-preparation-policy";
import type { ReadyClipPreparation } from "./clip-preparation";
import { dubbingArtifactBindingHash } from "./dubbing-policy";
import { createRenderInputSnapshot } from "./render-input-snapshot";
import { compositionAssetRef, layoutEvidenceFixture } from "@narriflow/composition-plan";
import { decodeRenderExecutionInput, encodeRenderExecutionInput } from "./render-execution-input";

const id = () => crypto.randomUUID();
const object = { storageKey: "execution/source", etag: '"frozen"', byteLength: 100, sha256: "a".repeat(64) };
const requestHash = "d".repeat(64);

/** The rows a render group of one export reads, as plain data behind the transaction. */
async function harness(options: { dub: boolean; dubOverrides?: Record<string, unknown>; sceneImage?: { deletedAt: Date | null }; layout?: { frozen: unknown; live: unknown; prepared: unknown }; projectId?: string; documentOver?: Record<string, unknown> }) {
  const ids = { project: options.projectId ?? id(), workspace: id(), clip: id(), run: id(), group: id(), render: id(), exported: id(), variant: id(), dub: id(), audio: id(), timing: id(), image: id() };
  const parsed = editorDocumentSchema.parse({ ...documents.cases["solo-auto-vertical"].document, ...options.documentOver });
  const image = { id: ids.image, kind: "image", fingerprint: "b".repeat(64), storageKey: "assets/scene.png", sizeBytes: 90_000n, deletedAt: options.sceneImage?.deletedAt ?? null };
  const document = options.sceneImage ? editorDocumentSchema.parse({ ...parsed, sceneBlocks: [{ id: id(), schemaVersion: 1, anchorSec: 0, durationSec: 1,
    content: { kind: "image", asset: { kind: "visual_asset", id: image.id, fingerprint: image.fingerprint }, fit: "cover", backgroundColor: "#000000" },
    motion: { entrance: "none", exit: "none" }, templateSnapshot: null }] }) : parsed;
  const raw = { version: 2 as const, kind: "prepare_clip" as const, preparationId: id(), projectId: ids.project, clipId: ids.clip, sourceRevision: 1,
    toolchainFingerprint: "b".repeat(64), engineHash: await clipPreparationEngineHash("b".repeat(64)), source: object,
    sourceProbe: { durationSec: 20, video: null, audio: null, facts: { format: { name: "fixture", startTimeSec: 0, durationSec: 20, sizeBytes: 100, bitRate: null }, attachedPictureCount: 0, videos: [], audios: [] } },
    window: { startMs: 0, endMs: 20_000 }, speech: [], audiogramColor: document.captionPreset.highlightColor as string | null };
  const edit = { editorRevision: 4, wholeSource: false, llmModel: "fixture", document };
  const preparation = { ...raw, bindingHash: await clipPreparationBinding(raw) };
  const ready = { preparationId: raw.preparationId, bindingHash: preparation.bindingHash, preparation, edit, result: { version: 1, preparationId: raw.preparationId, bindingHash: preparation.bindingHash,
    preview: { artifactId: id(), startSec: 0, durationSec: 8 }, peaks: { state: "unavailable", reason: "no_audio" }, layout: options.layout?.prepared ?? null } } as unknown as ReadyClipPreparation;
  const reference = { dispatchId: id(), deploymentEpoch: 1, kind: "modal_execution", subject: { kind: "render_group", id: ids.group }, generation: 1, inputHash: "e".repeat(64) } as ExecutionDispatchReference;
  const project = { id: ids.project, workspaceId: ids.workspace, sourceRevision: 1, sourceStorageKey: object.storageKey, brandSnapshot: null, languageCode: "en", transcript: { languageCode: "en" },
    workspace: { id: ids.workspace, ownerUserId: id(), personalOwnerUserId: null, pricingTier: "free" } };
  const group = { id: ids.group, generation: 1, deploymentEpoch: 1, preparationId: raw.preparationId, clipId: ids.clip, workflowRunId: ids.run, workSetGeneration: id(),
    exportIdentity: JSON.stringify(["automatic", ids.exported, 4, 1, true]), members: [{ clipRenderId: ids.render, invalidatedAt: null }], workflowRun: { project } };
  const render = { id: ids.render, aspectRatio: "ratio_9_16", resolution: "720p", exportVariantId: ids.variant, exportVariant: { exportId: ids.exported, watermark: true },
    clipSnapshot: { index: 0, title: null, hookText: "frozen", category: "hook", brollCues: null, ...(options.layout ? { layoutEvidence: options.layout.frozen } : {}) } };
  const dubRow = { id: ids.dub, projectId: ids.project, clipId: ids.clip, status: "completed", targetLanguageCode: "ur", requestHash, editorRevision: 4,
    audioStorageKey: "execution/1/attempt/owner/audio", audioArtifactId: ids.audio, timingArtifactId: ids.timing, ...options.dubOverrides };
  const artifacts = [
    { id: ids.audio, role: "dub_mix", bindingHash: await dubbingArtifactBindingHash(requestHash, "audio"), storageKey: "execution/1/attempt/owner/audio", contentType: "audio/mpeg",
      byteLength: 90_000n, checksumSha256: "b".repeat(64), etag: '"audio"', committedAt: new Date() },
    { id: ids.timing, role: "probe", bindingHash: await dubbingArtifactBindingHash(requestHash, "timing"), storageKey: "execution/1/attempt/owner/timing", contentType: "application/json",
      byteLength: 900n, checksumSha256: "c".repeat(64), etag: '"timing"', committedAt: new Date() },
  ];
  const reads: string[] = [];
  const tx = {
    renderGroup: { findUniqueOrThrow: async () => group },
    clipRender: { findMany: async () => [render] },
    clipExport: { findMany: async () => [{ dubId: options.dub ? ids.dub : null }] },
    clipDub: { findUnique: async () => { reads.push("dub"); return dubRow; } },
    executionArtifact: { findMany: async () => { reads.push("artifacts"); return artifacts; } },
    clip: { findFirst: async () => ({ index: 0, title: null, hookText: "live", category: "hook", brollCues: null, layoutEvidence: options.layout?.live ?? null }) },
    // Behaves like the query: a `deletedAt: null` filter hides a soft-deleted row.
    visualAsset: { findMany: async ({ where }: { where: { id: { in: string[] }; deletedAt?: null } }) =>
      [image].filter(row => where.id.in.includes(row.id) && (where.deletedAt !== null || row.deletedAt === null)) },
  };
  const database = { $transaction: async (work: (value: unknown) => unknown) => work(tx) } as unknown as PrismaClient;
  const timing = { version: 1, kind: "dubbing_checkpoint", dubId: ids.dub, requestHash, stage: "timing", segments: [
    { startSec: 0.2, endSec: 1, tempo: 1, words: [{ text: "ہیلو", spaceBefore: false, startSec: 0.2, endSec: 0.6 }, { text: "دنیا", spaceBefore: true, startSec: 0.6, endSec: 1 }] }] };
  const headed: string[] = [], jsonRead: Array<{ artifactId: string; role: string; byteLength: bigint }> = [];
  const snapshot = createRenderInputSnapshot(database, {
    object: async key => { headed.push(key); return { storageKey: key, etag: '"audio"', byteLength: 90_000, sha256: "b".repeat(64) }; },
    readArtifactJson: async artifact => { jsonRead.push({ artifactId: artifact.artifactId, role: artifact.role, byteLength: artifact.byteLength }); return timing; },
    pexelsConfigured: false, searchStock: async () => { throw Error("no stock"); },
  });
  return { ids, reads, headed, jsonRead, preparation, document, run: () => snapshot(reference, ready) };
}

describe("a render group's frozen input", () => {
  test("a dub's export carries the committed narration and its caption words", async () => {
    const { ids, headed, jsonRead, run } = await harness({ dub: true });
    const input = await run();
    expect(input.dub).toEqual({
      audio: { name: "dub_audio", object: { storageKey: "execution/1/attempt/owner/audio", etag: '"audio"', byteLength: 90_000, sha256: "b".repeat(64) } },
      language: "ur",
      segments: [[{ text: "ہیلو", spaceBefore: false, startSec: 0.2, endSec: 0.6 }, { text: "دنیا", spaceBefore: true, startSec: 0.6, endSec: 1 }]],
    });
    // The captions are the dub's language, not the transcript's.
    expect(input.captionLanguage).toBe("ur");
    expect(headed).toEqual(["execution/1/attempt/owner/audio"]);
    expect(jsonRead).toEqual([{ artifactId: ids.timing, role: "probe", byteLength: 900n }]);
  });

  test("an ordinary export reads no dub and keeps the transcript's language", async () => {
    const { reads, headed, jsonRead, run } = await harness({ dub: false });
    const input = await run();
    expect(input.dub).toBeNull();
    expect(input.captionLanguage).toBe("en");
    expect(reads).toEqual([]);
    expect(headed).toEqual([]);
    expect(jsonRead).toEqual([]);
  });

  test("a scene image deleted from the library after the export was accepted still renders", async () => {
    const { ids, headed, run } = await harness({ dub: false, sceneImage: { deletedAt: new Date() } });
    const input = await run();
    expect(input.assets.visuals.map(visual => visual.id)).toEqual([ids.image]);
    expect(headed).toEqual(["assets/scene.png"]);
  });

  test.each([
    ["a dub of another revision", { editorRevision: 5 }],
    ["a dub that is not complete", { status: "processing" }],
    ["a dub without audio", { audioArtifactId: null }],
  ])("%s does not render", async (_name, dubOverrides) => {
    const { run } = await harness({ dub: true, dubOverrides });
    await expect(run()).rejects.toThrow("render_input_invalid");
  });
});

describe("the render capsule's layout evidence", () => {
  const projectId = crypto.randomUUID();
  /** Three distinct measured envelopes over one window: A frozen with the export, B on the live clip, C from the preparation. */
  const envelopes = async (range?: { startSec: number; endSec: number }, sourceIdentity?: string) => {
    const { document } = await harness({ dub: false, projectId });
    const identity = sourceIdentity ?? compositionAssetRef("source", projectId);
    const make = (cx: number, over?: { startSec: number; endSec: number }) => layoutEvidenceFixture({ sourceIdentity: identity, document, ...(over ? { range: over } : {}),
      scenes: [{ startSec: over?.startSec ?? document.clipStartSec, endSec: over?.endSec ?? document.clipEndSec, subjects: [{ cx }] }] });
    return { A: make(0.25, range), B: make(0.5), C: make(0.75), document };
  };
  const render = async (layout: { frozen: unknown; live: unknown; prepared: unknown }) => harness({ dub: false, projectId, layout });

  test("an export renders with the evidence frozen with it: A survives the snapshot and an encode/decode round trip; B and C are untouched", async () => {
    const { A, B, C } = await envelopes();
    expect(A).not.toEqual(C);
    const { preparation, run } = await render({ frozen: A, live: B, prepared: C });
    const input = await run();
    expect(input.prepared.layout).toEqual(A);
    expect(input.prepared.result.layout).toEqual(C);
    expect(input.preparation.bindingHash).toBe(preparation.bindingHash);
    const encoded = await encodeRenderExecutionInput(input);
    const decoded = await decodeRenderExecutionInput(encoded.bytes, { storageKey: "x", etag: '"x"', byteLength: encoded.byteLength, sha256: encoded.sha256 });
    expect(decoded.prepared.layout).toEqual(A);
    expect(decoded.prepared.result.layout).toEqual(C);
    expect(B).toEqual((await envelopes()).B);
  });

  test("partial coverage, another source, a typed failure or no frozen evidence fall back to the preparation's", async () => {
    const { A, B, C, document } = await envelopes();
    const narrow = (await envelopes({ startSec: document.clipStartSec, endSec: document.clipStartSec + 1 })).A;
    const foreign = (await envelopes(undefined, "source:another")).A;
    const failure = { version: A.version, engine: A.engine, sourceIdentity: A.sourceIdentity, analyzedAtISO: A.analyzedAtISO, state: "failed", reason: "analysis_unavailable" };
    for (const frozen of [narrow, foreign, failure, null, "garbage"]) {
      const input = await (await render({ frozen, live: B, prepared: C })).run();
      expect(input.prepared.layout).toEqual(C);
    }
  });

  test("the effective window decides: evidence covering the raw trim but not the sentence-expanded window falls back to the preparation's, in the capsule", async () => {
    const sentence = { index: 0, speaker: 0, speakerLabel: "A", startSec: 5, endSec: 20, text: "a long first sentence here", confidence: null,
      words: ["a", "long", "first", "sentence", "here"].map((word, i) => ({ word, startSec: 5 + i * 3, endSec: 5 + (i + 1) * 3, confidence: null })) };
    const documentOver = { clipStartSec: 12, clipEndSec: 19, transcriptSlice: [sentence] };
    const timing = resolveClipRenderTiming({ llmModel: "fixture", utterances: [sentence] as never, startSec: 12, endSec: 19 });
    // Sentence expansion moves the render's start before the raw trim.
    expect(timing.startSec).toBeLessThan(12);
    const identity = compositionAssetRef("source", projectId);
    const { document } = await harness({ dub: false, projectId, documentOver });
    const evidence = (startSec: number, endSec: number, cx: number) => layoutEvidenceFixture({ sourceIdentity: identity, document, range: { startSec, endSec }, scenes: [{ startSec, endSec, subjects: [{ cx }] }] });
    const C = evidence(0, 20, 0.75);
    // A (frozen) covers the raw trim exactly but not the expanded start; the preparation's C is the fallback.
    const narrow = evidence(12, 19, 0.25), wide = evidence(timing.startSec, timing.endSec, 0.25);
    const choose = async (frozen: unknown) => (await (await harness({ dub: false, projectId, documentOver, layout: { frozen, live: null, prepared: C } })).run()).prepared.layout;
    expect(await choose(narrow)).toEqual(C);
    expect(await choose(wide)).toEqual(wide);
  });
});
