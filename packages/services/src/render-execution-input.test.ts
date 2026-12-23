import { expect, test } from "bun:test";
import documents from "../../../apps/media/src/__fixtures__/render-golden/documents.json";
import { clipPreparationBinding } from "./clip-preparation-input";
import { clipPreparationEngineHash } from "./clip-preparation-policy";
import { encodeRenderExecutionInput, decodeRenderExecutionInput } from "./render-execution-input";
import { renderExecutionInputSchema } from "@narriflow/validators/render-execution";

test("render capsule binds completed source observations, exact objects and frozen export members", async () => {
  const id = () => crypto.randomUUID(), object = { storageKey: "execution/source", etag: '"frozen"', byteLength: 100, sha256: "a".repeat(64) };
  const raw = { version: 2 as const, kind: "prepare_clip" as const, preparationId: id(), projectId: id(), clipId: id(), sourceRevision: 1,
    toolchainFingerprint: "b".repeat(64), engineHash: await clipPreparationEngineHash("b".repeat(64)), source: object,
    sourceProbe: { durationSec: 20, video: null, audio: null, facts: { format: { name: "fixture", startTimeSec: 0, durationSec: 20, sizeBytes: 100, bitRate: null }, attachedPictureCount: 0, videos: [], audios: [] } },
    window: { startMs: 0, endMs: 20_000 }, speech: [], audiogramColor: "#ffffff" };
  const preparation = { ...raw, bindingHash: await clipPreparationBinding(raw) };
  const input = renderExecutionInputSchema.parse({ version: 1, kind: "render_group", watermark: true, deliverable: "video", groupId: id(), workflowRunId: id(), workSetGeneration: id(), preparation,
    edit: { editorRevision: 4, wholeSource: false, llmModel: "fixture", document: documents.cases["solo-auto-vertical"].document },
    prepared: { result: { version: 1, preparationId: raw.preparationId, bindingHash: preparation.bindingHash,
      preview: { artifactId: id(), startSec: 0, durationSec: 8 }, peaks: { state: "unavailable", reason: "no_audio" }, layout: null }, layout: null },
    workspace: { id: id(), ownerUserId: id(), pricingTier: "free" }, captionLanguage: null, brandSnapshot: null, dub: null,
    clip: { index: 0, title: null },
    variants: [{ renderId: id(), aspectRatio: "ratio_9_16", resolution: "720p", exportVariantId: id(), export: { id: id(), watermark: true } }],
    assets: { visuals: [], fonts: [], audio: [], logo: null } });
  const encoded = await encodeRenderExecutionInput(input), reference = { ...object, byteLength: encoded.byteLength, sha256: encoded.sha256 };
  expect(await decodeRenderExecutionInput(encoded.bytes, reference)).toEqual(input);
  const reordered = Object.fromEntries(Object.entries(input).reverse()) as typeof input;
  expect((await encodeRenderExecutionInput(reordered)).sha256).toBe(encoded.sha256);
  await expect(encodeRenderExecutionInput({ ...input, prepared: { ...input.prepared, result: { ...input.prepared.result, bindingHash: "c".repeat(64) } } })).rejects.toThrow();
  await expect(decodeRenderExecutionInput(encoded.bytes, { ...reference, sha256: "c".repeat(64) })).rejects.toThrow("render_input_invalid");
  expect(renderExecutionInputSchema.safeParse({ ...input, variants: [...input.variants, input.variants[0]] }).success).toBe(false);

  // A dub's narration is one more frozen source: unique among the names, in the dub's caption language, on an export.
  const dub = { audio: { name: "dub_audio", object: { ...object, storageKey: "execution/dub" } }, language: "ur",
    segments: [[{ text: "ہیلو", spaceBefore: false, startSec: 0.2, endSec: 0.6 }, { text: "دنیا", spaceBefore: true, startSec: 0.6, endSec: 1 }]] };
  const withDub = { ...input, captionLanguage: "ur", dub };
  const encodedDub = await encodeRenderExecutionInput(withDub);
  expect(encodedDub.sha256).not.toBe(encoded.sha256);
  expect((await decodeRenderExecutionInput(encodedDub.bytes, { ...object, byteLength: encodedDub.byteLength, sha256: encodedDub.sha256 })).dub).toEqual(dub);
  expect(renderExecutionInputSchema.safeParse({ ...withDub, dub: { ...dub, audio: { ...dub.audio, name: "original" } } }).success).toBe(false);
  expect(renderExecutionInputSchema.safeParse({ ...withDub, captionLanguage: "en" }).success).toBe(false);
  expect(renderExecutionInputSchema.safeParse({ ...withDub, variants: [{ ...input.variants[0], exportVariantId: null, export: null }] }).success).toBe(false);
  expect(renderExecutionInputSchema.safeParse({ ...withDub, dub: { ...dub, audio: { ...dub.audio, object: { ...object, storageKey: "execution/dub", sha256: undefined, etag: "" } } } }).success).toBe(false);
  expect(renderExecutionInputSchema.safeParse({ ...withDub, dub: { ...dub, segments: [] } }).success).toBe(false);
  // The capsule carries the frozen edit and no preview object; the preparation names no document.
  expect(input.edit.document).toBeDefined();
  expect(renderExecutionInputSchema.safeParse({ ...input, prepared: { ...input.prepared, preview: object } }).success).toBe(false);
  const { edit: _edit, ...withoutEdit } = input;
  expect(renderExecutionInputSchema.safeParse(withoutEdit).success).toBe(false);
  expect(renderExecutionInputSchema.safeParse({ ...input, preparation: { ...input.preparation, document: input.edit.document } }).success).toBe(false);
  const { dub: _dub, ...withoutDub } = input;
  expect(renderExecutionInputSchema.safeParse(withoutDub).success).toBe(false);

  // A capsule always says what it delivers, and an Editor Package is one unmarked 1080p export with no dub.
  const { deliverable: _deliverable, ...withoutDeliverable } = input;
  expect(renderExecutionInputSchema.safeParse(withoutDeliverable).success).toBe(false);
  const variant = { ...input.variants[0]!, resolution: "1080p" as const, export: { id: id(), watermark: false } };
  const editorPackage = { ...input, watermark: false, deliverable: "editor_package" as const, clip: { index: 0, title: "Big idea" }, variants: [variant] };
  expect(renderExecutionInputSchema.safeParse(editorPackage).success).toBe(true);
  for (const change of [
    { watermark: true }, { captionLanguage: "ur", dub }, { variants: [{ ...variant, resolution: "720p" as const }] },
    { variants: [{ ...variant, export: { id: id(), watermark: true } }] }, { variants: [{ ...variant, exportVariantId: null, export: null }] },
    { variants: [variant, { ...variant, renderId: id(), aspectRatio: "ratio_1_1" as const }] },
    { clip: { index: 0, title: null } },
  ]) expect(renderExecutionInputSchema.safeParse({ ...editorPackage, ...change }).success).toBe(false);
  // A video never names its clip, so renaming the clip leaves its render input as it was.
  expect(renderExecutionInputSchema.safeParse({ ...input, clip: { index: 0, title: "Big idea" } }).success).toBe(false);
});
