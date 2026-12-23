import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compositionAssetRef, layoutEvidenceFixture } from "@narriflow/composition-plan";
import { clipPreparationBinding } from "@narriflow/services/clip-preparation-input";
import { clipPreparationEngineHash } from "@narriflow/services/clip-preparation-policy";
import { applyCaptionPresetLook, captionPresetSchema, DEFAULT_LAYOUT_PREFERENCES, editorDocumentSchema, getCaptionPresetById, studioEditsSchema } from "@narriflow/validators";
import { renderExecutionInputSchema } from "@narriflow/validators/render-execution";
import { renderGroup } from "../render-group";
import { createClipRenderAttempt } from "../tasks/clip-render-attempt-runtime";
import { productionWorkerProcessModule as worker } from "../worker-process";
import { packageFolderName } from "./names";

/**
 * The promise of the package, on real files: its layers put back together are the exported video. One clip is rendered
 * both ways through the production render group, and the package is read as an editor reads it, from its XML.
 */

const TITLE = "Keep / editing: this clip";
// Ten seconds is the shortest clip; the cut leaves five of them to render.
const SOURCE_SEC = 14, START = 2, END = 12, CUT = { startSec: 4, endSec: 9 }, EDITED = END - START - (CUT.endSec - CUT.startSec);
const STILL = { kind: "visual_asset" as const, id: crypto.randomUUID(), fingerprint: "1".repeat(64) };
const MUSIC = crypto.randomUUID(), EFFECT = crypto.randomUUID();
const FILES: Record<string, string> = { original: "original.mp4", still: "still.png", logo: "logo.png", music: "music.mp3", effect: "effect.wav" };
const signal = new AbortController().signal;
let root = "";

const run = async (command: string, args: string[]) => (await worker.execute({ command, args, signal, deadlineMs: 120_000, captureStdout: true })).stdout;
const ffmpeg = (args: string[]) => run("ffmpeg", ["-nostdin", "-hide_banner", "-loglevel", "error", "-y", ...args]);
const media = (name: string) => join(root, FILES[name]!);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "narriflow-package-parity-"));
  await ffmpeg(["-f", "lavfi", "-i", `gradients=s=1280x720:r=30:d=${SOURCE_SEC}:c0=0x1C2541:c1=0xE9C46A:c2=0x2A9D8F:nb_colors=3:seed=7:speed=0.05`, "-f", "lavfi", "-i", `testsrc2=s=320x180:r=30:d=${SOURCE_SEC}`,
    "-f", "lavfi", "-i", `aevalsrc='0.25*sin(2*PI*(200+20*floor(t))*t)':s=48000:d=${SOURCE_SEC}`, "-filter_complex", "[0][1]overlay=x=480+200*sin(t/2):y=300", "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv", "-ac", "2", "-c:a", "aac", media("original")]);
  await ffmpeg(["-f", "lavfi", "-i", "gradients=s=800x600:c0=0x5f0f40:c1=0xfb8b24:nb_colors=2:seed=3", "-frames:v", "1", media("still")]);
  await ffmpeg(["-f", "lavfi", "-i", "color=c=0x2563EB@0.9:s=600x200,format=rgba", "-frames:v", "1", media("logo")]);
  await ffmpeg(["-f", "lavfi", "-i", "aevalsrc='0.125*sin(2*PI*110*t)|0.125*sin(2*PI*165*t)':s=44100:d=3", "-c:a", "libmp3lame", media("music")]);
  await ffmpeg(["-f", "lavfi", "-i", "aevalsrc='0.5*sin(2*PI*900*t)*exp(-8*t)':s=44100:d=0.8", media("effect")]);
}, 60_000);
afterAll(() => rm(root, { recursive: true, force: true }));

