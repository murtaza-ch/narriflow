/**
 * Studio painter vs export, side by side (motion graphics ticket 11). For the paint-parity probes, the two
 * reference Motion Graphics and a sample of Scene Styles, each at a few times: the export (the real ASS writer
 * burned by FFmpeg + libass on flat grey) | the Studio (the real `CaptionSceneLayers` on
 * `/prototype/caption-parity`, flat grey, headless Chrome) | their difference (×4), with the mean absolute
 * difference over the pixels either frame inked.
 *
 *   bun apps/media/scripts/painter-parity.ts --label before|after [--studio http://localhost:3290] [--out dir] [--templates id,id]
 *
 * Needs `bunx next dev -p 3290` in apps/web. Writes `<out>/<label>/<case>.png` (default out
 * `/private/tmp/claude-501/mg-sheets/11`) and `<out>/<label>/summary.json`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { PAINT_PROBE_CELLS, PAINT_PROBES_CANVAS, paintProbesScene, type CaptionScene } from "@narriflow/caption-scene";
import { buildMotionGraphic } from "@narriflow/motion-graphics";
import { type CaptionSceneName, DEFAULT_CAPTION_PRESET, motionGraphicTemplates } from "@narriflow/validators";
import { assScript } from "../src/caption-ass";
import { SceneMeasurer, sceneEvents } from "../src/caption-scene-ass";
import { sceneDemo } from "./caption-scene-demo";
import { renderAssRaw, type RawFrame } from "./caption-scene-probe";
import { studioShot } from "./caption-scene-triptych";

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1]!;
};
const label = option("--label", "after");
const studio = option("--studio", "http://localhost:3290");
const outDir = join(option("--out", "/private/tmp/claude-501/mg-sheets/11"), label);
const FLAT = 0x70;
const CANVAS = { width: 1080, height: 1920 };
const templateFilter = option("--templates", "");
const SCENE_STYLES: readonly CaptionSceneName[] = ["orbit", "wonky", "labels", "lyrics", "boom", "liquid"];

mkdirSync(outDir, { recursive: true });
const work = join(outDir, ".work");
mkdirSync(work, { recursive: true });

function exportFrame(scene: CaptionScene, measurer: SceneMeasurer, tMs: number): RawFrame {
  const ass = assScript(sceneEvents(scene, measurer, { canvas: CANVAS }), CANVAS, DEFAULT_CAPTION_PRESET);
  return renderAssRaw({ ass, width: CANVAS.width, height: CANVAS.height, tMs, background: "0x707070" });
}

async function decode(path: string): Promise<RawFrame> {
  const { data, info } = await sharp(path).removeAlpha().resize(CANVAS.width, CANVAS.height, { fit: "cover", position: "left top" }).raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8Array(data) };
}

/** Mean absolute difference (0..255) over the pixels either frame inked, inside `box` (default: the frame). */
function difference(a: RawFrame, b: RawFrame, box = { x1: 0, y1: 0, x2: a.width, y2: a.height }): { mae: number; pixels: number } {
  let total = 0;
  let pixels = 0;
  for (let y = box.y1; y < box.y2; y++) {
    for (let x = box.x1; x < box.x2; x++) {
      const at = (y * a.width + x) * 3;
      let diff = 0;
      let inked = false;
      for (let c = 0; c < 3; c++) {
        diff += Math.abs(a.data[at + c]! - b.data[at + c]!);
        if (Math.abs(a.data[at + c]! - FLAT) > 8 || Math.abs(b.data[at + c]! - FLAT) > 8) inked = true;
      }
      if (inked) {
        total += diff / 3;
        pixels++;
      }
    }
  }
  return { mae: pixels ? Math.round((total / pixels) * 100) / 100 : 0, pixels };
}

