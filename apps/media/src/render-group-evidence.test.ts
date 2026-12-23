import { afterEach, expect, setSystemTime, test } from "bun:test";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ffmpegEncodeProgress } from "./ffmpeg-progress";
import { compositionAssetRef, layoutEvidenceFixture } from "@narriflow/composition-plan";
import { clipPreparationBinding } from "@narriflow/services/clip-preparation-input";
import { clipPreparationEngineHash } from "@narriflow/services/clip-preparation-policy";
import { parseClipLayoutEvidence } from "@narriflow/validators";
import { renderExecutionInputSchema } from "@narriflow/validators/render-execution";
import documents from "./__fixtures__/render-golden/documents.json";
import { renderGroup as runRenderGroup } from "./render-group";
import { renderControlPorts } from "./render-group-cli";

/** The renderer's frozen clip view, captured where `renderGroup` hands it to the render attempt. */
let captured: { state: { getFrozenRenderingStateForWorkSet(projectId: string, runId: string, ids: string[]): Promise<{ pendingRenders: Array<{ clip: { layoutEvidence: unknown } }> }> } } | null = null;
/** The renderer adapters and the execution context `renderGroup` hands the attempt. */
type WorkerExecute = (request: { command: string; args: string[]; signal: AbortSignal; deadlineMs: number; onStdout?(chunk: Buffer): void }) => Promise<unknown>;
let adapters: { workerProcess: { execute: WorkerExecute } } | null = null;
let context: { reportProgress(percent: number): Promise<void> } | null = null;
const createAttempt = ((options: { ports: typeof captured; adapters: typeof adapters }) => {
  captured = options.ports; adapters = options.adapters;
  return { execute: async (_attempt: unknown, value: typeof context) => { context = value; return {}; } };
}) as unknown as NonNullable<Parameters<typeof runRenderGroup>[0]["createAttempt"]>;
const renderGroup = (options: Parameters<typeof runRenderGroup>[0]) => runRenderGroup({ ...options, createAttempt });
afterEach(() => { setSystemTime(); });

async function fixtureInput() {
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
  const input = renderExecutionInputSchema.parse({ version: 1, kind: "render_group", watermark: true, deliverable: "video", groupId: id(), workflowRunId: id(), workSetGeneration: id(), preparation,
    edit: { editorRevision: 4, wholeSource: true, llmModel: "edit-model", document },
    prepared: { result: { version: 1, preparationId: raw.preparationId, bindingHash: preparation.bindingHash,
      preview: { artifactId: id(), startSec: 0, durationSec: 8 }, peaks: { state: "unavailable", reason: "no_audio" }, layout: C }, layout: A },
    workspace: { id: id(), ownerUserId: id(), pricingTier: "free" }, captionLanguage: null, brandSnapshot: null, dub: null,
    clip: { index: 0, title: null },
    variants: [{ renderId, aspectRatio: "ratio_9_16", resolution: "720p", exportVariantId: id(), export: { id: id(), watermark: true } }],
    assets: { visuals: [], fonts: [], audio: [], logo: null } });
  return { input, renderId, projectId, A, C, document };
}

test("the render composition input receives the capsule's selected evidence (A), not the preparation's (C)", async () => {
  const { input, renderId, projectId, A, C, document } = await fixtureInput();
  await renderGroup({ input, attemptToken: crypto.randomUUID(), work: "/tmp/unused", signal: new AbortController().signal,
    ports: { request: async () => ({}), progress: async () => {}, sourceUrl: name => `https://assets.example/${name}`, renderIds: [renderId] } });
  const frozen = await captured!.state.getFrozenRenderingStateForWorkSet(projectId, input.workflowRunId, [renderId]);
  // The attempt parses the clip's evidence exactly like this before composing.
  const received = parseClipLayoutEvidence(frozen.pendingRenders[0]!.clip.layoutEvidence);
  expect(received).toEqual(A);
  expect(received).not.toEqual(C);
  // The renderer reads the frozen edit, not the preparation (which names no document), and no proxy.
  const clip = frozen.pendingRenders[0]!.clip as unknown as Record<string, unknown>;
  expect(clip).toMatchObject({ editorRevision: 4, wholeSource: true, llmModel: "edit-model", previewStorageKey: null, startSec: document.clipStartSec, endSec: document.clipEndSec });
});

