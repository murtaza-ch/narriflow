/**
 * Picks each gallery tile's loop start and dissolve so the seam is hidden.
 *
 *   bun apps/media/scripts/landing-gallery-seams.ts [--only id,id] [--write] [--source-dir DIR]
 *
 * The clip loops by dissolving the footage one loop later (`s + T + t`) into the footage at `s + t` for the first
 * `D` seconds, so a start `s` hides its seam when those two stretches look alike. For every start in the source's
 * usable window (the stock README's "use (s)" column) this compares the two stretches frame by frame (24 fps,
 * 48 px grayscale, mean absolute difference weighted towards the frame centre, where the face is) and scores:
 *  - a plain cut: the jump from the loop's last frame to its first, used only when it is near-perfect (`CUT_OK`);
 *  - a dissolve of 4, 6, 8 or 12 frames: the double image it shows, which is the difference at each frame times
 *    how far the blend is from either end, with the longer dissolves costing a little more.
 * The lowest score wins (the longest dissolve among those about as cheap as the best). `--write` stores `start` and `dissolve` in
 * `gallery-tiles.ts`. The score is in grey levels (0 to 255), lower is better.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GALLERY_CLIP_SECONDS, GALLERY_SIZES, GALLERY_TILES, type GalleryTile } from "../../web/app/(home)/_landing/sections/gallery-tiles";
import { cropFilter, probe } from "./landing-gallery-render";

const FPS = 24;
const LOOP = Math.round(GALLERY_CLIP_SECONDS * FPS);
const WIDTH = 48;
const DISSOLVES = [0, 4, 6, 8, 12];
/** A plain cut when the loop's last frame already matches its first this closely (grey levels, `diff`). */
const CUT_OK = 2.5;

const args = process.argv.slice(2);
function option(name: string): string | undefined {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args.splice(at, 2)[1];
}
const sourceDir = option("--source-dir") ?? join(homedir(), "Downloads/narriflow-videos/round3-stock");
const only = option("--only")?.split(",");
const write = args.includes("--write");

/** `[start, end]` seconds per source stem from the stock README's table. */
function usableWindows(): Map<string, [number, number]> {
  const readme = readFileSync(join(sourceDir, "README.md"), "utf8");
  const windows = new Map<string, [number, number]>();
  for (const line of readme.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    const match = cells[4]?.match(/^(\d+(?:\.\d+)?)\s*[–-]\s*(\d+(?:\.\d+)?)/);
    if (cells[1] && match) windows.set(cells[1], [Number(match[1]), Number(match[2])]);
  }
  return windows;
}

/** Grayscale frames of the window, cropped as the renderer crops. */
function grayFrames(tile: GalleryTile, window: [number, number]): { frames: Uint8Array[]; weights: Float32Array } {
  const input = join(sourceDir, `${tile.source}.mp4`);
  const target = GALLERY_SIZES[tile.aspect];
  const height = Math.round((WIDTH * target.height) / target.width / 2) * 2;
  const result = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-ss", String(window[0]), "-t", String(window[1] - window[0]), "-i", input, "-vf", `fps=${FPS},${cropFilter(tile, probe(input))},scale=${WIDTH}:${height}:flags=area,format=gray`, "-f", "rawvideo", "-"],
    { maxBuffer: 1 << 28 },
  );
  if (result.status !== 0) throw new Error(`${tile.id}: ${result.stderr}`);
  const bytes = new Uint8Array(result.stdout);
  const size = WIDTH * height;
  const frames: Uint8Array[] = [];
  for (let at = 0; at + size <= bytes.length; at += size) frames.push(bytes.subarray(at, at + size));
  const weights = new Float32Array(size);
  let total = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const dx = (x + 0.5) / WIDTH - 0.5;
      const dy = (y + 0.5) / height - 0.5;
      const weight = Math.exp(-(dx * dx + dy * dy) / (2 * 0.3 * 0.3));
      weights[y * WIDTH + x] = weight;
      total += weight;
    }
  }
  for (let i = 0; i < size; i++) weights[i] = (weights[i] ?? 0) / total;
  return { frames, weights };
}

/**
 * How different two frames look: the weighted mean absolute difference plus the weighted share of pixels that differ
 * clearly (more than 24 grey levels, in percent), since a moved hand or face is a ghost even when most of the frame matches.
 */
function diff(a: Uint8Array, b: Uint8Array, weights: Float32Array): number {
  let mean = 0;
  let area = 0;
  for (let i = 0; i < weights.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    mean += d * (weights[i] ?? 0);
    if (d > 24) area += weights[i] ?? 0;
  }
  return mean + 20 * area;
}

