/**
 * Records the Graphics panel's template previews (motion-graphics spec 2.9): a short clip of each template's intro into
 * its hold (`public/motion-graphics/<id>.mp4`) and a poster at the hold (`<id>.webp`), and writes
 * `app/(app)/_shared/motion-graphic-previews.json`.
 *
 * Each frame is the family program's graphic painted by the Studio's scene painter on the dev-only
 * `/prototype/motion-graphics` page, stepped to an exact time. Framing, timing and backdrops live in
 * `app/(app)/_shared/motion-graphic-preview-frame.ts`. Needs the web dev server, Google Chrome and ffmpeg with libx264
 * and libwebp. Serve the page from a checkout nobody is editing (a dev server hot-reloads on any edit and the take is
 * rejected), on its own port, with CI=1: `CI=1 bun run --cwd apps/web dev:preview -- -p 3109`.
 *
 *   bun run --cwd apps/web graphics:render -- --stale        templates whose preview is missing or out of date (the default)
 *   bun run --cwd apps/web graphics:render -- --all          every catalogue template
 *   bun run --cwd apps/web graphics:render -- big-number-classic   these templates
 *   options: --base http://localhost:3109  --jobs 2  CHROME=/path/to/chrome
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type GraphicTemplateSpec, motionGraphicTemplates } from "@narriflow/validators";
import { MOTION_GRAPHIC_PREVIEW_FRAME as FRAME } from "../../app/(app)/_shared/motion-graphic-preview-frame";
import type { MotionGraphicPreviewEntry } from "../../app/(app)/_shared/motion-graphic-previews";
import { captionCardAssetHash } from "../caption-cards/asset-hash";
import { captureCardFrame, PAINTED, Reloaded } from "../caption-cards/capture";
import { type Browser, launchBrowser, run } from "../headless-chrome";
import { motionGraphicPreviewSourceHash } from "./source-hash";

const WEB = join(import.meta.dir, "../..");
const OUT = join(WEB, "public/motion-graphics");
const MANIFEST = join(WEB, "app/(app)/_shared/motion-graphic-previews.json");
/** A clip over `FRAME.maxClipBytes` is re-encoded at the next quality step until it fits. */
const CRF_STEPS = [26, 28, 30, 32, 34, 36, 38, 40];

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args.splice(at, 2)[1]! : fallback;
};
const flag = (name: string) => {
  const at = args.indexOf(`--${name}`);
  if (at >= 0) args.splice(at, 1);
  return at >= 0;
};
const base = option("base", "http://localhost:3109");
const jobs = Number(option("jobs", "2"));
const all = flag("all");
flag("stale");

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { previews: Record<string, MotionGraphicPreviewEntry> };
const stale = (template: GraphicTemplateSpec) =>
  manifest.previews[template.id]?.hash !== motionGraphicPreviewSourceHash(template) || !existsSync(join(OUT, `${template.id}.mp4`)) || !existsSync(join(OUT, `${template.id}.webp`));
const wanted = args.length > 0 ? motionGraphicTemplates.filter((template) => args.includes(template.id)) : all ? [...motionGraphicTemplates] : motionGraphicTemplates.filter(stale);
if (args.length > 0 && wanted.length !== args.length) throw new Error(`not a catalogue template: ${args.filter((id) => !motionGraphicTemplates.some((template) => template.id === id)).join(", ")}`);
if (wanted.length === 0) {
  console.log("Every motion graphic preview is up to date.");
  writeManifest();
  process.exit(0);
}

const CONTROL = "__graphic";

async function recordWithRetries(browser: Browser, template: GraphicTemplateSpec): Promise<MotionGraphicPreviewEntry> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await record(browser, template);
    } catch (error) {
      const message = (error as Error).message;
      const transient = error instanceof Reloaded || /navigated or closed|never became ready/.test(message);
      if (!transient || attempt >= 4) throw error;
      console.log(`${template.id}: retrying (${message.slice(0, 80)})`);
    }
  }
}

