import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { clipPreparationEngineHash } from "@narriflow/services/clip-preparation-policy";
import { clipPreparationBinding } from "@narriflow/services/clip-preparation-input";
import { preparationNeed, preparationWindow } from "@narriflow/services/clip-preparation-window";
import { editorDocumentSchema } from "@narriflow/validators";
import { clipPreparationInputFields, clipPreparationInputSchema, clipPreparationResultSchema } from "@narriflow/validators/clip-preparation";
import { isClipPreviewPeaks } from "@narriflow/validators/clip-preview-peaks";
import documents from "./__fixtures__/render-golden/documents.json";
import { prepareClip } from "./prepare-clip";
import { parseRenderConfig } from "./render-config";
import { productionWorkerProcessModule as worker } from "./worker-process";

/** The padded window a group of this document would be prepared over. */
const windowOf = (document: unknown, llmModel: string, durationSec: number) => preparationWindow(preparationNeed(editorDocumentSchema.parse(document), llmModel), durationSec);

test("native preparation produces a validated preview, peaks and layout evidence through the existing media engine", async () => {
  await worker.withScratchDirectory("preparation-native-", async work => {
    const signal = new AbortController().signal, sourcePath = join(work, "original.mp4");
    await worker.execute({ command: "ffmpeg", args: ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=4", "-f", "lavfi", "-i", "sine=f=330:sample_rate=48000:d=4", "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", "-shortest", sourcePath], signal, deadlineMs: 20000 });
    const probe = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 20000 });
    const raw = { version: 2 as const, kind: "prepare_clip" as const, preparationId: "02fd9a96-e78d-455f-a676-3b3909a1589a", projectId: "36b818df-487f-4429-ab59-53be156ab532", clipId: "0e282bd8-a3b4-4422-bafb-ae4f68d59ac6", sourceRevision: 1,
      toolchainFingerprint: "a".repeat(64), engineHash: await clipPreparationEngineHash("a".repeat(64)), source: { storageKey: "execution/1/original", etag: '"source"', byteLength: (await stat(sourcePath)).size, sha256: createHash("sha256").update(await readFile(sourcePath)).digest("hex") },
      sourceProbe: probe.sourceProbe, window: windowOf(documents.cases["solo-auto-vertical"].document, "fixture", probe.sourceProbe.durationSec), speech: [], audiogramColor: null };
    const decoded = clipPreparationInputFields.omit({ bindingHash: true }).parse(raw);
    const input = clipPreparationInputSchema.parse({ ...decoded, bindingHash: await clipPreparationBinding(decoded) });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => {
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("Range") ?? "");
      const start = range ? Number(range[1]) : 0, end = range?.[2] ? Number(range[2]) : raw.source.byteLength-1;
      return new Response(Bun.file(sourcePath).slice(start,end+1), { status: range ? 206 : 200,
        headers: { "Content-Length": String(end-start+1), "Accept-Ranges": "bytes", ETag: '"source"', ...(range ? { "Content-Range": `bytes ${start}-${end}/${raw.source.byteLength}` } : {}) } });
    } });
    try {
    const overrides = { WORKER_CLIP_PREVIEW_MAX_HEIGHT: "64", WORKER_CLIP_PREVIEW_PEAKS_PER_SEC: "1" };
    const previous = Object.fromEntries(Object.keys(overrides).map(name => [name, process.env[name]]));
    Object.assign(process.env, overrides);
    try {
    const calls = { multi: 0, pip: 0 };
    const output = await prepareClip({ input, sourcePath: `http://127.0.0.1:${server.port}/original`, work, previewArtifactId: "1926d146-807b-4e55-8ef6-0ac87f95bea2", peaksArtifactId: "2cb10336-094a-424e-81ce-e967550d8b99", workerProcess: worker, config: parseRenderConfig({}), signal,
      detectors: { detectMultiFacePath: async () => { calls.multi++; return { samples: [] }; }, detectPipPath: async () => { calls.pip++; return { movingPxFrac: 0, insufficientSamples: false, candidates: [] }; } } });
    expect((await stat(output.previewPath)).size).toBeGreaterThan(1000);
    expect(Object.keys(output.phaseMs).sort()).toEqual(["multiFaces", "peaks", "pip", "preview", "probe"]);
    expect(Object.values(output.phaseMs).every(value => Number.isInteger(value) && value >= 0)).toBe(true);
    expect(output.peaksPath).not.toBeNull();
    expect(isClipPreviewPeaks(JSON.parse(await readFile(output.peaksPath!, "utf8")))).toBe(true);
    const result = clipPreparationResultSchema.parse(JSON.parse(await readFile(output.layoutPath, "utf8")));
    expect(result).toMatchObject({ preparationId: input.preparationId, bindingHash: input.bindingHash, peaks: { state: "ready" } });
    // No faces were detected, so detection cannot speak for the clip.
    expect(result.layout).toMatchObject({ engine: "scene-evidence-v3", state: "failed", reason: "detection_unavailable" });
    expect((await worker.inspectMedia({ sourcePath: output.previewPath, signal, deadlineMs: 10000 })).height).toBe(540);
    expect(JSON.parse(await readFile(output.peaksPath!, "utf8")).peaksPerSec).toBe(20);
    const foreign = { ...input, engineHash: "f".repeat(64) };
    foreign.bindingHash = await clipPreparationBinding(foreign);
    await expect(prepareClip({ input: foreign, sourcePath: "/missing-source", work, previewArtifactId: result.preview.artifactId,
      peaksArtifactId: "2cb10336-094a-424e-81ce-e967550d8b99", workerProcess: worker, config: parseRenderConfig({}), signal })).rejects.toThrow("clip_preparation_engine_invalid");
    expect(calls).toEqual({ multi: 1, pip: 1 });
    } finally { for (const [name,value] of Object.entries(previous)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } }
    } finally { server.stop(true); }
  });
}, 30000);