const words = "Every caption sits on its own layer so an editor can move it".split(" ");
const step = (END - START) / words.length;
function clipDocument(layers: boolean) {
  return editorDocumentSchema.parse({
    version: 1, clipStartSec: START, clipEndSec: END, brollUrl: null, deletedRanges: [CUT], sceneBlocks: [], censorSegments: [],
    captionPreset: { ...applyCaptionPresetLook(captionPresetSchema.parse({ emojis: true }), getCaptionPresetById("headline")!), ...(layers ? {} : { visible: false }) },
    transcriptSlice: [{ index: 0, speaker: 0, speakerLabel: "Speaker 1", startSec: START, endSec: END, text: words.join(" "), confidence: 1,
      words: words.map((word, index) => ({ word, startSec: START + index * step, endSec: START + (index + 0.92) * step, confidence: 1 })) }],
    studioEdits: studioEditsSchema.parse({
      layout: { preferences: DEFAULT_LAYOUT_PREFERENCES, scenes: (["fill", "split", "fill"] as const).map((layout, index) => ({ id: `l${index}`, layout, aspectRatio: "9:16", startSec: [0, 1.5, 3.5][index], endSec: [1.5, 3.5, EDITED][index] })) },
      mediaOverlays: [{ id: crypto.randomUUID(), asset: STILL, startSec: 3, endSec: 4.5, centerXPct: 25, centerYPct: 75, scale: 0.4, rotationDeg: 10 }],
      music: { ducking: true, blocks: [{ id: "m", assetId: MUSIC, startSec: 0, volume: 50, fadeInSec: 0.5, fadeOutSec: 1 }] },
      sfx: [{ id: "s", assetId: EFFECT, startSec: 1 }],
      transitions: { auto: { enabled: false, type: "push-in" }, seams: [] },
      ...(layers ? {
        // The first title starts and ends between two frames.
        textLayers: [{ id: "title", role: "title", text: "Edit this clip", startSec: 0.21, endSec: 2.345, positionY: 12, style: { fontSize: 64, shadow: { color: "#FF0000", opacity: 0.8, blur: 16, offsetX: 6, offsetY: 8 } } },
          { id: "late", role: "body", text: "A second line", startSec: 2, endSec: 4, positionY: 14, style: { fontSize: 48 } }],
        motionGraphics: [{ id: "post", templateId: "tweet-card-photo", startSec: 1, endSec: 3, centerY: 45, scale: 0.8, images: { avatar: STILL, photo: STILL } }],
        animations: { autoZoom: { enabled: false, style: "slow-push" }, blocks: [{ id: crypto.randomUUID(), type: "slow-push", startSec: 0, endSec: 1.5 }, { id: crypto.randomUUID(), type: "fade-out", startSec: EDITED - 1, endSec: EDITED }] },
      } : {}),
    }),
  });
}