async function record(browser: Browser, template: GraphicTemplateSpec): Promise<MotionGraphicPreviewEntry> {
  const { evaluate, send } = browser;
  const frames = mkdtempSync(join(tmpdir(), `motion-graphic-${template.id}-`));
  try {
    await send("Page.navigate", { url: `${base}/prototype/motion-graphics?template=${encodeURIComponent(template.id)}` });
    // Ready: the control is up (the graphic is built from loaded faces and timed) and the fonts have settled.
    const deadline = Date.now() + 120_000;
    for (;;) {
      const state = await evaluate<{ ready: boolean; error: string | null }>(
        `({ ready: document.visibilityState === "visible" && !!window.${CONTROL} && document.fonts.status === "loaded", error: document.querySelector("[data-preview-error]")?.textContent ?? null })`,
      ).catch(() => ({ ready: false, error: null }));
      if (state.error) throw new Error(`${template.id}: ${state.error}`);
      if (state.ready) break;
      if (Date.now() > deadline) throw new Error(`${template.id}: the preview never became ready`);
      await Bun.sleep(100);
    }
    // Keep devtools out of the image. captureCardFrame still rejects errors inside the portal, even when hidden.
    await evaluate(`(() => { const style = document.createElement("style"); style.textContent = "nextjs-portal { display: none !important; }"; document.head.append(style); })()`);
    await evaluate(`document.fonts.ready.then(() => ${PAINTED})`);
    const { clipSec, posterSec, settled } = await evaluate<{ clipSec: number; posterSec: number; settled: boolean }>(
      `({ clipSec: window.${CONTROL}.clipSec, posterSec: window.${CONTROL}.posterSec, settled: window.${CONTROL}.settled })`,
    );
    if (!settled) console.warn(`${template.id}: never holds still; the poster is its midpoint`);
    const box = await evaluate<{ x: number; y: number; width: number; height: number }>(
      `(() => { const r = document.querySelector("[data-preview-frame]").getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
    );
    // A hot reload or remount replaces the control: each frame checks the one this take tagged is still up.
    const take = crypto.randomUUID();
    await evaluate(`(window.${CONTROL}.run = "${take}")`);
    const shoot = async (seconds: number, file: string) => writeFileSync(file, await captureCardFrame(browser, template.id, take, seconds, box, CONTROL));
    const count = Math.round(clipSec * FRAME.fps);
    for (let frame = 0; frame < count; frame++) await shoot(frame / FRAME.fps, join(frames, `${String(frame).padStart(5, "0")}.png`));
    await shoot(posterSec, join(frames, "poster.png"));
    // Test the painted layers, not the stacks: a compact stack is a zero-size container its layers overflow.
    const drawn = await evaluate<boolean>(
      `[...document.querySelectorAll("[data-scene-piece] [data-scene-layer]")].some((el) => getComputedStyle(el).visibility !== "hidden" && el.getBoundingClientRect().width > 0)`,
    );
    if (!drawn) throw new Error(`${template.id}: nothing is drawn at the poster (${posterSec}s)`);

    // Finish both encodes before replacing either published asset. A rejected take keeps the previous pair intact.
    const video = join(frames, `${template.id}.mp4`);
    const poster = join(frames, `${template.id}.webp`);
    const scale = `scale=${FRAME.width}:${FRAME.height}:flags=lanczos`;
    for (const crf of CRF_STEPS) {
      await run("ffmpeg", [
        "-y", "-loglevel", "error", "-framerate", String(FRAME.fps), "-i", join(frames, "%05d.png"), "-vf", scale,
        "-c:v", "libx264", "-preset", "veryslow", "-crf", String(crf), "-pix_fmt", "yuv420p", "-profile:v", "high",
        "-g", String(count), "-movflags", "+faststart", "-an", video,
      ]);
      if (statSync(video).size <= FRAME.maxClipBytes) break;
    }
    if (statSync(video).size > FRAME.maxClipBytes) throw new Error(`${template.id}: the clip is ${statSync(video).size} bytes even at CRF ${CRF_STEPS.at(-1)}`);
    await run("ffmpeg", ["-y", "-loglevel", "error", "-i", join(frames, "poster.png"), "-vf", scale, "-c:v", "libwebp", "-quality", "85", poster]);
    const assetHash = captionCardAssetHash(video, poster);
    console.log(`${template.id}: ${count} frames (${clipSec.toFixed(2)} s), clip ${(statSync(video).size / 1024).toFixed(1)} KB, poster ${(statSync(poster).size / 1024).toFixed(1)} KB at ${posterSec.toFixed(2)} s`);
    renameSync(video, join(OUT, `${template.id}.mp4`));
    renameSync(poster, join(OUT, `${template.id}.webp`));
    return { hash: motionGraphicPreviewSourceHash(template), assetHash };
  } finally {
    rmSync(frames, { recursive: true, force: true });
  }
}

/** Written after every preview, so an interrupted run keeps what it recorded. Templates that left the catalogue lose their entry and files. */
function writeManifest() {
  for (const id of Object.keys(manifest.previews)) {
    if (motionGraphicTemplates.some((template) => template.id === id)) continue;
    delete manifest.previews[id];
    rmSync(join(OUT, `${id}.mp4`), { force: true });
    rmSync(join(OUT, `${id}.webp`), { force: true });
  }
  const sorted = Object.fromEntries(Object.entries(manifest.previews).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(MANIFEST, `${JSON.stringify({ previews: sorted }, null, 2)}\n`);
}

mkdirSync(OUT, { recursive: true });
const queue = [...wanted];
const failures: string[] = [];
try {
  await Promise.all(
    Array.from({ length: Math.min(jobs, queue.length) }, async () => {
      const browser = await launchBrowser({ width: FRAME.width + 40, height: FRAME.height + 40 });
      try {
        for (let template = queue.shift(); template; template = queue.shift()) {
          try {
            manifest.previews[template.id] = await recordWithRetries(browser, template);
            writeManifest();
          } catch (error) {
            failures.push(`${template.id}: ${(error as Error).message}`);
          }
        }
      } finally {
        browser.close();
      }
    }),
  );
} finally {
  writeManifest();
}
if (failures.length > 0) {
  console.error(`Failed:\n${failures.join("\n")}`);
  process.exit(1);
}
