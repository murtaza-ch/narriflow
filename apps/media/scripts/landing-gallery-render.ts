/**
 * The landing's Caption styles gallery: renders every tile in `gallery-tiles.ts` to
 * `apps/web/public/landing/v6/gallery/<id>.mp4` + `<id>.webp`.
 *
 *   bun apps/media/scripts/landing-gallery-render.ts [--source-dir DIR] [--out-dir DIR] [--only id,id] [--sheet FILE]
 *
 * Each caption is the export's own: the Scene Style's program and ASS writer (`sceneDemo`, HarfBuzz
 * measurement) burned by ffmpeg's `ass` filter with the product's fonts, over the stock footage cropped to
 * the tile's aspect. The page runs no caption painter. The ASS is burned at the style's native size (short
 * side 1080) and scaled down to the encoded height, so text edges are anti-aliased. Re-running overwrites.
 *
 * Budgets (spec, 2026-12-04): average clip <= 120 KB, any clip <= 220 KB, poster <= 18 KB, all clips <= 2.5 MB.
 * The size table is printed and the exit code is 1 when one is exceeded. `--sheet` also writes a contact
 * sheet of the posters for the caption review.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { CAPTION_FONTS_DIRECTORY } from "@narriflow/caption-fonts";
import type { SceneCue, SceneWord } from "@narriflow/caption-scene";
import { CAPTION_SCENE_NAMES, type CaptionSceneName, getCaptionPresetById } from "@narriflow/validators";
import sharp, { type OverlayOptions } from "sharp";
import {
  GALLERY_CLIP_SECONDS,
  GALLERY_MAX_DISSOLVE_SECONDS,
  GALLERY_SIZES,
  GALLERY_TILES,
  type GalleryAspect,
  type GalleryTile,
} from "../../web/app/(home)/_landing/sections/gallery-tiles";
import { sceneDemo } from "./caption-scene-demo";

const FPS = 24;
const LEAD_MS = 0;
/** Share of each cue's window its words take to arrive; the rest is the hold. */
const SPEAK = 0.6;
const CRF = 30;
const BUDGET = { averageClip: 120 * 1024, clip: 220 * 1024, poster: 18 * 1024, total: 2.5 * 1024 * 1024 };

/** The style's native canvas per aspect: the scene scales by the short side over 1080. */
const CANVASES: Record<GalleryAspect, { width: number; height: number }> = {
  "9:16": { width: 1080, height: 1920 },
  "4:5": { width: 1080, height: 1350 },
  "1:1": { width: 1080, height: 1080 },
  "16:9": { width: 1920, height: 1080 },
};

const args = process.argv.slice(2);
function option(name: string): string | undefined {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args.splice(at, 2)[1];
}
const sourceDir = option("--source-dir") ?? join(homedir(), "Downloads/narriflow-videos/round3-stock");
const outDir = option("--out-dir") ?? new URL("../../web/public/landing/v6/gallery", import.meta.url).pathname;
const only = option("--only")?.split(",");
const sheetPath = option("--sheet");
/** Also write each tile's seam frame to DIR: the mid-dissolve frame, or for a plain cut the last frame beside the first. */
const midDir = option("--mid");
/** Also write each tile's overlap strip to DIR: every 4th frame of the clip (21 frames over both cues, entrances included), to check by eye that no caption reaches a face or mouth. */
const stripDir = option("--strips");
/** Audition one preset on the `--only` tiles (the page data is not changed; use with `--out-dir` outside the public folder). */
const auditionPreset = option("--preset");

/**
 * `["Record *once*.", "Post everywhere."]` into scene cues with synthetic word timings, laid out over `periods`
 * repeats of a `totalMs` loop (cue indexes and times continue across the repeats).
 */