/** Renders the clip as the video and as the package, and unpacks the package. */
async function renderBoth(name: string, layers: boolean): Promise<{ video: string; folder: string }> {
  const document = clipDocument(layers), projectId = crypto.randomUUID(), id = () => crypto.randomUUID();
  const object = async (file: string) => {
    const bytes = await readFile(media(file));
    return { storageKey: `execution/${FILES[file]}`, etag: `"${file}"`, byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
  };
  const inspected = await worker.inspectMedia({ sourcePath: media("original"), signal, deadlineMs: 60_000 });
  const raw = { version: 2 as const, kind: "prepare_clip" as const, preparationId: id(), projectId, clipId: id(), sourceRevision: 1, toolchainFingerprint: "b".repeat(64), engineHash: await clipPreparationEngineHash("b".repeat(64)),
    source: await object("original"), sourceProbe: inspected.sourceProbe!, window: { startMs: 0, endMs: SOURCE_SEC * 1000 }, speech: [], audiogramColor: null };
  const preparation = { ...raw, bindingHash: await clipPreparationBinding(raw) };
  const layout = layoutEvidenceFixture({ sourceIdentity: compositionAssetRef("source", projectId), document, scenes: [
    { startSec: START, endSec: 3.5, subjects: [{ cx: 0.3, track: [{ timeSec: START + 0.2, cx: 0.3, cy: 0.4 }, { timeSec: 3.3, cx: 0.6, cy: 0.4 }] }] },
    { startSec: 3.5, endSec: 10.5, subjects: [{ cx: 0.25 }, { cx: 0.75 }] }, { startSec: 10.5, endSec: END, subjects: [{ cx: 0.5 }] }] });
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => {
    const file = Bun.file(media(new URL(request.url).pathname.slice(1)));
    const range = /bytes=(\d+)-(\d*)/.exec(request.headers.get("range") ?? "");
    if (!range) return new Response(file, { headers: { "accept-ranges": "bytes" } });
    const from = Number(range[1]), to = range[2] ? Number(range[2]) : file.size - 1;
    return new Response(file.slice(from, to + 1), { status: 206, headers: { "content-range": `bytes ${from}-${to}/${file.size}`, "accept-ranges": "bytes" } });
  } });
  const out = (deliverable: string) => join(root, `${name}-${deliverable === "video" ? "video.mp4" : "package.zip"}`);
  try {
    for (const deliverable of ["video", "editor_package"] as const) {
      const renderId = id(), work = join(root, `${name}-${deliverable}`);
      await mkdir(work);
      const input = renderExecutionInputSchema.parse({ version: 1, kind: "render_group", watermark: false, deliverable, groupId: id(), workflowRunId: id(), workSetGeneration: id(), preparation,
        edit: { editorRevision: 1, wholeSource: false, llmModel: "m", document },
        prepared: { result: { version: 1, preparationId: raw.preparationId, bindingHash: preparation.bindingHash, preview: { artifactId: id(), startSec: 0, durationSec: 8 }, peaks: { state: "unavailable", reason: "no_audio" }, layout }, layout },
        workspace: { id: id(), ownerUserId: id(), pricingTier: "pro" }, captionLanguage: "en", dub: null, clip: { index: 0, title: deliverable === "video" ? null : TITLE },
        brandSnapshot: layers ? { templateId: null, captionPreset: document.captionPreset, logoStorageKey: "execution/logo.png", logoPosition: "top-right", logoOpacity: 80, logoScalePct: 18, primaryColor: "#000000", secondaryColor: "#ffffff", accentColor: null } : null,
        variants: [{ renderId, aspectRatio: "ratio_9_16", resolution: "1080p", exportVariantId: id(), export: { id: id(), watermark: false } }],
        assets: { fonts: [], visuals: [{ name: "still", id: STILL.id, kind: "image", fingerprint: STILL.fingerprint, width: 800, height: 600, durationSec: null, contentType: "image/png", object: await object("still") }],
          audio: [{ name: "music", id: MUSIC, title: "Music", durationSec: 3, object: await object("music") }, { name: "effect", id: EFFECT, title: "Ding", durationSec: 0.8, object: await object("effect") }],
          logo: layers ? { name: "logo", object: await object("logo") } : null } });
      const failures: unknown[] = [];
      const outcome = await renderGroup({ input, attemptToken: id(), work, signal,
        // A render waits for room on a nearly full disk; this one must not wait for the laptop it runs on.
        createAttempt: (options) => createClipRenderAttempt({ ...options, adapters: { ...options.adapters, workspace: { statfs: (async () => ({ bavail: 1n << 30n, bsize: 4096n, blocks: 1n << 31n })) as never } } }),
        ports: { renderIds: [renderId], sourceUrl: (source) => `http://127.0.0.1:${server.port}/${source}`, progress: async () => {}, request: async (command) => {
          if (command.operation === "download") await copyFile(media(String(command.sourceName)), String(command.path));
          if (command.operation === "upload") await copyFile(String(command.path), out(deliverable));
          if (command.operation === "fail") failures.push(command);
          return command.operation === "finish" ? { status: "completed", requested: 1, succeeded: 1, failed: 0, superseded: 0 } : {};
        } } });
      expect({ failures, status: outcome.status }).toEqual({ failures: [], status: "completed" });
      await rm(work, { recursive: true, force: true });
    }
  } finally {
    server.stop(true);
  }
  await run("unzip", ["-q", out("editor_package"), "-d", join(root, name)]);
  return { video: out("video"), folder: join(root, name, packageFolderName(TITLE)) };
}

