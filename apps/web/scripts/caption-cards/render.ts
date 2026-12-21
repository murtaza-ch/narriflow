/**
 * Records the caption preset cards' samples as looping clips (`public/caption-cards/<preset>.mp4`) and posters
 * (`<preset>.webp`), and writes `app/(app)/_shared/caption-card-clips.json`.
 *
 * Each frame is the real painter's drawing on the dev-only `/prototype/caption-cards` page, stepped to an exact time,
 * so a clip shows what the live card drew. Needs the web dev server (`bun run --cwd apps/web dev`), Google Chrome and
 * ffmpeg with libx264 and libwebp. Use a dedicated, unedited checkout and start its dev server with CI=1 to
 * suppress informational devtools panels. Build/runtime error dialogs still abort the recording.
 *
 *   bun run --cwd apps/web cards:render -- --stale        presets whose clip is missing or out of date (the default)
 *   bun run --cwd apps/web cards:render -- --all          every carded preset
 *   bun run --cwd apps/web cards:render -- ledge bento    these presets
 *   options: --base http://localhost:3000  --jobs 2  CHROME=/path/to/chrome
 *
 * `--landing` records the landing's 9:16 tiles instead (400×712, same sample, fps and encoding) into
 * `public/landing/v6/caption-cards/` for the presets in `app/(home)/_landing/hero/features/caption-presets.ts`. It
 * writes no manifest: by default it records the presets whose pair is missing, `--all` every one, or the named ones.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPTION_PRESETS, type NamedCaptionPreset } from "@narriflow/validators";
import { presetHasCardClip, type CaptionCardClipEntry } from "../../app/(app)/_shared/caption-card-clips";
import { CARD_FPS, CARD_WIDTH, captionCardSourceHash } from "./source-hash";
import { captureCardFrame, PAINTED, Reloaded } from "./capture";
import { captionCardAssetHash } from "./asset-hash";
import { type Browser, launchBrowser, run } from "../headless-chrome";

const WEB = join(import.meta.dir, "../..");
const landing = process.argv.includes("--landing");
const OUT = join(WEB, landing ? "public/landing/v6/caption-cards" : "public/caption-cards");
const MANIFEST = join(WEB, "app/(app)/_shared/caption-card-clips.json");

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
const base = option("base", "http://localhost:3000");
const jobs = Number(option("jobs", "2"));
const all = flag("all");
flag("stale");
flag("landing");

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { cards: Record<string, CaptionCardClipEntry> };
const carded = CAPTION_PRESETS.filter((named) => presetHasCardClip(named.preset));
// Landing tiles: the presets its Captions scene lists (imported only here, so the Studio run does not depend on it).
const landingIds = landing
  ? (await import("../../app/(home)/_landing/hero/features/caption-presets")).PRESET_GROUPS.flatMap((group) => group.presets.map((preset) => preset.id))
  : [];
const unknown = landingIds.filter((id) => !carded.some((named) => named.id === id));
if (unknown.length > 0) throw new Error(`the landing lists presets without a card: ${unknown.join(", ")}`);
const recordable = landing ? carded.filter((named) => landingIds.includes(named.id)) : carded;
const missing = (named: NamedCaptionPreset) => !existsSync(join(OUT, `${named.id}.mp4`)) || !existsSync(join(OUT, `${named.id}.webp`));
const stale = (named: NamedCaptionPreset) => (!landing && manifest.cards[named.id]?.hash !== captionCardSourceHash(named)) || missing(named);
const wanted = args.length > 0 ? recordable.filter((named) => args.includes(named.id)) : all ? recordable : recordable.filter(stale);
if (args.length > 0 && wanted.length !== args.length) throw new Error(`not a carded preset: ${args.filter((id) => !recordable.some((named) => named.id === id)).join(", ")}`);
if (wanted.length === 0) {
  console.log("Every card clip is up to date.");
  process.exit(0);
}

// ─── Recording ───────────────────────────────────────────────────────────────

/** A reload, a page that navigated away, or one that never got ready (a reload mid-load) is retried; anything else is a real failure. */
async function recordWithRetries(browser: Browser, named: NamedCaptionPreset): Promise<CaptionCardClipEntry> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await record(browser, named);
    } catch (error) {
      const message = (error as Error).message;
      const transient = error instanceof Reloaded || /navigated or closed|never became ready/.test(message);
      if (!transient || attempt >= 4) throw error;
      console.log(`${named.id}: retrying (${message.slice(0, 80)})`);
    }
  }
}