export function phraseCues(lines: readonly string[], totalMs: number, periods = 1): SceneCue[] {
  const words = lines.map((line) => line.split(/\s+/).filter(Boolean));
  const count = words.reduce((sum, list) => sum + list.length, 0);
  const span = totalMs - LEAD_MS;
  const out: SceneCue[] = [];
  for (let period = 0; period < periods; period++) {
    let cursor = LEAD_MS + period * totalMs;
    for (const [index, list] of words.entries()) {
      const window = (span * list.length) / count;
      const startMs = Math.round(cursor);
      const endMs = index === words.length - 1 ? (period + 1) * totalMs : Math.round(cursor + window);
      const weights = list.map((word) => word.replace(/\*/g, "").length + 2);
      const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
      let at = startMs;
      const timed: SceneWord[] = list.map((raw, i) => {
        const hero = raw.includes("*");
        const text = raw.replace(/\*/g, "");
        const share = (window * SPEAK * weights[i]!) / weightSum;
        const word: SceneWord = {
          text,
          startMs: Math.round(at),
          endMs: Math.round(at + share - 30),
          role: hero ? "hero" : text.length <= 3 ? "minor" : "body",
          key: null,
        };
        at += share;
        return word;
      });
      cursor += window;
      out.push({ index: period * words.length + index, startMs, endMs, speaker: 0, language: "en", words: timed });
    }
  }
  return out;
}

/** A frame needs at least this share of the (half size) caption-only frame inked to count as "a caption is drawn". */
const MIN_INK = 0.004;

/**
 * Where the clip starts inside the two-period caption layout. The caption alone is burned on black over both
 * periods at 24 fps and every frame is measured. A start frame qualifies when it lies in a cue of the first period
 * that has a predecessor (so it and its twin one period later have the same context), every word of that cue has
 * arrived, the cue has not begun to leave, and the caption has ink. Of those, the winner is the frame whose
 * neighbours (two frames each side) change least, i.e. the caption is holding after its entrance, nearest the
 * middle of the hold. Frame 0 of the clip is then a settled caption, and the last frame flows into it. A tile with
 * no qualifying frame fails: a poster never shows a caption mid-entrance or no caption at all.
 */
function startFrame(tile: GalleryTile, cues: readonly SceneCue[], ass: string, canvas: { width: number; height: number }, size: { width: number; height: number }): number {
  const width = Math.round(size.width / 4) * 2;
  const height = Math.round(size.height / 4) * 2;
  const result = spawnSync(
    "ffmpeg",
    [
      "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", `color=c=black:s=${canvas.width}x${canvas.height}:r=${FPS}:d=${GALLERY_CLIP_SECONDS * 2}`,
      "-vf", `ass='${ass}':fontsdir='${CAPTION_FONTS_DIRECTORY}',scale=${width}:${height}:flags=area,format=gray`,
      "-f", "rawvideo", "-",
    ],
    { maxBuffer: 512 * 1024 * 1024 },
  );
  if (result.status !== 0) throw new Error(`${tile.id}: caption-only render failed: ${String(result.stderr)}`);
  const frameSize = width * height;
  const frames = Array.from({ length: Math.floor(result.stdout.length / frameSize) }, (_, i) => result.stdout.subarray(i * frameSize, (i + 1) * frameSize));
  const ink = frames.map((frame) => frame.reduce((sum, value) => sum + (value > 12 ? 1 : 0), 0));
  const change = frames.map((frame, i) => {
    const before = frames[i - 1];
    if (!before) return Number.POSITIVE_INFINITY;
    let sum = 0;
    for (let k = 0; k < frameSize; k++) sum += Math.abs(frame[k]! - before[k]!);
    return sum / Math.max(ink[i]!, 1);
  });
  const perPeriod = cues.length / 2;
  let best: { score: number; frame: number } | null = null;
  for (const cue of cues.slice(1, perPeriod)) {
    const first = Math.ceil((cue.words.at(-1)!.endMs / 1000) * FPS) + 2;
    const last = Math.floor(((cue.endMs - 150) / 1000) * FPS) - 2;
    const middle = (first + last) / 2;
    for (let i = first; i <= last && i < frames.length; i++) {
      if (ink[i]! < MIN_INK * frameSize) continue;
      const score = Math.max(...[-2, -1, 0, 1, 2].map((offset) => change[i + offset] ?? Number.POSITIVE_INFINITY)) + 0.001 * Math.abs(i - middle);
      if (!best || score < best.score) best = { score, frame: i };
    }
  }
  if (!best) throw new Error(`${tile.id}: no frame where a cue holds with a caption drawn`);
  return best.frame;
}