/** Every enabled video item of the timeline, bottom track first. */
function timelineItems(xml: string): { path: string; start: number; frames: number }[] {
  const paths = new Map([...xml.matchAll(/<file id="([^"]+)"><name>[^<]*<\/name><pathurl>([^<]+)<\/pathurl>/g)].map((match) => [match[1]!, match[2]!]));
  const picture = xml.slice(xml.indexOf("<video><format>"), xml.indexOf("<numOutputChannels>"));
  return [...picture.matchAll(/<clipitem [^>]*>.*?<\/clipitem>/gs)].filter(([item]) => item.includes("<enabled>TRUE</enabled>")).map(([item]) => {
    const at = (name: string) => Number(new RegExp(`<${name}>(\\d+)</${name}>`).exec(item)![1]);
    return { path: paths.get(/<file id="([^"]+)"/.exec(item)![1]!)!, start: at("start"), frames: at("end") - at("start") };
  });
}

/** One side of the sound: 0 is left, 1 is right. */
const samples = async (path: string, side: 0 | 1) => { const pcm = await ffmpeg(["-i", path, "-af", `pan=mono|c0=c${side}`, "-ar", "48000", "-f", "s16le", "-"]); return new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength)); };
const rms = (length: number, at: (index: number) => number) => { let sum = 0; for (let index = 0; index < length; index++) sum += at(index) ** 2; return Math.sqrt(sum / length); };

test("the package's layers put back together are the exported video", async () => {
  const { video, folder } = await renderBoth("layers", true);
  const items = timelineItems(await readFile(join(folder, "Open in Premiere.xml"), "utf8"));
  expect(items[0]).toEqual({ path: "media/picture.mp4", start: 0, frames: EDITED * 30 });
  expect(new Set(items.slice(1).map((item) => item.path.split("/")[1]))).toEqual(new Set(["text", "graphics", "captions", "logo.mov", "fades"]));
  // The title shows from the first frame at or after 0.21 s to the last before 2.345 s.
  expect(items.find((item) => item.path === "media/text/001.mov")).toMatchObject({ start: 7, frames: 64 });

  const stats = join(root, "psnr.log");
  const chain = items.slice(1).map((_, index) => `${index === 0 ? "[1:v]" : `[o${index - 1}]`}[${index + 2}:v]overlay=eof_action=pass:format=yuv420[o${index}]`);
  await ffmpeg(["-i", video, "-i", join(folder, items[0]!.path), ...items.slice(1).flatMap((item) => ["-itsoffset", (item.start / 30).toFixed(6), "-i", join(folder, item.path)]),
    "-filter_complex", `${chain.join(";")};[o${items.length - 2}][0:v]psnr=stats_file=${stats}`, "-f", "null", "-"]);
  const frames = [...(await readFile(stats, "utf8")).matchAll(/psnr_avg:(\S+)/g)].map((match) => (match[1] === "inf" ? 99 : Number(match[1])));
  expect(frames.length).toBe(EDITED * 30);
  // Two encodes of the same picture differ by this much. A layer that is missing, moved or one frame late is below 35.
  expect(Math.min(...frames)).toBeGreaterThan(41);
  expect(frames.reduce((sum, value) => sum + value, 0) / frames.length).toBeGreaterThan(45);

  for (const side of [0, 1] as const) {
    const [mix, ...stems] = await Promise.all([samples(video, side), ...["dialogue", "music", "sfx"].map((stem) => samples(join(folder, `media/${stem}.wav`), side))]);
    const length = Math.min(mix!.length, ...stems.map((stem) => stem.length));
    const sum = (index: number) => stems.reduce((total, stem) => total + stem[index]!, 0);
    expect(length).toBeGreaterThan(EDITED * 48_000 - 2_000);
    expect(rms(length, (index) => sum(index) - mix![index]!) / rms(length, (index) => mix![index]!)).toBeLessThan(0.06);
  }
}, 90_000);

test("a clip without layers has the video's own frames as its picture", async () => {
  const { video, folder } = await renderBoth("plain", false);
  const items = timelineItems(await readFile(join(folder, "Open in Premiere.xml"), "utf8"));
  expect(items).toEqual([{ path: "media/picture.mp4", start: 0, frames: EDITED * 30 }]);
  const frames = async (path: string) => (await ffmpeg(["-i", path, "-map", "0:v:0", "-f", "framemd5", "-"])).toString("utf8").split("\n").filter((line) => line && !line.startsWith("#")).map((line) => line.split(",").at(-1)!.trim());
  const picture = await frames(join(folder, items[0]!.path));
  expect(picture.length).toBe(EDITED * 30);
  expect(picture).toEqual(await frames(video));
}, 90_000);