async function record(browser: Browser, named: NamedCaptionPreset): Promise<CaptionCardClipEntry> {
  const { evaluate, send } = browser;
  const frames = mkdtempSync(join(tmpdir(), `caption-card-${named.id}-`));
  try {
    await send("Page.navigate", { url: `${base}/prototype/caption-cards?card=${encodeURIComponent(named.id)}&w=${CARD_WIDTH}${landing ? "&ratio=9:16" : ""}` });
    // Ready: the control is up, the backdrop and fonts have loaded, and the painter has drawn its caption (scene pieces or
    // block words: fonts can report loaded before a painter has asked for its faces).
    const deadline = Date.now() + 120_000;
    for (;;) {
      const ready = await evaluate<boolean>(
        `(() => { const c = window.__card; const img = document.querySelector("[data-card-frame] img");
          const drawn = document.querySelector(c?.scene ? "[data-scene-piece]" : "[data-caption-block-word]");
          return document.visibilityState === "visible" && !!c && !!img && img.complete && img.naturalWidth > 0 && document.fonts.status === "loaded" && !!drawn && (!c.scene || c.faces !== null); })()`,
      ).catch(() => false);
      if (ready) break;
      if (Date.now() > deadline) {
        const state = await evaluate<string>(
          `JSON.stringify((() => { const c = window.__card; const img = document.querySelector("[data-card-frame] img");
            return { control: !!c, img: img ? { complete: img.complete, width: img.naturalWidth, src: img.currentSrc } : null, fonts: document.fonts.status, faces: c?.faces ?? null }; })())`,
        ).catch((error) => String(error));
        throw new Error(`${named.id}: the card never became ready ${state}`);
      }
      await Bun.sleep(100);
    }
    // Keep devtools out of the image. captureCardFrame still rejects errors inside the portal, even when hidden.
    await evaluate(`(() => { const style = document.createElement("style"); style.textContent = "nextjs-portal { display: none !important; }"; document.head.append(style); })()`);
    await evaluate(`document.fonts.ready.then(() => ${PAINTED})`);
    const { loopSec, stillSec, faces } = await evaluate<{ loopSec: number; stillSec: number; faces: string[] | null }>(
      "({ loopSec: window.__card.loopSec, stillSec: window.__card.stillSec, faces: window.__card.faces })",
    );
    const box = await evaluate<{ x: number; y: number; width: number; height: number }>(
      `(() => { const r = document.querySelector("[data-card-frame]").getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`,
    );
    // The dev server hot-reloads on any edit in the checkout (other sessions edit too). A reload or remount replaces the
    // page's control and resets its painter, so each frame checks the control this recording tagged is still the one up.
    const take = crypto.randomUUID();
    await evaluate(`(window.__card.run = "${take}")`);
    const shoot = async (seconds: number, file: string) => {
      writeFileSync(file, await captureCardFrame(browser, named.id, take, seconds, box));
    };
    const count = Math.round(loopSec * CARD_FPS);
    for (let frame = 0; frame < count; frame++) await shoot(frame / CARD_FPS, join(frames, `${String(frame).padStart(5, "0")}.png`));
    // The shared still time serves both reduced-motion previews and recorded posters. Fail if it is empty so a
    // timing regression is fixed at the shared rule instead of silently choosing a different frame for posters.
    // A scene piece without a clip or blur is a 0×0 posed container, so its painted layers are what take up room.
    const drawnNow = () =>
      evaluate<boolean>(
        `(() => { const shown = (el) => { const cs = getComputedStyle(el); return cs.visibility !== "hidden" && Number(cs.opacity) > 0; };
          return [...document.querySelectorAll("[data-scene-piece], [data-caption-block-word]")].some((el) => shown(el) &&
            [el, ...el.querySelectorAll("*")].some((node) => { const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 && shown(node); })); })()`,
      );
    await shoot(stillSec, join(frames, "still.png"));
    if (!(await drawnNow())) throw new Error(`${named.id}: nothing is drawn at the shared still (${stillSec}s)`);

    // Finish both encodes before replacing either published asset. A rejected take keeps the previous pair intact.
    const video = join(frames, `${named.id}.mp4`);
    const poster = join(frames, `${named.id}.webp`);
    await run("ffmpeg", [
      "-y", "-loglevel", "error", "-framerate", String(CARD_FPS), "-i", join(frames, "%05d.png"),
      "-c:v", "libx264", "-preset", "slow", "-crf", "26", "-pix_fmt", "yuv420p", "-profile:v", "high",
      "-g", String(count), "-movflags", "+faststart", "-an", video,
    ]);
    await run("ffmpeg", ["-y", "-loglevel", "error", "-i", join(frames, "still.png"), "-c:v", "libwebp", "-quality", "82", poster]);
    const assetHash = captionCardAssetHash(video, poster);
    console.log(`${named.id}: ${count} frames, ${(statSync(video).size / 1024).toFixed(0)} KB clip`);
    renameSync(video, join(OUT, `${named.id}.mp4`));
    renameSync(poster, join(OUT, `${named.id}.webp`));
    return { hash: captionCardSourceHash(named), assetHash, faces: (faces ?? []) as CaptionCardClipEntry["faces"] };
  } finally {
    rmSync(frames, { recursive: true, force: true });
  }
}

/** Written after every clip, so an interrupted run keeps what it recorded. */
function writeManifest() {
  if (landing) return;
  // Presets that left the catalogue lose their entry.
  for (const id of Object.keys(manifest.cards)) if (!carded.some((named) => named.id === id)) delete manifest.cards[id];
  const sorted = Object.fromEntries(Object.entries(manifest.cards).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(MANIFEST, `${JSON.stringify({ cards: sorted }, null, 2)}\n`);
}

mkdirSync(OUT, { recursive: true });
const queue = [...wanted];
const failures: string[] = [];
try {
  await Promise.all(
    Array.from({ length: Math.min(jobs, queue.length) }, async () => {
      const browser = await launchBrowser({ width: CARD_WIDTH + 40, height: 600 });
      try {
        for (let named = queue.shift(); named; named = queue.shift()) {
          try {
            manifest.cards[named.id] = await recordWithRetries(browser, named);
            writeManifest();
          } catch (error) {
            failures.push(`${named.id}: ${(error as Error).message}`);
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
