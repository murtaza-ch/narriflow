import { expect, mock, test } from "bun:test";
import { compositionAssetRef, layoutEvidenceFixture } from "@narriflow/composition-plan";
import { clipPreparationBinding } from "@narriflow/services/clip-preparation-input";
import { clipPreparationEngineHash } from "@narriflow/services/clip-preparation-policy";
import { parseClipLayoutEvidence } from "@narriflow/validators";
import { renderExecutionInputSchema } from "@narriflow/validators/render-execution";
import documents from "./__fixtures__/render-golden/documents.json";

/** The renderer's frozen clip view, captured where `renderGroup` hands it to the render attempt. */
let captured: { state: { getFrozenRenderingStateForWorkSet(projectId: string, runId: string, ids: string[]): Promise<{ pendingRenders: Array<{ clip: { layoutEvidence: unknown } }> }> } } | null = null;
mock.module("./tasks/clip-render-attempt-runtime", () => ({
  createClipRenderAttempt: (options: { ports: typeof captured }) => { captured = options.ports; return { execute: async () => ({}) }; },
}));
const { renderGroup } = await import("./render-group");

test("the render composition input receives the capsule's selected evidence (A), not the preparation's (C)", async () => {
  const id = () => crypto.randomUUID(), object = { storageKey: "execution/source", etag: '"frozen"', byteLength: 100, sha256: "a".repeat(64) };
  const document = documents.cases["solo-auto-vertical"].document as unknown as Parameters<typeof layoutEvidenceFixture>[0]["document"];
  const projectId = id(), sourceIdentity = compositionAssetRef("source", projectId);
  const make = (cx: number) => layoutEvidenceFixture({ sourceIdentity, document, scenes: [{ startSec: document.clipStartSec, endSec: document.clipEndSec, subjects: [{ cx }] }] });
  const A = make(0.25), C = make(0.75);
  const raw = { version: 2 as const, kind: "prepare_clip" as const, preparationId: id(), projectId, clipId: id(), sourceRevision: 1,
    toolchainFingerprint: "b".repeat(64), engineHash: await clipPreparationEngineHash("b".repeat(64)), source: object,
    sourceProbe: { durationSec: 20, video: null, audio: null, facts: { format: { name: "fixture", startTimeSec: 0, durationSec: 20, sizeBytes: 100, bitRate: null }, attachedPictureCount: 0, videos: [], audios: [] } },
    window: { startMs: 0, endMs: 20_000 }, speech: [], audiogramColor: "#ffffff" };
  const preparation = { ...raw, bindingHash: await clipPreparationBinding(raw) };
  const renderId = id();
  const input = renderExecutionInputSchema.parse({ version: 1, kind: "render_group", watermark: true, groupId: id(), workflowRunId: id(), workSetGeneration: id(), preparation,
    edit: { editorRevision: 4, wholeSource: true, llmModel: "edit-model", document },
    prepared: { result: { version: 1, preparationId: raw.preparationId, bindingHash: preparation.bindingHash,
      preview: { artifactId: id(), startSec: 0, durationSec: 8 }, peaks: { state: "unavailable", reason: "no_audio" }, layout: C }, layout: A },
    workspace: { id: id(), ownerUserId: id(), pricingTier: "free" }, captionLanguage: null, brandSnapshot: null, dub: null,
    clip: { index: 0, title: null, hookText: "frozen", category: "hook", brollCues: null },
    variants: [{ renderId, aspectRatio: "ratio_9_16", resolution: "720p", exportVariantId: id(), export: { id: id(), watermark: true } }],
    assets: { visuals: [], fonts: [], audio: [], logo: null }, autoBroll: { configured: false, request: null, resolved: [] } });
  await renderGroup({ input, attemptToken: id(), work: "/tmp/unused", signal: new AbortController().signal,
    ports: { request: async () => ({}), sourceUrl: name => `https://assets.example/${name}`, renderIds: [renderId] } });
  const frozen = await captured!.state.getFrozenRenderingStateForWorkSet(projectId, input.workflowRunId, [renderId]);
  // The attempt parses the clip's evidence exactly like this before composing.
  const received = parseClipLayoutEvidence(frozen.pendingRenders[0]!.clip.layoutEvidence);
  expect(received).toEqual(A);
  expect(received).not.toEqual(C);
  // The renderer reads the frozen edit, not the preparation (which names no document), and no proxy.
  const clip = frozen.pendingRenders[0]!.clip as unknown as Record<string, unknown>;
  expect(clip).toMatchObject({ editorRevision: 4, wholeSource: true, llmModel: "edit-model", previewStorageKey: null, startSec: document.clipStartSec, endSec: document.clipEndSec });
});
