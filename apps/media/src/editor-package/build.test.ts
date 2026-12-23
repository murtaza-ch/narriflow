import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkerProcessModule } from "../worker-process";
import { buildEditorPackage, type EditorPackageInput } from "./build";
import { cutClipVideo } from "./editor-package.fixtures";

let directory: string;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "editor-package-")); });
afterEach(() => rm(directory, { recursive: true, force: true }));

/** A package whose FFmpeg writes a word instead of media, and whose ffprobe answers what a good run would make. */
async function harness(options: { probe?(path: string, facts: Record<string, unknown>): Record<string, unknown>; run?: EditorPackageInput["run"] } = {}) {
  const subtitles = join(directory, "captions.ass");
  const { video, captionAss, manifest } = cutClipVideo({ source: "/w/source.mp4", subtitles, text: "/w/text.ass" });
  await writeFile(subtitles, captionAss);
  const titles: string[] = [];
  const commands: string[][] = [], progress: number[] = [], omissions: number[][] = [];
  const probe = (args: readonly string[]) => {
    const path = args.at(-1)!;
    const command = commands.find((candidate) => candidate.at(-1) === path);
    const frames = command?.[command.indexOf("-frames:v") + 1];
    const facts = path.endsWith(".wav") ? { codec_name: "pcm_f32le", channels: 2, sample_rate: "48000", duration: "6.006000" }
      : path.endsWith("source.mp4") ? { codec_name: "h264", nb_frames: frames, width: 1920, height: 1080 }
      : args.includes("a:0") ? { codec_name: "pcm_f32le", channels: 2, sample_rate: "48000" }
      : { codec_name: "qtrle", pix_fmt: "argb", nb_frames: frames, width: 1080, height: 1920 };
    return options.probe?.(path, facts) ?? facts;
  };
  const workerProcess = { execute: async ({ args }: { args: string[] }) => ({ stdout: Buffer.from(JSON.stringify({ streams: [probe(args)] })), stderr: Buffer.alloc(0) }) } as unknown as WorkerProcessModule;
  const input: EditorPackageInput = {
    title: "Q&A / one", outputPath: join(directory, "out.zip"), directory, video, hasHdrAssets: false,
    captionCues: [{ startSec: 0, endSec: 1, text: "Cut", language: "en" }],
    compileCaptions: (omit) => { if (omit.size > 0) omissions.push([...omit]); return captionAss; },
    compileText: (layerId, omit) => { titles.push(layerId); if (omit.size > 0) omissions.push([...omit]); return "text script"; },
    prepareGraphics: async () => ({ runs: [] }),
    run: async (args, runOptions) => {
      commands.push(args);
      await options.run?.(args, runOptions);
      runOptions.onShare?.(1);
      await writeFile(args.at(-1)!, "media");
    },
    validatePicture: async (_path, _expected, onShare) => { onShare(1); return { media: { videos: [{ colorSpace: "bt709", colorRange: "tv" }] }, decoded: { video: { durationSec: 6.006 }, audio: null } } as never; },
    workerProcess, signal: new AbortController().signal, madeAt: new Date("2026-12-23T00:00:00Z"),
    reportProgress: (percent) => progress.push(percent),
  };
  return { input, commands, progress, omissions, titles, subtitles, planned: manifest };
}
const failure = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => error);
const isPiece = (args: string[]) => args.includes("qtrle");

