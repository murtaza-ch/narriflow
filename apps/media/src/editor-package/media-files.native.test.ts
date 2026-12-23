import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveSourceFrameGridSeek } from "../source-frame-grid";
import { productionWorkerProcessModule as worker, type WorkerMediaInspection } from "../worker-process";
import { cutClipVideo, everyLayer, TARGET } from "./editor-package.fixtures";
import { sourceArgs, stemArgs } from "./media-files";
import { pieceCommand } from "./pieces";

/** Real files the commands must handle: a gap in the footage, a loud sound and a logo that moves. */

const signal = new AbortController().signal, deadlineMs = 60_000;
const ffmpeg = async (args: string[]) => (await worker.execute({ command: "ffmpeg", args: ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args], signal, deadlineMs, captureStdout: true })).stdout;
let root = "";
beforeAll(async () => { root = await mkdtemp(join(tmpdir(), "narriflow-package-files-")); });
afterAll(() => rm(root, { recursive: true, force: true }));

test("footage with a gap shows the frame before the gap, wherever its window starts", async () => {
  const sourcePath = join(root, "gap.mp4"), outputPath = join(root, "source.mp4"), rate = { numerator: 30, denominator: 1 };
  // Every frame has its own brightness, and one second of them is missing.
  const luma = (frame: number) => 20 + (frame * 9) % 200, shown = (frame: number) => (frame >= 120 && frame < 150 ? 119 : frame);
  await ffmpeg(["-f", "lavfi", "-i", "nullsrc=s=64x64:r=30:d=8,format=gray,geq=lum='20+mod(N*9,200)',select='not(between(n,120,149))'", "-fps_mode", "vfr", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-crf", "8", sourcePath]);
  const source: WorkerMediaInspection = { durationSec: 8, width: 64, height: 64, hasVideo: true, hasAudio: false, hasVisualStream: true, fps: 30, videoClock: { constantRate: rate } as WorkerMediaInspection["videoClock"] };
  for (const first of [90, 135]) {
    const window = { startSec: first / 30, frames: 60, width: 64, height: 64 };
    const gridSeekSec = await resolveSourceFrameGridSeek({ workerProcess: worker, sourcePath, seekSec: window.startSec, rate, signal, deadlineMs });
    await ffmpeg(sourceArgs({ sourcePath, source, window, gridSeekSec, frameRate: rate, encoder: { preset: "veryfast" }, outputPath }).slice(1));
    const pixels = await ffmpeg(["-i", outputPath, "-vf", "scale=1:1,format=gray", "-f", "rawvideo", "-"]);
    expect(pixels.length).toBe(60);
    const wrong = [...pixels].flatMap((value, index) => (Math.abs(value - luma(shown(first + index))) > 3 ? [first + index] : []));
    expect(wrong).toEqual([]);
  }
});

test("a sound louder than full scale keeps its peaks", async () => {
  const path = join(root, "loud.wav"), outputPath = join(root, "sfx.wav");
  await ffmpeg(["-f", "lavfi", "-i", "aevalsrc='0.9*sin(2*PI*440*t)|0.9*sin(2*PI*440*t)':s=48000:d=2", path]);
  const { audio } = cutClipVideo({ source: "", subtitles: "", text: "" }).video;
  await ffmpeg(stemArgs({ audio: { ...audio, soundEffects: [{ ...audio.soundEffects[0]!, gain: 2, path }] }, stem: "soundEffects", channels: 2, clipDurationSec: 6, durationSec: 6, outputPath }).slice(1));
  const bytes = await ffmpeg(["-i", outputPath, "-f", "f32le", "-"]);
  const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  expect(samples.reduce((peak, sample) => Math.max(peak, Math.abs(sample)), 0)).toBeCloseTo(1.8, 1);
});

test("an animated logo becomes one held frame", async () => {
  const logoPath = join(root, "logo.apng"), outputPath = join(root, "logo.mov");
  await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=200x100:r=10:d=1,format=rgba", "-plays", "0", logoPath]);
  const { plan, manifest, frameRate } = everyLayer();
  const piece = { ...manifest.pieces.find((candidate) => candidate.kind === "logo")!, frames: 12 };
  await ffmpeg(pieceCommand({ plan, targetId: TARGET, piece, stage: { logoPath }, canvas: manifest.canvas, frameRate, color: { matrix: "bt709", fullRange: false }, outputPath }).slice(1));
  const frames = (await ffmpeg(["-i", outputPath, "-f", "framemd5", "-"])).toString("utf8").split("\n").filter((line) => line && !line.startsWith("#")).map((line) => line.split(",").at(-1)!.trim());
  expect(frames).toHaveLength(12);
  expect(new Set(frames).size).toBe(1);
});