function run(command: string, commandArgs: string[]): void {
  const result = spawnSync(command, commandArgs, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${command} failed: ${result.stderr}`);
}

export function probe(file: string): { width: number; height: number } {
  const result = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file], { encoding: "utf8" });
  const [width, height] = result.stdout.trim().split(",").map(Number);
  if (!width || !height) throw new Error(`ffprobe could not read ${file}`);
  return { width, height };
}

/** The crop rectangle of the tile's aspect around the focus point, in source pixels (even numbers). */
export function cropFilter(tile: GalleryTile, source: { width: number; height: number }): string {
  const target = GALLERY_SIZES[tile.aspect];
  const aspect = target.width / target.height;
  let cw = source.width;
  let ch = source.height;
  if (source.width / source.height >= aspect) cw = Math.floor((source.height * aspect) / 2) * 2;
  else ch = Math.floor(source.width / aspect / 2) * 2;
  const zoom = tile.zoom ?? 1;
  cw = Math.floor(cw / zoom / 2) * 2;
  ch = Math.floor(ch / zoom / 2) * 2;
  const x = Math.round(Math.min(Math.max(tile.focus.x * source.width - cw / 2, 0), source.width - cw) / 2) * 2;
  const y = Math.round(Math.min(Math.max(tile.focus.y * source.height - ch / 2, 0), source.height - ch) / 2) * 2;
  return `crop=${cw}:${ch}:${x}:${y}`;
}

function frameCount(file: string): number {
  const result = spawnSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", file], { encoding: "utf8" });
  return Number(result.stdout.trim());
}

/** The clip starts `start` frames into the loop, so loop frame `p` is clip frame `(p - start) mod loop`. */
function writeSeamFrame(id: string, clip: string, start: number, n: number, loop: number): void {
  mkdirSync(midDir!, { recursive: true });
  const at = (p: number) => (((p - start) % loop) + loop) % loop;
  const frames = n === 0 ? [at(loop - 1), at(0)] : [at(Math.floor(n / 2))];
  const select = frames.map((frame) => `eq(n,${frame})`).join("+");
  const sheet = frames.length === 1 ? "" : ",tile=2x1";
  run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", clip, "-vf", `select='${select}'${sheet}`, "-vsync", "0", "-frames:v", "1", join(midDir!, `${id}.png`)]);
}

const STRIP_CELL_WIDTH: Record<GalleryAspect, number> = { "9:16": 128, "4:5": 160, "1:1": 180, "16:9": 270 };

/** Every 4th frame of the clip in a 7 x 3 sheet, in order (left to right, top to bottom). */
function writeStrip(tile: GalleryTile, clip: string): void {
  mkdirSync(stripDir!, { recursive: true });
  run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", clip, "-vf", `select='not(mod(n,4))',scale=${STRIP_CELL_WIDTH[tile.aspect]}:-2,tile=7x3:padding=2:color=black`, "-vsync", "0", "-frames:v", "1", join(stripDir!, `${tile.id}.png`)]);
}

/** A tile's dissolve in whole frames (0 is a plain cut). */
export function dissolveFrames(tile: GalleryTile): number {
  const frames = Math.round(tile.dissolve * FPS);
  if (frames !== 0 && (frames < 3 || tile.dissolve > GALLERY_MAX_DISSOLVE_SECONDS + 1e-6)) throw new Error(`${tile.id}: dissolve ${tile.dissolve} s is outside 0.15 to ${GALLERY_MAX_DISSOLVE_SECONDS} s`);
  return frames;
}

function duration(file: string): number {
  const result = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" });
  return Number(result.stdout.trim());
}

/**
 * One tile: the footage is cut `dissolve` longer than the loop and its tail dissolved into its head (or, for a
 * plain cut, not at all), so the footage loop has no visible seam; the loop is played twice under the captions (laid
 * out over both periods) and the clip is cut one period long from a settled caption (`startFrame`), so it starts on
 * a caption at rest and its last frame flows into its first. The poster is frame 0 of the encoded clip. The encode
 * is forced to a constant 24 fps, so the clip is exactly `GALLERY_CLIP_SECONDS` and 84 frames (checked).
 */
function renderTile(tile: GalleryTile, work: string): { clip: number; poster: number; start: number; dissolve: number } {
  if (!(CAPTION_SCENE_NAMES as readonly string[]).includes(tile.preset)) throw new Error(`${tile.id}: ${tile.preset} is not a Scene Style`);
  const input = join(sourceDir, `${tile.source}.mp4`);
  const loopMs = Math.round(GALLERY_CLIP_SECONDS * 1000);
  const cues = phraseCues(tile.cues, loopMs, 2);
  const canvas = CANVASES[tile.aspect];
  const size = GALLERY_SIZES[tile.aspect];
  const override: Record<string, unknown> = {};
  if (tile.captionY !== undefined) override.positionY = tile.captionY;
  if (tile.captionX !== undefined) override.positionX = tile.captionX;
  if (tile.captionScale !== undefined) override.fontSize = getCaptionPresetById(tile.preset)!.preset.fontSize * tile.captionScale;
  const demo = sceneDemo(tile.preset as CaptionSceneName, { canvas, cues, fps: FPS, ...(Object.keys(override).length > 0 ? { preset: override } : {}) });
  const ass = join(work, `${tile.id}.ass`);
  writeFileSync(ass, demo.ass);
  const start = startFrame(tile, cues, ass, canvas, size);
  const loopFrames = Math.round(GALLERY_CLIP_SECONDS * FPS);
  const n = dissolveFrames(tile);
  const burn = `loop=loop=1:size=${loopFrames}:start=0,setpts=N/${FPS}/TB,ass='${ass}':fontsdir='${CAPTION_FONTS_DIRECTORY}',trim=start_frame=${start}:end_frame=${start + loopFrames},setpts=PTS-STARTPTS,scale=${size.width}:${size.height}:flags=lanczos,format=yuv420p[out]`;
  const prepare = `[0:v]fps=${FPS},${cropFilter(tile, probe(input))},scale=${canvas.width}:${canvas.height}:flags=lanczos,setsar=1,format=yuv420p`;
  const graph =
    n === 0
      ? `${prepare},trim=start_frame=0:end_frame=${loopFrames},setpts=PTS-STARTPTS,${burn}`
      : [
          `${prepare},split=3[a][b][c]`,
          `[a]trim=start_frame=${loopFrames}:end_frame=${loopFrames + n},setpts=PTS-STARTPTS,fps=${FPS}[p]`,
          `[b]trim=start_frame=0:end_frame=${n},setpts=PTS-STARTPTS,fps=${FPS}[q]`,
          `[p][q]xfade=transition=fade:duration=${n / FPS}:offset=0[x]`,
          `[c]trim=start_frame=${n}:end_frame=${loopFrames},setpts=PTS-STARTPTS,fps=${FPS}[r]`,
          `[x][r]concat=n=2:v=1:a=0,${burn}`,
        ].join(";");
  const clip = join(outDir, `${tile.id}.mp4`);
  run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-ss", String(tile.start), "-t", String(GALLERY_CLIP_SECONDS + n / FPS), "-i", input,
    "-filter_complex", graph, "-map", "[out]",
    "-an", "-r", String(FPS), "-fps_mode", "cfr", "-c:v", "libx264", "-preset", "slow", "-crf", String(CRF), "-profile:v", "high", "-movflags", "+faststart", clip,
  ]);
  const frames = frameCount(clip);
  if (frames !== loopFrames) throw new Error(`${tile.id}: expected ${loopFrames} frames, got ${frames}`);
  const seconds = duration(clip);
  if (Math.abs(seconds - GALLERY_CLIP_SECONDS) > 0.005) throw new Error(`${tile.id}: expected ${GALLERY_CLIP_SECONDS} s, got ${seconds} s`);
  console.log(`${tile.id} starts at frame ${start} (${Math.round((start / FPS) * 1000)} ms into the layout)`);
  if (midDir) writeSeamFrame(tile.id, clip, start, n, loopFrames);
  if (stripDir) writeStrip(tile, clip);
  const poster = join(outDir, `${tile.id}.webp`);
  // Quality 70 unless the poster is over its budget (a wide, detailed frame), then lower until it fits.
  for (const quality of [70, 62, 55, 48]) {
    run("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", clip, "-frames:v", "1", "-c:v", "libwebp", "-quality", String(quality), "-compression_level", "6", poster]);
    if (statSync(poster).size <= BUDGET.poster) break;
  }
  return { clip: statSync(clip).size, poster: statSync(poster).size, start, dissolve: n };
}

async function contactSheet(tiles: readonly GalleryTile[], file: string): Promise<void> {
  const cell = { width: 440, height: 300 };
  const columns = 5;
  const gap = 8;
  const composites: OverlayOptions[] = [];
  for (const [index, tile] of tiles.entries()) {
    const image = await sharp(join(outDir, `${tile.id}.webp`)).resize(cell.width, cell.height, { fit: "contain", background: "#000" }).png().toBuffer();
    composites.push({ input: image, left: (index % columns) * (cell.width + gap), top: Math.floor(index / columns) * (cell.height + gap) });
  }
  const rows = Math.ceil(tiles.length / columns);
  await sharp({ create: { width: columns * (cell.width + gap) - gap, height: rows * (cell.height + gap) - gap, channels: 3, background: "#222" } })
    .composite(composites)
    .png()
    .toFile(file);
  console.log(`contact sheet ${file}`);
}

if (import.meta.main) {
  const tiles = GALLERY_TILES.filter((tile) => !only || only.includes(tile.id)).map((tile) => (auditionPreset ? { ...tile, preset: auditionPreset } : tile));
  if (tiles.length === 0) throw new Error("no tiles selected");
  const presets = GALLERY_TILES.map((tile) => tile.preset); // the page data, not the audition
  if (new Set(presets).size !== presets.length) throw new Error("a preset is used twice");
  const ids = GALLERY_TILES.map((tile) => tile.id);
  if (new Set(ids).size !== ids.length) throw new Error("a tile id is used twice");
  mkdirSync(outDir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "landing-gallery-"));
  const rows: { tile: GalleryTile; clip: number; poster: number }[] = [];
  try {
    for (const tile of tiles) {
      const started = Date.now();
      rows.push({ tile, ...renderTile(tile, work) });
      console.log(`${tile.id} done in ${Date.now() - started} ms`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const kb = (bytes: number) => (bytes / 1024).toFixed(1).padStart(6);
  const failures: string[] = [];
  console.log("\nid                 preset     aspect  clip KB  poster KB");
  for (const { tile, clip, poster } of rows) {
    console.log(`${tile.id.padEnd(18)} ${tile.preset.padEnd(10)} ${tile.aspect.padEnd(6)} ${kb(clip)}  ${kb(poster)}`);
    if (clip > BUDGET.clip) failures.push(`${tile.id} clip ${kb(clip).trim()} KB > ${BUDGET.clip / 1024} KB`);
    if (poster > BUDGET.poster) failures.push(`${tile.id} poster ${kb(poster).trim()} KB > ${BUDGET.poster / 1024} KB`);
  }
  const total = rows.reduce((sum, row) => sum + row.clip, 0);
  const average = total / rows.length;
  console.log(`clips total ${kb(total).trim()} KB, average ${kb(average).trim()} KB over ${rows.length}`);
  if (rows.length === GALLERY_TILES.length) {
    if (average > BUDGET.averageClip) failures.push(`average clip ${kb(average).trim()} KB > ${BUDGET.averageClip / 1024} KB`);
    if (total > BUDGET.total) failures.push(`clips total ${kb(total).trim()} KB > ${BUDGET.total / 1024} KB`);
  }
  if (sheetPath) await contactSheet(GALLERY_TILES, sheetPath); // every tile's poster on disk, not only the ones just rendered
  if (failures.length > 0) {
    console.error(`over budget:\n${failures.join("\n")}`);
    process.exit(1);
  }
}