test("an encode's split progress stdout reaches the bridge through the renderer's own adapter and reporter", async () => {
  const { input, renderId } = await fixtureInput();
  const bodies: unknown[] = [];
  const bridge = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async request => { bodies.push([new URL(request.url).pathname, await request.json()]); return Response.json({}); } });
  const work = await mkdtemp(join(tmpdir(), "render-progress-"));
  try {
    let clock = Date.parse("2026-01-01T00:00:00Z");
    setSystemTime(new Date(clock));
    const signal = new AbortController().signal, control = renderControlPorts(new URL(`http://127.0.0.1:${bridge.port}/bridge`), signal);
    await renderGroup({ input, attemptToken: crypto.randomUUID(), work, signal,
      ports: { request: async () => ({}), progress: control.progress, sourceUrl: name => `https://assets.example/${name}`, renderIds: [renderId] } });
    // A stand-in encoder writes FFmpeg's progress lines, one split across writes.
    const encoder = join(work, "encoder.sh");
    await writeFile(encoder, "#!/bin/sh\nprintf 'frame=1\\nout_time_us=30'\nsleep 0.2\nprintf '00000\\nprogress=continue\\n'\nsleep 0.2\nprintf 'out_time_us=7000000\\nprogress=end\\n'\n");
    await chmod(encoder, 0o755);
    const progress = ffmpegEncodeProgress({ index: 0, count: 1, durationSec: 10 }, percent => { void context!.reportProgress(percent); });
    await adapters!.workerProcess.execute({ command: encoder, args: progress.args([]), signal, deadlineMs: 10_000,
      // Six seconds pass between writes, so each rise is due.
      onStdout: chunk => { clock += 6_000; setSystemTime(new Date(clock)); progress.onStdout(chunk); } });
    for (let i = 0; i < 50 && bodies.length < 2; i++) await Bun.sleep(10);
    expect(bodies).toEqual([["/bridge/progress", { progress: 24 }], ["/bridge/progress", { progress: 56 }]]);
    control.close();
  } finally { bridge.stop(true); await rm(work, { recursive: true, force: true }); }
});

test("a request cut off by the render's own time limit reports that limit, not a lost attempt", async () => {
  const { input, renderId } = await fixtureInput();
  const controller = new AbortController(), limit = Object.assign(new Error("Render deadline exceeded"), { code: "render_deadline_exceeded" });
  // The bridge never answers; only the signal ends the request.
  const bridge = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Promise<Response>(() => undefined) });
  try {
    const control = renderControlPorts(new URL(`http://127.0.0.1:${bridge.port}/bridge`), controller.signal);
    await renderGroup({ input, attemptToken: crypto.randomUUID(), work: "/tmp/unused", signal: controller.signal,
      ports: { request: control.request, progress: control.progress, sourceUrl: name => `https://assets.example/${name}`, renderIds: [renderId] } });
    const clip = (captured as unknown as { clip: { failClipRenderVariant(attempt: unknown, id: string, code: string): Promise<void> } }).clip;
    const pending = clip.failClipRenderVariant(null, renderId, "ffmpeg_render_failed").then(() => null, (error: unknown) => error);
    await Bun.sleep(50);
    controller.abort(limit);
    expect(await pending).toBe(limit);
  } finally { bridge.stop(true); }
});

test("a package uploads only a ZIP under its own key, and a video only an MP4", async () => {
  type Frozen = { state: { getFrozenRenderingStateForWorkSet(projectId: string, runId: string, ids: string[]): Promise<{ deliverable: string; packageTitle: string | null }> };
    storage: { putFileFromPath(file: { key: string; filePath: string; contentType: string }): Promise<{ fileName: string }> } };
  for (const [deliverable, own, other, extension] of [["editor_package", "application/zip", "video/mp4", "zip"], ["video", "video/mp4", "application/zip", "mp4"]] as const) {
    const { input: base, renderId, projectId } = await fixtureInput();
    const title = deliverable === "editor_package" ? "Big idea" : null;
    const [variant] = base.variants, attemptToken = crypto.randomUUID();
    const input = renderExecutionInputSchema.parse({ ...base, deliverable, clip: { index: 0, title }, watermark: false, variants: [{ ...variant!, resolution: "1080p", export: { ...variant!.export!, watermark: false } }] });
    const uploads: unknown[] = [];
    await renderGroup({ input, attemptToken, work: "/tmp/unused", signal: new AbortController().signal,
      ports: { request: async (command) => { uploads.push(command); return {}; }, progress: async () => {}, sourceUrl: name => `https://assets.example/${name}`, renderIds: [renderId] } });
    const ports = captured as unknown as Frozen;
    expect(await ports.state.getFrozenRenderingStateForWorkSet(projectId, input.workflowRunId, [renderId])).toMatchObject({ deliverable, packageTitle: title });
    const key = `projects/${projectId}/exports/${variant!.export!.id}/${variant!.exportVariantId}-9x16-${attemptToken}.${extension}`;
    const put = (contentType: string) => ports.storage.putFileFromPath({ key, filePath: "/tmp/file", contentType });
    expect(await put(other).then(() => null, () => "refused")).toBe("refused");
    expect(uploads).toEqual([]);
    expect(await put(own)).toMatchObject({ fileName: key.split("/").at(-1)! });
    expect(uploads).toMatchObject([{ operation: "upload", renderId, path: "/tmp/file" }]);
  }
});