test("native preparation normalizes a valid VFR preview without moving its source window or audio clock", async () => {
  await worker.withScratchDirectory("preparation-vfr-", async work => {
    const signal = new AbortController().signal, piece = join(work, "piece.mp4"), sourcePath = join(work, "original.mp4");
    await worker.execute({ command: "ffmpeg", args: ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=4", "-f", "lavfi", "-i", "sine=f=330:sample_rate=48000:d=4", "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", "-shortest", piece], signal, deadlineMs: 20000 });
    await worker.execute({ command: "ffmpeg", args: ["-nostdin", "-v", "error", "-y", "-stream_loop", "8", "-i", piece, "-t", "30", "-c", "copy", "-movflags", "+faststart", sourcePath], signal, deadlineMs: 20000 });
    const probe = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 20000 });
    expect(probe.facts?.videos[0]?.avgFrameRate).not.toEqual({ numerator: 30, denominator: 1 });
    const document = structuredClone(documents.cases["solo-auto-vertical"].document);
    document.clipStartSec = 10; document.clipEndSec = 20;
    for (const utterance of document.transcriptSlice) {
      utterance.startSec += 10; utterance.endSec += 10;
      for (const word of utterance.words ?? []) { word.startSec += 10; word.endSec += 10; }
    }
    const byteLength = (await stat(sourcePath)).size, sha256 = createHash("sha256").update(await readFile(sourcePath)).digest("hex");
    const inputFor = async (candidate: typeof document, speech: unknown[] = []) => {
      const raw = clipPreparationInputFields.omit({ bindingHash: true }).parse({ version: 2, kind: "prepare_clip",
        preparationId: "02fd9a96-e78d-455f-a676-3b3909a1589a", projectId: "36b818df-487f-4429-ab59-53be156ab532", clipId: "0e282bd8-a3b4-4422-bafb-ae4f68d59ac6",
        sourceRevision: 1, toolchainFingerprint: "a".repeat(64), engineHash: await clipPreparationEngineHash("a".repeat(64)),
        source: { storageKey: "execution/1/original", etag: '"source"', byteLength, sha256 }, sourceProbe: probe.sourceProbe,
        window: windowOf(candidate, "caption-only", probe.sourceProbe.durationSec), speech, audiogramColor: null });
      return clipPreparationInputSchema.parse({ ...raw, bindingHash: await clipPreparationBinding(raw) });
    };
    const input = await inputFor(document), raw = { source: { byteLength } };
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => {
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("Range") ?? "");
      const start = range ? Number(range[1]) : 0, end = range?.[2] ? Number(range[2]) : raw.source.byteLength-1;
      return new Response(Bun.file(sourcePath).slice(start,end+1), { status: range ? 206 : 200,
        headers: { "Content-Length": String(end-start+1), "Accept-Ranges": "bytes", ETag: '"source"', ...(range ? { "Content-Range": `bytes ${start}-${end}/${raw.source.byteLength}` } : {}) } });
    } });
    // One person on screen for the whole padded window (6..24 s of the source).
    const seenFaces = { detectMultiFacePath: async () => ({ samples: Array.from({ length: 72 }, (_, index) => ({ t: index * 0.25, faces: [{ cx: 0.5, cy: 0.4, w: 0.1, h: 0.2, score: 0.95 }], seams: [] })) }),
      detectPipPath: async () => ({ movingPxFrac: 0, insufficientSamples: false, candidates: [] }) };
    try {
      const output = await prepareClip({ input, sourcePath: `http://127.0.0.1:${server.port}/original`, work,
        previewArtifactId: "1926d146-807b-4e55-8ef6-0ac87f95bea2", peaksArtifactId: "2cb10336-094a-424e-81ce-e967550d8b99",
        workerProcess: worker, config: parseRenderConfig({}), signal,
        detectors: seenFaces });
      const preview = await worker.inspectMedia({ sourcePath: output.previewPath, signal, analyzeVideoClock: false, deadlineMs: 10000 });
      expect(output.result.preview).toMatchObject({ startSec: 6, durationSec: 18 });
      expect(preview.facts?.videos[0]).toMatchObject({ frameCount: 540, startTimeSec: 0, durationSec: 18,
        avgFrameRate: { numerator: 30, denominator: 1 }, rFrameRate: { numerator: 30, denominator: 1 } });
      expect(preview.facts?.audios[0]).toMatchObject({ startTimeSec: 0, durationSec: 18, sampleRate: 48000, channels: 1 });
      expect(JSON.parse(await readFile(output.peaksPath!, "utf8"))).toMatchObject({ startSec: 6, durationSec: 18, peaksPerSec: 20 });
      // Layout evidence is source-time over the whole padded window: cuts inside the clip never change it.
      expect(output.result.layout).toMatchObject({ engine: "scene-evidence-v3", rangeStartSec: 6, rangeEndSec: 24 });
      const cut = structuredClone(document);
      cut.deletedRanges = [{ startSec: 12, endSec: 13 }];
      const cutInput = await inputFor(cut);
      await mkdir(join(work, "cut"));
      const second = await prepareClip({ input: cutInput, sourcePath: `http://127.0.0.1:${server.port}/original`, work: join(work, "cut"),
        previewArtifactId: "1926d146-807b-4e55-8ef6-0ac87f95bea2", peaksArtifactId: "2cb10336-094a-424e-81ce-e967550d8b99",
        workerProcess: worker, config: parseRenderConfig({}), signal, detectors: seenFaces });
      // The key names no document: a cut inside the same window is the same preparation.
      expect(cutInput.bindingHash).toBe(input.bindingHash);
      const sameEnvelope = (value: unknown) => ({ ...(value as object), analyzedAtISO: "" });
      expect(sameEnvelope(second.result.layout)).toEqual(sameEnvelope(output.result.layout));
      // Speech shares read the source transcript over the whole padded window (6..24 s),
      // never the clip's caption slice (10..20 s): speakers in both paddings count.
      const said = (speakerLabel: string, index: number, startSec: number, endSec: number) => ({ index, speaker: index, speakerLabel, startSec, endSec, text: "w", confidence: 1,
        words: [{ word: "w", startSec, endSec, confidence: 1 }] });
      const talking = (t: number) => t >= 4 && t < 14; // A speaks 10..20 s of the source
      const twoPeople = { ...seenFaces, detectMultiFacePath: async () => ({ samples: Array.from({ length: 72 }, (_, index) => {
        const t = index * 0.25;
        return { t, faces: [{ cx: 0.3, cy: 0.4, w: 0.225, h: 0.3, score: 0.99, m: talking(t) ? 0.08 : 0.02, fm: 0.03 }, { cx: 0.75, cy: 0.4, w: 0.113, h: 0.15, score: 0.99, m: talking(t) ? 0.02 : 0.08, fm: 0.03 }], seams: [] };
      }) }) };
      const sharesFor = async (name: string, speech: unknown[]) => {
        await mkdir(join(work, name));
        const prepared = await prepareClip({ input: await inputFor(document, speech), sourcePath: `http://127.0.0.1:${server.port}/original`, work: join(work, name),
          previewArtifactId: "1926d146-807b-4e55-8ef6-0ac87f95bea2", peaksArtifactId: "2cb10336-094a-424e-81ce-e967550d8b99",
          workerProcess: worker, config: parseRenderConfig({}), signal, detectors: twoPeople });
        return (prepared.result.layout as { scenes: { subjects: { speechShare: number | null }[] }[] }).scenes[0]!.subjects.map(subject => subject.speechShare);
      };
      const wholeRange = await sharesFor("speech", [said("B", 0, 6, 10), said("A", 1, 10, 20), said("B", 2, 20, 24)]);
      expect(wholeRange[0]).toBeCloseTo(10 / 18, 6);
      expect(wholeRange[1]).toBeCloseTo(8 / 18, 6);
      // The document still carries a caption transcript in the clip window; preparation ignores it.
      expect(document.transcriptSlice.length).toBeGreaterThan(0);
      expect(await sharesFor("no-speech", [])).toEqual([null, null]);
      // Policy v2 did not normalize previews. Its sealed evidence must not alias.
      expect(input.engineHash).not.toBe("05ad624c5ba46244452cae48a7aaf95b7ca53883c74a5ef4a9fa9779017c3bda");
    } finally { server.stop(true); }
  });
}, 30000);