interface Choice {
  index: number;
  frames: number;
  score: number;
  /** Seam jump of a plain cut, and the double image of the chosen dissolve at its middle. */
  cut: number;
  middle: number;
}

function best(frames: Uint8Array[], weights: Float32Array): Choice[] {
  const last = frames.length - LOOP - Math.max(...DISSOLVES);
  const choices: Choice[] = [];
  for (let index = 0; index <= last; index++) {
    const cut = diff(frames[index + LOOP - 1]!, frames[index]!, weights);
    const options: Choice[] = [{ index, frames: 0, score: 0.5 * cut, cut, middle: cut }];
    for (const n of DISSOLVES.slice(1)) {
      let peak = 0;
      let middle = 0;
      for (let k = 0; k < n; k++) {
        const w = (k + 0.5) / n;
        const ghost = 2 * Math.min(w, 1 - w) * diff(frames[index + k]!, frames[index + LOOP + k]!, weights);
        peak = Math.max(peak, ghost);
        if (k === Math.floor(n / 2)) middle = ghost;
      }
      options.push({ index, frames: n, score: 0.5 * peak * (0.5 + n / 24), cut, middle });
    }
    const dissolves = options.slice(1);
    const cheapest = Math.min(...dissolves.map((o) => o.score));
    // Among dissolves about as cheap as the best, the longest: a gradual blend of a good match reads smoother than a quick one.
    const dissolve = dissolves.filter((o) => o.score <= cheapest * 1.12 + 0.05).reduce((a, b) => (b.frames > a.frames ? b : a));
    choices.push(cut <= CUT_OK ? options[0]! : dissolve);
  }
  return choices.sort((a, b) => a.score - b.score);
}

const windows = usableWindows();

/** `--screen`: the best loop score of every source in the README (centre crop: 9:16 for portrait files, 1:1 for wide), to find replacements. */
if (args.includes("--screen")) {
  for (const [source, window] of windows) {
    const size = probe(join(sourceDir, `${source}.mp4`));
    const tile = { id: source, source, aspect: size.height > size.width ? "9:16" : "1:1", focus: { x: 0.5, y: 0.5 } } as GalleryTile;
    const { frames, weights } = grayFrames(tile, window);
    if (frames.length < LOOP + 12) continue;
    const choice = best(frames, weights)[0]!;
    const used = GALLERY_TILES.find((t) => t.source === source);
    console.log(`${source.padEnd(18)} ${tile.aspect}  window ${window[0]}-${window[1]}  best start ${(window[0] + choice.index / FPS).toFixed(3)}  score ${choice.score.toFixed(2)}  ${used ? `used by ${used.id}` : ""}`);
  }
  process.exit(0);
}

const results: { tile: GalleryTile; start: number; dissolve: number; choice: Choice; before: number }[] = [];
for (const tile of GALLERY_TILES.filter((t) => !only || only.includes(t.id))) {
  const window = windows.get(tile.source);
  if (!window) throw new Error(`${tile.id}: ${tile.source} is not in the stock README`);
  const { frames, weights } = grayFrames(tile, window);
  const choices = best(frames, weights);
  const choice = choices[0]!;
  const start = Math.round((window[0] + choice.index / FPS) * 1000) / 1000;
  const dissolve = Math.round((choice.frames / FPS) * 100) / 100;
  const current = choices.find((c) => Math.abs(window[0] + c.index / FPS - tile.start) < 0.5 / FPS);
  results.push({ tile, start, dissolve, choice, before: current?.score ?? Number.NaN });
  console.log(
    `${tile.id.padEnd(18)} window ${window[0]}-${window[1]}  start ${start.toFixed(3)}  dissolve ${dissolve.toFixed(2)} s (${choice.frames} frames)  score ${choice.score.toFixed(2)}  cut jump ${choice.cut.toFixed(2)}  mid ghost ${choice.middle.toFixed(2)}  (was start ${tile.start}: ${Number.isNaN(current?.score ?? Number.NaN) ? "n/a" : current!.score.toFixed(2)})`,
  );
}

if (write) {
  const file = fileURLToPath(new URL("../../web/app/(home)/_landing/sections/gallery-tiles.ts", import.meta.url));
  let source = readFileSync(file, "utf8");
  for (const { tile, start, dissolve } of results) {
    const pattern = new RegExp(`(id: "${tile.id}"[\\s\\S]*?\\n    start: )[0-9.]+(,\\n    dissolve: )[0-9.]+`);
    if (!pattern.test(source)) throw new Error(`${tile.id}: start/dissolve lines not found`);
    source = source.replace(pattern, `$1${start}$2${dissolve}`);
  }
  writeFileSync(file, source);
  console.log(`wrote ${results.length} tiles to ${file}`);
}
