import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { motionGraphicTemplateDurationSec, motionGraphicTemplates, studioMotionGraphicSchema } from "@narriflow/validators";
import { assTime } from "../src/ass-format";
import { type MotionGraphicStage, motionGraphicStageFilters } from "../src/composition-ffmpeg-adapter";
import { renderMotionGraphicTrack } from "../src/motion-graphic-ass";
import { readExifOrientation } from "../src/motion-graphic-images";

/**
 * Contact sheets of Motion Graphic templates through the real export path: the render's writer
 * (`renderMotionGraphicTrack`: the family program built with HarfBuzz measurement, written by the
 * Scene Style writer on the render's frames) and the render's stage filters (`motionGraphicStageFilters`:
 * each run's `ass=` burn by FFmpeg + libass, then its image overlays), no browser. One strip per template
 * and aspect: the intro, the hold and the outro, each frame labelled with its time.
 *
 *   bun apps/media/scripts/motion-graphic-sheet.ts [--out dir] [--times 100,300,...] [--seconds 4] [--field key=value ...] [--image slot=path ...] [--suffix name] [templateId ...]
 *
 * `--image` uploads a local image into an image slot (as a render's resolved upload).
 * Defaults: every catalogue template, its default duration, `/private/tmp/claude-501/mg-sheets`. The
 * backdrop is one still gradient per aspect; only the picked frames are rendered by libass.
 * `--times` are ms from the graphic's start; negative values count back from its end.
 */

const FPS = 30;
const ASPECTS = [
  { name: "9x16", width: 1080, height: 1920 },
  { name: "1x1", width: 1080, height: 1080 },
  { name: "16x9", width: 1920, height: 1080 },
] as const;

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(name);
  if (at === -1) return undefined;
  const [value] = args.splice(at, 2).slice(1);
  return value;
};
const outDir = resolve(option("--out") ?? "/private/tmp/claude-501/mg-sheets");
const timesOption = option("--times");
const secondsOption = option("--seconds");
const suffix = option("--suffix");
const fields: Record<string, string> = {};
for (let value = option("--field"); value !== undefined; value = option("--field")) {
  const at = value.indexOf("=");
  fields[value.slice(0, at)] = value.slice(at + 1).replaceAll("\\n", "\n");
}
const images: Record<string, { reference: { kind: "visual_asset"; id: string; fingerprint: string }; path: string }> = {};
for (let value = option("--image"); value !== undefined; value = option("--image")) {
  const at = value.indexOf("=");
  const index = Object.keys(images).length + 1;
  images[value.slice(0, at)] = { reference: { kind: "visual_asset", id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, fingerprint: "ab".repeat(32) }, path: resolve(value.slice(at + 1)) };
}
const imagePaths = new Map<string, { path: string; orientation: number }>(
  await Promise.all(Object.values(images).map(async (image) => [`${image.reference.id}:${image.reference.fingerprint}`, { path: image.path, orientation: await readExifOrientation(image.path) }] as const)),
);
const ids = args.length > 0 ? args : motionGraphicTemplates.map((template) => template.id);
// Intro steps, the hold, then the outro counted back from the end.
const times = (timesOption ?? "0,120,240,360,480,600,-1800,-240,-150,-60").split(",").map(Number);

function labelEvent(index: number, label: string, durationMs: number, height: number): string {
  const frameMs = 1000 / FPS;
  const at = Math.round(((index < 0 ? durationMs + index : index) / frameMs)) * frameMs;
  return `Dialogue: 999,${assTime(at / 1000)},${assTime((at + frameMs) / 1000)},Caption,,0,0,0,,{\\an1\\pos(24,${height - 24})\\fnInter\\fs44\\1c&HFFFFFF&\\3c&H000000&\\bord3\\shad0}${label}`;
}

mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "motion-graphic-sheet-"));

/** The gradient backdrop of one aspect, drawn once (a still image: the gradient does not move). */
const backdrops = new Map<string, string>();
function backdrop(canvas: (typeof ASPECTS)[number]): string {
  const known = backdrops.get(canvas.name);
  if (known) return known;
  const path = join(work, `backdrop-${canvas.name}.png`);
  const source = `gradients=s=${canvas.width}x${canvas.height}:c0=0x1C2541:c1=0x8FA3B8:c2=0xE9C46A:c3=0x2A9D8F:nb_colors=4:type=radial:speed=0:seed=7`;
  ffmpeg(["-f", "lavfi", "-i", source, "-frames:v", "1", path], path);
  backdrops.set(canvas.name, path);
  return path;
}