test("a source with a short audio stream, an early video end or an audio hole still prepares, and its encode deadline scales with the work", async () => {
  await worker.withScratchDirectory("preparation-imperfect-", async work => {
    const signal = new AbortController().signal, deadlines: number[] = [], stdoutCaps: unknown[] = [];
    const counted = { ...worker, inspectMedia: worker.inspectMedia.bind(worker), withScratchDirectory: worker.withScratchDirectory.bind(worker),
      execute: async (request: Parameters<typeof worker.execute>[0]) => { if (request.args.includes("libx264")) { deadlines.push(request.deadlineMs); stdoutCaps.push(request.captureStdout && request.maxStdoutBytes); } return worker.execute(request); } };
    const sources: Array<[string, string[]]> = [["short", ["-f", "lavfi", "-i", "testsrc2=s=320x180:r=60:d=4", "-f", "lavfi", "-i", "sine=sample_rate=48000:d=3.94"]],
      ["early", ["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=3", "-f", "lavfi", "-i", "sine=sample_rate=48000:d=4"]],
      ["hole", ["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=4", "-f", "lavfi", "-i", "sine=sample_rate=48000:d=4", "-af", "aselect='not(between(t,2,2.5))'"]],
      ["cut", ["-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=2[out0];testsrc2=s=320x180:r=30:d=2[out1]", "-f", "lavfi", "-i", "sine=sample_rate=48000:d=4", "-filter_complex", "[0:v:0][0:v:1]concat=n=2:v=1:a=0"]]];
    const onePerson = Array.from({ length: 16 }, (_, index) => ({ t: index * 0.25, faces: [{ cx: index < 8 ? 0.3 : 0.7, cy: 0.4, w: 0.1, h: 0.2, score: 0.95 }], seams: [] }));
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => {
      const file = Bun.file(join(work, new URL(request.url).pathname.slice(1))), range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.get("Range") ?? "");
      const start = range ? Number(range[1]) : 0, end = range?.[2] ? Number(range[2]) : file.size-1;
      return new Response(file.slice(start,end+1), { status: range ? 206 : 200,
        headers: { "Content-Length": String(end-start+1), "Accept-Ranges": "bytes", ...(range ? { "Content-Range": `bytes ${start}-${end}/${file.size}` } : {}) } });
    } });
    try {
      for (const [name, args] of sources) {
        const sourcePath = join(work, `${name}.mp4`), directory = join(work, name);
        await mkdir(directory);
        await worker.execute({ command: "ffmpeg", args: ["-nostdin", "-v", "error", "-y", ...args, "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p", "-c:a", "aac", sourcePath], signal, deadlineMs: 20000 });
        const probe = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 20000 });
        const raw = clipPreparationInputFields.omit({ bindingHash: true }).parse({ version: 2, kind: "prepare_clip", preparationId: "02fd9a96-e78d-455f-a676-3b3909a1589a", projectId: "36b818df-487f-4429-ab59-53be156ab532", clipId: "0e282bd8-a3b4-4422-bafb-ae4f68d59ac6",
          sourceRevision: 1, toolchainFingerprint: "a".repeat(64), engineHash: await clipPreparationEngineHash("a".repeat(64)),
          source: { storageKey: "execution/1/original", etag: '"source"', byteLength: (await stat(sourcePath)).size, sha256: createHash("sha256").update(await readFile(sourcePath)).digest("hex") },
          sourceProbe: probe.sourceProbe, window: windowOf(documents.cases["solo-auto-vertical"].document, "fixture", probe.sourceProbe.durationSec), speech: [], audiogramColor: null });
        const output = await prepareClip({ input: clipPreparationInputSchema.parse({ ...raw, bindingHash: await clipPreparationBinding(raw) }), sourcePath: `http://127.0.0.1:${server.port}/${name}.mp4`, work: directory,
          previewArtifactId: "1926d146-807b-4e55-8ef6-0ac87f95bea2", peaksArtifactId: "2cb10336-094a-424e-81ce-e967550d8b99", workerProcess: counted, config: parseRenderConfig({ WORKER_RENDER_DEADLINE_FACTOR: "100" }), signal,
          detectors: { detectMultiFacePath: async () => ({ samples: name === "cut" ? onePerson : [] }), detectPipPath: async () => ({ movingPxFrac: 0, insufficientSamples: false, candidates: [] }) } });
        expect((await stat(output.previewPath)).size).toBeGreaterThan(1000);
        // The camera cut read while the preview was made splits the layout, halfway between the two frames beside it.
        if (name === "cut") expect((output.result.layout as { scenes: { startSec: number }[] }).scenes.map(scene => scene.startSec)).toEqual([0, expect.closeTo(2 - 0.5 / 30, 3)]);
        expect(output.result.preview.durationSec).toBe(4);
      }
      // renderEncodeDeadlineMs: 4 s of source x factor 100, over the 300 s floor.
      expect(deadlines).toEqual([400_000, 400_000, 400_000, 400_000]);
      expect(stdoutCaps).toEqual(Array(4).fill(64 * 1024 * 1024));
    } finally { server.stop(true); }
  });
}, 60000);
