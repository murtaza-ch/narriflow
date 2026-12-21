import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planClipComposition } from "@narriflow/composition-plan";
import { captionPresetSchema, editorDocumentSchema, studioEditsSchema } from "@narriflow/validators";
import { bindCompositionPlanAudioInputs, compileClipCompositionCommand, compileCompositionPlanAudioSchedule } from "./composition-ffmpeg-adapter";
import { buildClipCutPlan } from "./tasks/cut-plan";
import { compositionOutputExpectation, validateRenderOutput } from "./render-output-validation";
import { productionWorkerProcessModule as worker } from "./worker-process";

const signal = new AbortController().signal;
let directory: string;
let sourcePath: string;
const execute = (args: string[]) => worker.execute({ command: "ffmpeg", args: ["-v", "error", "-y", ...args], signal, deadlineMs: 10_000 });

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "narriflow-video-tail-"));
  sourcePath = join(directory, "source.mp4");
  await execute([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30000/1001:d=1.001",
    "-f", "lavfi", "-i", "sine=r=44100:d=1.07",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", sourcePath,
  ]);
});
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

async function render(options: { broll?: boolean; cut?: boolean; endSec?: number; truncated?: boolean } = {}) {
  const source = await worker.inspectMedia({ sourcePath, signal, deadlineMs: 5000 });
  const endSec = options.endSec ?? source.durationSec;
  const deletedRanges = options.cut ? [{ startSec: 0.2, endSec: 0.4 }] : [];
  const document = editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: endSec,
    captionPreset: captionPresetSchema.parse({ visible: false }), transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({}), brollUrl: null, deletedRanges,
  });
  const result = planClipComposition({
    document, source: { identity: "video-tail", kind: "video", width: 160, height: 90 },
    evidence: { layout: null },
    assets: { backgroundImage: { state: "missing" }, ...(options.broll ? { broll: { state: "available" as const, placements: [{ id: "cutaway", ref: "broll:cutaway", startSec: 0.1, endSec: 0.2 }] } } : {}) },
    targets: [{ id: "vertical", aspectRatio: "9:16", width: 90, height: 160 }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  const { plan } = result;
  const audio = bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(plan), {});
  const outputPath = join(directory, `${crypto.randomUUID()}.mp4`);
  let actualSourcePath = sourcePath;
  if (options.truncated) {
    actualSourcePath = join(directory, "truncated.mp4");
    await execute(["-i", sourcePath, "-t", "0.5", "-c", "copy", actualSourcePath]);
  }
  const args = compileClipCompositionCommand({
    sourcePath: actualSourcePath, outputPath, startSec: 0, endSec, source, plan, targetId: "vertical", audio,
    cutPlan: buildClipCutPlan(deletedRanges, { startSec: 0, endSec }),
    encoder: { preset: "veryfast", crf: "23" },
    assets: { subtitlePath: null, ...(options.broll ? { broll: { "broll:cutaway": sourcePath } } : {}) },
  });
  await execute(args);
  return validateRenderOutput({ path: outputPath, expected: compositionOutputExpectation({ plan, targetId: "vertical", source, audio }), workerProcess: worker, signal });
}

for (const broll of [false, true]) {
  for (const cut of [false, true]) {
    test(`source video covers the audio tail with broll=${broll}, cut=${cut}`, async () => {
      const result = await render({ broll, cut });
      expect(result.decoded.video.endSec).toBeGreaterThan(1.04 - (cut ? 0.2 : 0));
    });
  }
}

test("a window beyond the source still fails duration validation", async () => {
  await expect(render({ endSec: 2 })).rejects.toMatchObject({ diagnosticCodes: expect.arrayContaining(["output_video_duration_mismatch"]) });
});

// A cut picture is padded by one frame onto the output frame grid; it still cannot reach the cut audio's length.
for (const cut of [false, true]) {
  test(`known stream padding cannot hide an interrupted source read, cut=${cut}`, async () => {
    await expect(render({ truncated: true, cut })).rejects.toMatchObject({ diagnosticCodes: expect.arrayContaining(["output_video_duration_mismatch"]) });
  });
}

/**
 * A read that stops inside a deleted range. The cut subtracts each deletion's
 * length from the frames after it; the end of the stream must move back the
 * same way, to the deletion's start, or the frame grid holds the last frame up
 * to the unshifted end and the picture looks complete. A silent source has no
 * audio check to catch it: 10 s at 30 fps, clip 0–10, deletion 2–7 (5 s, 150
 * frame slots), read stopping at 6.5 s, which leaves 60 frames.
 */
test("a read that stops inside a deletion cannot pass as a full cut picture", async () => {
  const silentPath = join(directory, "silent.mp4");
  const truncatedPath = join(directory, "silent-truncated.mp4");
  await execute(["-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=10", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "15", silentPath]);
  await execute(["-i", silentPath, "-t", "6.5", "-c", "copy", truncatedPath]);
  const source = await worker.inspectMedia({ sourcePath: silentPath, signal, deadlineMs: 5000 });
  const clip = { startSec: 0, endSec: 10 };
  const deletedRanges = [{ startSec: 2, endSec: 7 }];
  const result = planClipComposition({
    document: editorDocumentSchema.parse({
      version: 1, clipStartSec: clip.startSec, clipEndSec: clip.endSec,
      captionPreset: captionPresetSchema.parse({ visible: false }), transcriptSlice: [],
      studioEdits: studioEditsSchema.parse({}), brollUrl: null, deletedRanges,
    }),
    source: { identity: "video-tail-silent", kind: "video", width: 160, height: 90, hasAudio: source.hasAudio },
    evidence: { layout: null },
    assets: { backgroundImage: { state: "missing" } },
    targets: [{ id: "vertical", aspectRatio: "9:16", width: 90, height: 160 }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  const { plan } = result;
  const audio = bindCompositionPlanAudioInputs(compileCompositionPlanAudioSchedule(plan), {});
  const outputPath = join(directory, "silent-cut.mp4");
  await execute(compileClipCompositionCommand({
    sourcePath: truncatedPath, outputPath, startSec: clip.startSec, endSec: clip.endSec, source, plan, targetId: "vertical", audio,
    cutPlan: buildClipCutPlan(deletedRanges, clip),
    encoder: { preset: "veryfast", crf: "23" },
    assets: { subtitlePath: null },
  }));
  const frames = await worker.execute({
    command: "ffprobe", args: ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", outputPath],
    signal, deadlineMs: 10_000, captureStdout: true,
  });
  // The 60 frames the read delivered and the frame grid's one padding frame, not 150 held to the plan's length.
  expect(Number(frames.stdout.toString("utf8").trim())).toBe(61);
  await expect(validateRenderOutput({ path: outputPath, expected: compositionOutputExpectation({ plan, targetId: "vertical", source, audio }), workerProcess: worker, signal }))
    .rejects.toMatchObject({ diagnosticCodes: expect.arrayContaining(["output_video_duration_mismatch"]) });
});
