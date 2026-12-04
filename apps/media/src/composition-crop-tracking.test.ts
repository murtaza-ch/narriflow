import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  interpolateCompositionCropTrack,
  planClipComposition,
  type CompositionSourceVideoLayer,
} from "@narriflow/composition-plan";
import {
  captionPresetSchema,
  clipLayoutEvidenceSchema,
  editorDocumentSchema,
  studioEditsSchema,
} from "@narriflow/validators";
import { compileCompositionPlanVideo } from "./composition-ffmpeg-adapter";
import { productionWorkerProcessModule } from "./worker-process";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

test("tracked Split uses the final scene clock across an inserted block in actual FFmpeg output", async () => {
  const directory = await mkdtemp(join(tmpdir(), "narriflow-tracked-insert-"));
  directories.push(directory);
  const sourcePath = join(directory, "source.mp4");
  const outputPath = join(directory, "output.mp4");
  const graphPath = join(directory, "graph.ffgraph");
  const signal = new AbortController().signal;
  const execute = (args: string[]) => productionWorkerProcessModule.execute({ command: "ffmpeg", args, signal, deadlineMs: 10_000, captureStdout: true });
  await execute([
    "-y", "-f", "lavfi", "-i",
    "color=black:s=320x180:r=24,drawbox=x=0:y=0:w=107:h=180:c=red:t=fill,drawbox=x=107:y=0:w=106:h=180:c=green:t=fill,drawbox=x=213:y=0:w=107:h=180:c=blue:t=fill",
    "-t", "5", "-c:v", "libx264", "-pix_fmt", "yuv420p", sourcePath,
  ]);
  const sourceIdentity = "source:tracked-insert";
  // Two subjects that swap sides at 2 s: each Split tile follows its own face.
  const subject = (id: string, from: number, to: number) => ({
    id, cx: from, cy: 0.5, h: 0.2, presence: 1, speechShare: null,
    track: [{ timeSec: 0, cx: from, cy: 0.5 }, { timeSec: 2, cx: to, cy: 0.5 }, { timeSec: 5, cx: to, cy: 0.5 }],
  });
  const evidence = clipLayoutEvidenceSchema.parse({
    version: 2, engine: "scene-evidence-v2", sourceIdentity,
    analyzedAtISO: "2026-10-04T00:00:00.000Z", rangeStartSec: 0, rangeEndSec: 5, sourceWidth: 320, sourceHeight: 180,
    facecam: null, contentMotion: "moving",
    scenes: [{ startSec: 0, endSec: 5, content: "camera", group: false, facecam: false, subjects: [subject("left", 0.25, 0.75), subject("right", 0.75, 0.25)] }],
  });
  const document = editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: 5,
    captionPreset: captionPresetSchema.parse({ visible: false }), transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({}), brollUrl: null, deletedRanges: [],
    sceneBlocks: [{ id: "38784fe0-1640-4079-ad09-7f88ab9da720", schemaVersion: 1, anchorSec: 1, durationSec: 1, content: { kind: "color", color: "#000000" }, motion: { entrance: "none", exit: "none" }, templateSnapshot: null }],
  });
  const result = planClipComposition({
    document, source: { identity: sourceIdentity, kind: "video", width: 320, height: 180 },
    evidence: { layout: evidence },
    assets: { backgroundImage: { state: "missing" } },
    targets: [{ id: "vertical", aspectRatio: "9:16", width: 90, height: 160 }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  const plan = result.plan;
  const target = plan.targets[0]!;
  expect(plan.editedDurationSec).toBe(6);
  const compiled = compileCompositionPlanVideo({ plan, targetId: target.id, videoInputLabel: "[0:v]", outputLabel: "[outv]", fps: 24 });
  await writeFile(graphPath, compiled.filterParts.join(";"));
  await execute(["-y", "-i", sourcePath, "-filter_complex_script", graphPath, "-map", "[outv]", "-c:v", "libx264", "-pix_fmt", "yuv420p", outputPath]);
  const pixelAt = async (timeSec: number, y: number) => {
    const output = await execute(["-v", "error", "-i", outputPath, "-ss", timeSec.toFixed(3), "-frames:v", "1", "-vf", "format=rgb24", "-f", "rawvideo", "pipe:1"]);
    const offset = (y * 90 + 45) * 3;
    return [...output.stdout.subarray(offset, offset + 3)];
  };
  for (const [timeSec, expectedTop, expectedBottom] of [[0.1, "red", "blue"], [0.9, "green", "green"], [2.1, "green", "green"], [2.9, "blue", "red"], [5.7, "blue", "red"]] as const) {
    const scene = target.scenes.find((candidate) => timeSec >= candidate.startSec && timeSec < candidate.endSec)!;
    const layers = scene.layers.filter((layer): layer is CompositionSourceVideoLayer => layer.kind === "source-video");
    expect(layers).toHaveLength(2);
    for (const [index, expected] of [expectedTop, expectedBottom].entries()) {
      const layer = layers[index]!;
      const crop = interpolateCompositionCropTrack(layer.sourceCrop, layer.sourceCropTrack, timeSec);
      const center = crop.x + crop.width / 2;
      expect(center < 107 ? "red" : center < 213 ? "green" : "blue").toBe(expected);
      const color = await pixelAt(timeSec, index === 0 ? 40 : 120);
      const channel = expected === "red" ? 0 : expected === "green" ? 1 : 2;
      expect(color[channel]!).toBeGreaterThan(Math.max(...color.filter((_, item) => item !== channel)) + 40);
    }
  }
  expect(await pixelAt(1.5, 40)).toEqual([0, 0, 0]);
}, 30_000);

test("a maximal projected track passes the final plan and FFmpeg: 48 keys per layer, every cut kept", async () => {
  const directory = await mkdtemp(join(tmpdir(), "narriflow-maximal-track-"));
  directories.push(directory);
  const sourcePath = join(directory, "source.mp4");
  const outputPath = join(directory, "output.mp4");
  const graphPath = join(directory, "graph.ffgraph");
  const signal = new AbortController().signal;
  const execute = (args: string[]) => productionWorkerProcessModule.execute({ command: "ffmpeg", args, signal, deadlineMs: 30_000, captureStdout: true });
  await execute(["-y", "-f", "lavfi", "-i", "color=blue:s=320x180:r=24", "-t", "20", "-c:v", "libx264", "-pix_fmt", "yuv420p", sourcePath]);
  const sourceIdentity = "source:maximal-track";
  // Two people drifting slowly across a 20 s shot; 24 keys each. Forty cuts of 0.05 s add two join keys each.
  const drift = (id: string, start: number) => ({
    id, cx: start, cy: 0.5, h: 0.2, presence: 1, speechShare: null,
    track: Array.from({ length: 24 }, (_, index) => ({ timeSec: (index * 20) / 23, cx: start + index * 0.004, cy: 0.5 })),
  });
  const evidence = clipLayoutEvidenceSchema.parse({
    version: 2, engine: "scene-evidence-v2", sourceIdentity,
    analyzedAtISO: "2026-12-04T00:00:00.000Z", rangeStartSec: 0, rangeEndSec: 20, sourceWidth: 320, sourceHeight: 180,
    facecam: null, contentMotion: "moving",
    scenes: [{ startSec: 0, endSec: 20, content: "camera", group: false, facecam: false, subjects: [drift("left", 0.25), drift("right", 0.7)] }],
  });
  const deletedRanges = Array.from({ length: 40 }, (_, index) => ({ startSec: 1 + index * 0.4, endSec: 1.05 + index * 0.4 }));
  const document = editorDocumentSchema.parse({
    version: 1, clipStartSec: 0, clipEndSec: 20,
    captionPreset: captionPresetSchema.parse({ visible: false }), transcriptSlice: [],
    studioEdits: studioEditsSchema.parse({}), brollUrl: null, deletedRanges,
  });
  const result = planClipComposition({
    document, source: { identity: sourceIdentity, kind: "video", width: 320, height: 180 },
    evidence: { layout: evidence },
    assets: { backgroundImage: { state: "missing" } },
    targets: [{ id: "vertical", aspectRatio: "9:16", width: 90, height: 160 }],
  });
  if (result.status === "invalid") throw new Error(result.error.code);
  const target = result.plan.targets[0]!;
  const tracked = target.scenes.flatMap((scene) => scene.layers).filter((layer): layer is CompositionSourceVideoLayer => layer.kind === "source-video");
  expect(tracked.length).toBeGreaterThan(0);
  // The projection capped every slice at the adapter's limit, and the cut-heavy shot reached it.
  expect(Math.max(...tracked.map((layer) => layer.sourceCropTrack?.length ?? 0))).toBe(48);
  const compiled = compileCompositionPlanVideo({ plan: result.plan, targetId: target.id, videoInputLabel: "[0:v]", outputLabel: "[outv]", fps: 24 });
  await writeFile(graphPath, compiled.filterParts.join(";"));
  await execute(["-y", "-i", sourcePath, "-filter_complex_script", graphPath, "-map", "[outv]", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", outputPath]);
  const output = await productionWorkerProcessModule.inspectMedia({ sourcePath: outputPath, signal, deadlineMs: 10_000 });
  expect(Math.abs(output.durationSec! - result.plan.editedDurationSec)).toBeLessThan(0.1);
}, 60_000);