async function sideBySide(name: string, exported: RawFrame, painted: RawFrame): Promise<string> {
  const diff = new Uint8Array(exported.data.length);
  for (let at = 0; at < diff.length; at++) diff[at] = Math.min(255, Math.abs(exported.data[at]! - painted.data[at]!) * 4);
  const half = async (frame: RawFrame | Uint8Array) => {
    const data = frame instanceof Uint8Array ? frame : frame.data;
    return sharp(Buffer.from(data), { raw: { width: CANVAS.width, height: CANVAS.height, channels: 3 } }).resize(CANVAS.width / 2, CANVAS.height / 2).png().toBuffer();
  };
  const output = join(outDir, `${name}.png`);
  await sharp({ create: { width: (CANVAS.width / 2) * 3 + 16, height: CANVAS.height / 2, channels: 3, background: "#111111" } })
    .composite([
      { input: await half(exported), left: 0, top: 0 },
      { input: await half(painted), left: CANVAS.width / 2 + 8, top: 0 },
      { input: await half(diff), left: CANVAS.width + 16, top: 0 },
    ])
    .png()
    .toFile(output);
  return output;
}

const summary: Record<string, unknown>[] = [];
async function compare(name: string, scene: CaptionScene, measurer: SceneMeasurer, tMs: number, url: string, cells?: readonly { id: string; x: number; y: number }[]) {
  const exported = exportFrame(scene, measurer, tMs);
  const shot = join(work, `${name}.png`);
  studioShot({ url, output: shot });
  const painted = await decode(shot);
  const file = await sideBySide(name, exported, painted);
  const row: Record<string, unknown> = { case: name, t: tMs, ...difference(exported, painted), file };
  if (cells) row.cells = Object.fromEntries(cells.map((cell) => [cell.id, difference(exported, painted, { x1: cell.x, y1: cell.y, x2: cell.x + 540, y2: cell.y + 480 })]));
  summary.push(row);
  console.log(JSON.stringify(row));
}

const fresh = () => new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), null, true);

// 1. The probes.
if (PAINT_PROBES_CANVAS.width !== CANVAS.width || PAINT_PROBES_CANVAS.height !== CANVAS.height) throw new Error("probe canvas changed");
await compare("probes", paintProbesScene(), fresh(), 0, `${studio}/prototype/caption-parity?probe=1&t=0`, PAINT_PROBE_CELLS);

// 2. The reference Motion Graphics, default and with a typed reply.
const graphicCases = [
  ...motionGraphicTemplates
    .filter((template) => !templateFilter || templateFilter.split(",").includes(template.id))
    .map((template) => ({ id: template.id, suffix: "", fields: {} as Record<string, string> })),
  { id: "reply-to-comment-classic", suffix: "-reply", fields: { reply: "Start with a clear hook, then cut every pause." } },
];
for (const { id, suffix, fields } of graphicCases) {
  // Times on the export's 30 fps frame grid (the export renders at frame times only).
  for (const t of [233, 467, 2000, 3833]) {
    const measurer = fresh();
    const template = motionGraphicTemplates.find((candidate) => candidate.id === id)!;
    const built = buildMotionGraphic(
      { id: "sheet", templateId: id, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: template.defaults.scale ?? 1, fields, images: {}, fonts: {}, colours: {} },
      { canvas: CANVAS, measure: measurer.measure, fromMs: 0, toMs: 4000, zBase: 0 },
    )!;
    await compare(`${id}${suffix}-${t}`, { pieces: built.pieces }, measurer, t, `${studio}/prototype/caption-parity?graphic=${id}&t=${t}&duration=4000&fields=${encodeURIComponent(JSON.stringify(fields))}`);
  }
}

// 3. Scene Styles: shadowed, blurred, scaled and equal-z heavy ones, a quarter, half and three quarters through the demo.
for (const name of SCENE_STYLES) {
  const demo = sceneDemo(name, { canvas: CANVAS });
  for (const share of [0.25, 0.5, 0.75]) {
    const t = Math.round((Math.round((demo.durationMs * share * 30) / 1000) * 1000) / 30);
    await compare(`${name}-${t}`, demo.scene, demo.measurer, t, `${studio}/prototype/caption-parity?scene=${name}&t=${t}&bg=flat`);
  }
}

writeFileSync(join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
console.log(join(outDir, "summary.json"));