test("a package holds every file its timeline names, under one folder, and leaves only the ZIP", async () => {
  const { input, commands, progress, titles, planned } = await harness();
  const { manifest, sizeBytes } = await buildEditorPackage(input);
  expect(manifest.pieces).toEqual(planned.pieces);
  const listed = spawnSync("python3", ["-c", "import sys,zipfile,json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({i:len(z.read(i)) for i in z.namelist()})); print(json.dumps(z.read('Q&A one/Open in Premiere.xml').decode()))", input.outputPath]).stdout.toString().split("\n");
  const sizes = JSON.parse(listed[0]!) as Record<string, number>, xml = JSON.parse(listed[1]!) as string;
  expect(Object.keys(sizes).sort()).toEqual([
    "Open in Premiere.xml", "How to open.txt", "captions.srt", "media/picture.mp4", "media/source.mp4", "media/dialogue.wav", "media/music.wav", "media/sfx.wav",
    ...manifest.pieces.map((piece) => piece.path),
  ].map((path) => `Q&A one/${path}`).sort());
  expect(Object.values(sizes).every((size) => size > 0)).toBe(true);
  for (const [, path] of xml.matchAll(/<pathurl>([^<]+)</g)) expect(sizes).toHaveProperty([`Q&A one/${path}`]);
  expect(sizeBytes).toBe((await stat(input.outputPath)).size);
  // Stage files and scripts are gone; the captions script belongs to the render attempt.
  expect((await readdir(directory)).sort()).toEqual(["captions.ass", "out.zip"]);
  expect(progress.at(-1)).toBe(95);
  expect(progress).toEqual([...progress].sort((a, b) => a - b));
  expect(titles).toEqual(["title"]);
  // The picture is the video's own command without text, captions, music and effects.
  const picture = commands[0]!.join(" ");
  expect(picture).toContain("composition_scene_2");
  expect(picture).toContain("-c:a pcm_f32le");
  expect(picture).not.toMatch(/\bass=|\/assets\//);
});

test("one wrong piece fails the whole package, with the file named and no ZIP", async () => {
  const { input } = await harness({ probe: (path, facts) => (path.endsWith("captions/001.mov") ? { ...facts, nb_frames: "1" } : facts) });
  const error = await failure(buildEditorPackage(input));
  expect(error).toMatchObject({ code: "editor_package_incomplete", disposition: "retryable" });
  expect(String(error)).toContain("media/captions/001.mov");
  expect(await readdir(directory)).not.toContain("out.zip");
});

test("a sound file that is too short, or an FFmpeg failure, fails the package too", async () => {
  const short = await harness({ probe: (path, facts) => (path.endsWith("music.wav") ? { ...facts, duration: "5.9" } : facts) });
  expect(await failure(buildEditorPackage(short.input))).toMatchObject({ code: "editor_package_incomplete" });
  await rm(join(directory, "editor-package"), { recursive: true });
  const broken = new Error("ffmpeg failed");
  const failed = await harness({ run: async (args) => { if (isPiece(args)) throw broken; } });
  expect(await failure(buildEditorPackage(failed.input))).toBe(broken);
  // The other pieces stop: only the ones already running were started.
  expect(failed.commands.filter(isPiece).length).toBeLessThanOrEqual(4);
  expect(await readdir(directory)).not.toContain("out.zip");
});

test("the first failure is the reason, not what stops after it", async () => {
  const permanent = new Error("permanent"), later = new Error("later");
  let pieces = 0;
  const { input } = await harness({ run: async (args) => {
    if (!isPiece(args)) return;
    // The last piece to start fails first.
    if (++pieces === 1) { await Bun.sleep(20); throw later; }
    if (pieces === 2) throw permanent;
  } });
  expect(await failure(buildEditorPackage(input))).toBe(permanent);
});

test("a glyph no font draws is left out of the piece's script, as in the video", async () => {
  const missing = new Set([0x1f9ff]);
  const { input, omissions, subtitles } = await harness({ run: async (args, options) => { if (isPiece(args)) await options.recoverGlyphs!(missing); } });
  await buildEditorPackage(input);
  expect(omissions.length).toBeGreaterThanOrEqual(2);
  expect(omissions.every((points) => points.length === 1 && points[0] === 0x1f9ff)).toBe(true);
  expect(await readFile(subtitles, "utf8")).toStartWith("[Script Info]");
});

test("one file of 4 GiB stops the package: macOS could not open the ZIP", async () => {
  const { input, commands } = await harness();
  const { run } = input;
  // The file is a hole, so it takes no disk.
  const huge = { ...input, run: async (args: string[], options: Parameters<typeof run>[1]) => { await run(args, options); if (args.at(-1)!.endsWith("picture.mp4")) await truncate(args.at(-1)!, 4 * 1024 ** 3); } };
  expect(await failure(buildEditorPackage(huge))).toMatchObject({ code: "editor_package_too_large", disposition: "permanent" });
  expect(commands).toHaveLength(2);
});