function ffmpeg(argv: string[], out: string): void {
  const run = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...argv], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`ffmpeg failed for ${out}: ${run.stderr}`);
}

/**
 * Burns `stage` (the render's motion-graphic stage: scripts, then image overlays) on the backdrop at the
 * frame numbers `picks` only, then `after`, into `out`. Frames are picked before libass and the backdrop
 * is composited after the pick, so a 30 s graphic costs what its picked frames cost (a blank frame per
 * other frame: a memset, no gradient, no ASS render). The picked frames keep their timestamps, so the
 * stage's time-keyed image expressions see the render's clock.
 */
function burn(stage: MotionGraphicStage, canvas: (typeof ASPECTS)[number], durationMs: number, picks: readonly number[], after: string, out: string): void {
  const select = picks.map((n) => `eq(n,${n})`).join("+");
  const graph = [
    `color=c=black:s=${canvas.width}x${canvas.height}:r=${FPS}:d=${durationMs / 1000},select='${select}'[frames]`,
    // The render burns graphics into 4:2:0 video.
    `[frames][0:v]overlay=eof_action=repeat,format=yuv420p[base]`,
    ...motionGraphicStageFilters(stage, "[base]", "[staged]", "sheet"),
    `[staged]${after}`,
  ].join(";");
  ffmpeg(["-i", backdrop(canvas), "-filter_complex", graph, "-frames:v", "1", "-fps_mode", "passthrough", out], out);
}

const written: string[] = [];
for (const id of ids) {
  const template = motionGraphicTemplates.find((candidate) => candidate.id === id);
  if (!template) throw new Error(`Unknown template ${id}`);
  const durationMs = Number(secondsOption ?? motionGraphicTemplateDurationSec(template)) * 1000;
  const frames = times.map((t) => Math.min(durationMs - 1, Math.max(0, t < 0 ? durationMs + t : t)));
  for (const canvas of ASPECTS) {
    const value = studioMotionGraphicSchema.parse({
      id: "sheet", templateId: template.id, startSec: 0, endSec: durationMs / 1000,
      centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: template.defaults.scale ?? 1, fields,
      images: Object.fromEntries(Object.entries(images).map(([slot, image]) => [slot, image.reference])),
    });
    const track = renderMotionGraphicTrack({
      layers: [{ id: "sheet", kind: "motion_graphic", activeRange: { startSec: 0, endSec: durationMs / 1000 }, destination: { x: 0, y: 0, ...canvas }, rotationDeg: 0, opacity: 1, zIndex: 35, value }],
      canvas,
      frameRate: { numerator: FPS, denominator: 1 },
    });
    if (!track.runs.some((run) => run.ass.includes("Dialogue:") || run.images.length > 0)) throw new Error(`No build for ${id}`);
    for (const glyph of track.omitted) console.warn(`${id}: no glyph for ${glyph.codePoint}`);
    const labels = frames.map((t, index) => labelEvent(t, `${times[index]! < 0 ? `end${times[index]}` : times[index]} ms`, durationMs, canvas.height));
    // The stage as a render writes it, then one last script of time labels on top.
    const labelsPath = join(work, `${id}-${canvas.name}-labels.ass`);
    writeFileSync(labelsPath, `${track.runs[0]!.ass.split("[Events]")[0]}[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${labels.join("\n")}\n`);
    const stage: MotionGraphicStage = {
      runs: [
        ...track.runs.map((run, index) => {
          const assPath = join(work, `${id}-${canvas.name}-${index}.ass`);
          writeFileSync(assPath, run.ass);
          return { assPath, images: run.images.map((overlay) => ({ overlay, imagePath: imagePaths.get(overlay.sourceKey)!.path, orientation: imagePaths.get(overlay.sourceKey)!.orientation })) };
        }),
        { assPath: labelsPath, images: [] },
      ],
    };
    const name = `${id}${suffix ? `-${suffix}` : ""}-${canvas.name}`;
    const out = join(outDir, `${name}.png`);
    const hold = join(outDir, `${name}-hold.png`);
    const scale = canvas.width > canvas.height ? 0.3 : 0.4;
    const holdFrame = Math.round((durationMs * 0.5 * FPS) / 1000);
    burn(stage, canvas, durationMs, frames.map((t) => Math.round((t * FPS) / 1000)), `scale=iw*${scale}:ih*${scale},tile=${frames.length}x1:padding=6:color=0x111111`, out);
    burn(stage, canvas, durationMs, [holdFrame], "null", hold);
    written.push(out, hold);
  }
}
console.log(written.join("\n"));
