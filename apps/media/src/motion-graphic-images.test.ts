import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluatePiece, type ImagePiece } from "@narriflow/caption-scene";
import { buildMotionGraphic, MOTION_GRAPHIC_Z_BAND } from "@narriflow/motion-graphics";
import { DEFAULT_CAPTION_PRESET, findMotionGraphicFamily, type FrameRate, motionGraphicTemplateDurationSec, motionGraphicTemplates, studioMotionGraphicSchema } from "@narriflow/validators";
import { assScript } from "./caption-ass";
import { SceneMeasurer } from "./caption-scene-ass";
import { motionGraphicStageFilters } from "./composition-ffmpeg-adapter";
import { renderMotionGraphicTrack } from "./motion-graphic-ass";
import sharp from "sharp";
import { imageOverlayFilters, imageOverlayOf, type MotionGraphicImageOverlay, readExifOrientation } from "./motion-graphic-images";

/**
 * Preview/export parity of Motion Graphic images (motion-graphics spec 2.6). The Studio paints an image
 * piece at `evaluatePiece`'s pose for each frame's presentation time; the export composites it with the
 * FFmpeg filters `imageOverlayFilters` writes. These tests evaluate those filters' expressions the way
 * FFmpeg does, frame by frame, at 23.976, 29.97, 30 and 60 fps, and compare them with the Studio's pose;
 * one test renders real frames.
 */

const RATES: readonly FrameRate[] = [
  { numerator: 24000, denominator: 1001 },
  { numerator: 30000, denominator: 1001 },
  { numerator: 30, denominator: 1 },
  { numerator: 60, denominator: 1 },
];
const SOURCE = { id: "00000000-0000-4000-8000-000000000001", fingerprint: "ab".repeat(32) };
const hasFfmpeg = spawnSync("ffmpeg", ["-hide_banner", "-version"], { encoding: "utf8" }).status === 0;

// ─── FFmpeg's expression subset, evaluated ───────────────────────────────────

function evaluate(expression: string, t: number): number {
  let at = 0;
  const parse = (): number => {
    const number = /^-?\d+(\.\d+)?/.exec(expression.slice(at));
    if (number) {
      at += number[0].length;
      return Number(number[0]);
    }
    if (expression.startsWith("t", at) && !/[a-z(]/.test(expression[at + 1] ?? "")) {
      at += 1;
      return t;
    }
    const name = /^[a-z]+/.exec(expression.slice(at))![0];
    at += name.length + 1;
    const args: number[] = [];
    for (;;) {
      args.push(parse());
      const separator = expression[at++];
      if (separator === ")") break;
      if (separator !== ",") throw new Error(`bad expression near ${at}: ${expression}`);
    }
    if (name === "if") return args[0] ? args[1]! : args[2]!;
    if (name === "lt") return args[0]! < args[1]! ? 1 : 0;
    if (name === "between") return args[0]! >= args[1]! && args[0]! <= args[2]! ? 1 : 0;
    throw new Error(`unknown function ${name}`);
  };
  const value = parse();
  if (at !== expression.length) throw new Error(`trailing input in ${expression}`);
  return value;
}

/** A filter chain's filters: commas outside single-quoted option values. */
function splitOutsideQuotes(chain: string): string[] {
  const out: string[] = [];
  let quoted = false;
  let current = "";
  for (const character of chain) {
    if (character === "'") quoted = !quoted;
    if (character === "," && !quoted) {
      out.push(current);
      current = "";
    } else current += character;
  }
  out.push(current);
  return out;
}

/** What FFmpeg composites on frame k of the main stream: the picture's rect and opacity, or null. */
const filtersOf = new WeakMap<MotionGraphicImageOverlay, string[]>();
function composited(overlay: MotionGraphicImageOverlay, k: number): { left: number; top: number; width: number; height: number; alpha: number } | null {
  let filters = filtersOf.get(overlay);
  if (!filters) {
    filters = imageOverlayFilters(overlay, "/in.png", "[main]", "[out]", "[img]");
    filtersOf.set(overlay, filters);
  }
  const [branch, blend] = filters;
  const option = (filter: string, name: string) => new RegExp(`${name}='([^']*)'`).exec(filter)?.[1];
  const { numerator: n, denominator: d } = overlay.rate;
  const mainT = (k * d) / n;
  if (!evaluate(option(blend!, "enable")!, mainT)) return null;
  const x = evaluate(option(blend!, "x")!, mainT);
  const y = evaluate(option(blend!, "y")!, mainT);
  // `overlay` snaps to the 4:2:0 chroma grid: the filters must already give even positions.
  expect([x % 2, y % 2].map(Math.abs)).toEqual([0, 0]);
  // The image stream's frame for main frame k is presented half a frame early.
  const imageT = ((k - 0.5) * d) / n;
  const steps = splitOutsideQuotes(branch!);
  const { width: mw, height: mh } = overlay.masked;
  const scale = steps.find((step) => step.startsWith("scale=w='"));
  const width = scale ? evaluate(option(scale, "w")!, imageT) : mw;
  const height = scale ? evaluate(option(scale, "h")!, imageT) : mh;
  const crop = steps.find((step) => step.startsWith("crop=w=") && step.includes("exact=1"))!;
  const alphas = steps.filter((step) => step.startsWith("colorchannelmixer=")).filter((step) => evaluate(option(step, "enable")!, imageT));
  expect(alphas.length).toBeLessThanOrEqual(1);
  return {
    left: x + Math.floor((mw + 4 - width) / 2) - evaluate(option(crop, "x")!, imageT),
    top: y + Math.floor((mh + 4 - height) / 2) - evaluate(option(crop, "y")!, imageT),
    width,
    height,
    alpha: alphas.length ? Number(/aa=([\d.]+)/.exec(alphas[0]!)![1]) : 1,
  };
}

/** What the Studio paints on frame k: the window's exact rect at the frame's pose, or null. */
function studio(piece: ImagePiece, k: number, rate: FrameRate) {
  const pose = evaluatePiece(piece, (k * rate.denominator * 1000) / rate.numerator);
  if (!pose.visible || pose.o <= 0.002 || pose.sx < 1e-4) return null;
  const origin = piece.origin ?? { dx: 0, dy: 0 };
  const width = piece.width * pose.sx;
  const height = piece.height * pose.sx;
  return { left: pose.x - origin.dx * pose.sx - width / 2, top: pose.y - origin.dy * pose.sx - height / 2, width, height, alpha: pose.o };
}

function expectParity(piece: ImagePiece, rate: FrameRate) {
  const overlay = imageOverlayOf(piece, rate);
  const { numerator: n, denominator: d } = rate;
  const lastFrame = Math.ceil((piece.toMs / 1000) * (n / d)) + 2;
  const mismatches: string[] = [];
  let drawn = 0;
  for (let k = 0; k <= lastFrame; k++) {
    const want = studio(piece, k, rate);
    const got = overlay ? composited(overlay, k) : null;
    const shown = got !== null && got.alpha > 0;
    if (!want || !shown) {
      if (want || shown) mismatches.push(`frame ${k}: studio ${JSON.stringify(want)} export ${JSON.stringify(got)}`);
      continue;
    }
    drawn++;
    const off = [Math.abs(got.left - want.left), Math.abs(got.top - want.top), Math.abs(got.width - want.width), Math.abs(got.height - want.height)];
    if (off.some((value) => value > 1) || Math.abs(got.alpha - want.alpha) > 0.5 / 255 + 1e-6) mismatches.push(`frame ${k}: studio ${JSON.stringify(want)} export ${JSON.stringify(got)}`);
  }
  expect(mismatches).toEqual([]);
  return drawn;
}

/** A photo that rises, pops from its bottom edge (an origin), and fades in and out: every image track. */
const photo = (fromMs: number, toMs: number, mask: ImagePiece["mask"] = { radius: 24 }): ImagePiece => ({
  id: "photo",
  kind: "image",
  z: 3,
  fromMs,
  toMs,
  slot: "photo",
  source: SOURCE,
  width: 360,
  height: 240,
  mask,
  origin: { dx: 0, dy: 120 },
  track: {
    x: [[fromMs, 503.3], [fromMs + 400, 540.6, "outCubic"]],
    y: [[fromMs, 1100], [fromMs + 400, 1060.2, "outCubic"], [toMs - 250, 1060.2], [toMs, 1080, "inCubic"]],
    sx: [[fromMs, 0.6], [fromMs + 420, 1.08, "outBack"], [fromMs + 520, 1], [toMs - 250, 1], [toMs, 0.9, "in"]],
    o: [[fromMs, 0], [fromMs + 260, 1, "out"], [toMs - 250, 1], [toMs, 0, "in"]],
  },
});

describe("Motion Graphic image parity: Studio pose vs export filters", () => {
  test.each(RATES.map((rate) => [`${rate.numerator}/${rate.denominator}`, rate] as const))("%s: every frame of a moving, popping, fading photo", (_name, rate) => {
    expect(expectParity(photo(1234.5, 3987.25), rate)).toBeGreaterThan(50);
    // A window that starts and ends between frames, and a one-second graphic.
    expect(expectParity(photo(1000.4, 2016.9, "circle"), rate)).toBeGreaterThan(20);
  });

  test.each(RATES.map((rate) => [`${rate.numerator}/${rate.denominator}`, rate] as const))("%s: the reply card's uploaded avatar, as built", (_name, rate) => {
    const graphic = studioMotionGraphicSchema.parse({
      id: "g", templateId: "reply-to-comment-classic", startSec: 0, endSec: 4, centerX: 50, centerY: 40, images: { avatar: { kind: "visual_asset", ...SOURCE } },
    });
    const measurer = new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), null, true);
    const built = buildMotionGraphic(graphic, { canvas: { width: 1080, height: 1920 }, measure: measurer.measure, fromMs: 500, toMs: 4500, zBase: MOTION_GRAPHIC_Z_BAND });
    const images = built!.pieces.filter((piece): piece is ImagePiece => piece.kind === "image");
    expect(images).toHaveLength(1);
    expect(images[0]!.mask).toBe("circle");
    expect(expectParity(images[0]!, rate)).toBeGreaterThan(80);
  });

  // Every catalogue template with image slots (avatars and photos), every slot uploaded, as built with real measurement.
  const withSlots = motionGraphicTemplates.filter((template) => findMotionGraphicFamily(template.family)!.fields.some((field) => field.kind === "image"));
  test("the catalogue has photo and avatar templates to check", () => {
    expect(withSlots.length).toBeGreaterThan(5);
  });
  test.each(withSlots.map((template) => [template.id, template] as const))("%s: every uploaded slot's every frame at every rate", (_id, template) => {
    const images = Object.fromEntries(findMotionGraphicFamily(template.family)!.fields.filter((field) => field.kind === "image").map((field, index) => [field.key, { kind: "visual_asset", id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, fingerprint: "ab".repeat(32) }]));
    const durationMs = motionGraphicTemplateDurationSec(template) * 1000;
    const graphic = studioMotionGraphicSchema.parse({ id: "g", templateId: template.id, startSec: 0, endSec: durationMs / 1000, centerX: template.defaults.centerX, centerY: template.defaults.centerY, scale: template.defaults.scale ?? 1, images });
    const measurer = new SceneMeasurer({ notices: new Map(), omitted: new Map() }, new Set(), null, true);
    for (const canvas of [{ width: 1080, height: 1920 }, { width: 1920, height: 1080 }]) {
      const built = buildMotionGraphic(graphic, { canvas, measure: measurer.measure, fromMs: 250.5, toMs: 250.5 + durationMs, zBase: 0 })!;
      const pieces = built.pieces.filter((piece): piece is ImagePiece => piece.kind === "image");
      expect(new Set(pieces.map((piece) => piece.slot))).toEqual(new Set(Object.keys(images)));
      for (const rate of RATES) for (const piece of pieces) expectParity(piece, rate);
    }
  });

  test("an image is cut at inserted scenes like any piece: nothing drawn inside the window", () => {
    const rate = RATES[1]!;
    const track = renderMotionGraphicTrack({
      layers: [{
        id: "layer", kind: "motion_graphic", activeRange: { startSec: 0.5, endSec: 5 }, destination: { x: 0, y: 0, width: 1080, height: 1920 }, rotationDeg: 0, opacity: 1, zIndex: 35,
        value: studioMotionGraphicSchema.parse({ id: "g", templateId: "reply-to-comment-classic", startSec: 0.5, endSec: 5, centerX: 50, centerY: 40, images: { avatar: { kind: "visual_asset", ...SOURCE } } }),
      }],
      canvas: { width: 1080, height: 1920 },
      insertedScenes: [{ startSec: 2, endSec: 3 }],
      frameRate: rate,
    });
    const overlays = track.runs.flatMap((run) => run.images);
    expect(overlays.map((overlay) => overlay.pieceId)).toEqual(["mg:g:avatar", "mg:g:avatar#1"]);
    for (let k = 0; k <= 160; k++) {
      const t = (k * rate.denominator) / rate.numerator;
      if (t >= 2 && t < 3) expect(overlays.map((overlay) => composited(overlay, k))).toEqual([null, null]);
    }
  });
});

describe("the motion graphic stage with images", () => {
  const graphic = (id: string, images: boolean) => ({
    id: `layer-${id}`, kind: "motion_graphic" as const, activeRange: { startSec: 0, endSec: 4 }, destination: { x: 0, y: 0, width: 1080, height: 1920 }, rotationDeg: 0 as const, opacity: 1 as const, zIndex: 35 as const,
    value: studioMotionGraphicSchema.parse({ id, templateId: "reply-to-comment-classic", startSec: 0, endSec: 4, centerX: 50, centerY: 40, images: images ? { avatar: { kind: "visual_asset", ...SOURCE } } : {} }),
  });

  test("runs split after each graphic with images, so a later graphic still covers an earlier one's image", () => {
    const track = renderMotionGraphicTrack({ layers: [graphic("a", false), graphic("b", true), graphic("c", false)], canvas: { width: 1080, height: 1920 }, frameRate: RATES[2]! });
    expect(track.runs.map((run) => run.images.map((image) => image.pieceId))).toEqual([["mg:b:avatar"], []]);
    // The first run holds a and b's vector pieces (b's card under its avatar); c's are in the second.
    expect(track.runs[0]!.ass).toContain("Reply to");
    expect(track.runs[1]!.ass.match(/^Dialogue:/gm)!.length).toBeGreaterThan(0);
    const parts = motionGraphicStageFilters(
      { runs: track.runs.map((run, index) => ({ assPath: `/work/g-${index}.ass`, images: run.images.map((overlay) => ({ overlay, imagePath: "/work/avatar.jpg" })) })) },
      "[in]", "[out]", "mg",
    );
    const order = parts.map((part) => (part.includes("ass='/work/g-0.ass'") ? "run0" : part.includes("ass='/work/g-1.ass'") ? "run1" : part.includes("overlay=x=") ? "image" : part.startsWith("movie=") ? "branch" : part));
    expect(order).toEqual(["run0", "branch", "image", "run1"]);
    expect(parts[0]!.startsWith("[in]")).toBe(true);
    expect(parts.at(-1)!.endsWith("[out]")).toBe(true);
  });

  test("a graphic whose only images: one run, then its images; no empty trailing run", () => {
    const track = renderMotionGraphicTrack({ layers: [graphic("b", true)], canvas: { width: 1080, height: 1920 }, frameRate: RATES[2]! });
    expect(track.runs).toHaveLength(1);
    expect(track.runs[0]!.images).toHaveLength(1);
  });

  test("an image track that moves anything but x, y, scale and opacity is refused", () => {
    const bad = { ...photo(0, 2000), track: { ...photo(0, 2000).track, rz: [[0, 10]] } } as unknown as ImagePiece;
    expect(() => imageOverlayOf(bad, RATES[2]!)).toThrow("motion_graphic_image_invalid");
  });

  test.skipIf(!hasFfmpeg).each([RATES[1]!, RATES[0]!].map((rate) => [`${rate.numerator}/${rate.denominator}`, rate] as const))("%s: FFmpeg burns the picture where and as opaque as the Studio paints it", (_name, rate) => {
    const work = mkdtempSync(join(tmpdir(), "mg-image-parity-"));
    const white = join(work, "white.png");
    spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=white:s=64x48,format=rgba", "-frames:v", "1", "-update", "1", white]);
    const canvas = { width: 480, height: 360 };
    const piece: ImagePiece = {
      ...photo(400, 2400, { radius: 0 }),
      width: 120, height: 80, origin: { dx: 0, dy: 0 },
      track: {
        x: [[400, 180.3], [1000, 300.7, "inOut"]],
        y: [[400, 170.2], [1000, 190.6, "out"]],
        sx: [[400, 0.5], [900, 1.1, "outBack"], [1100, 1]],
        o: [[400, 0], [800, 1, "out"], [2000, 1], [2400, 0, "in"]],
      },
    };
    const overlay = imageOverlayOf(piece, rate)!;
    const assPath = join(work, "empty.ass");
    writeFileSync(assPath, assScript([], canvas, DEFAULT_CAPTION_PRESET));
    const filters = motionGraphicStageFilters({ runs: [{ assPath, images: [{ overlay, imagePath: white }] }] }, "[base]", "[out]", "mg");
    const { numerator: n, denominator: d } = rate;
    // Intro (position, pop and fade at once), overshoot, hold and the fade out.
    const frames = [520, 640, 760, 900, 1050, 1500, 2150, 2330].map((ms) => Math.round((ms * n) / (1000 * d)));
    const run = spawnSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=black:s=${canvas.width}x${canvas.height}:r=${n}/${d}:d=3`,
      "-filter_complex", `[0:v]format=yuv420p[base];${filters.join(";")};[out]select='${frames.map((k) => `eq(n,${k})`).join("+")}',format=gray[sel]`,
      "-map", "[sel]", "-fps_mode", "passthrough", "-f", "rawvideo", "-",
    ], { maxBuffer: 64 * 1024 * 1024 });
    expect(run.status).toBe(0);
    const size = canvas.width * canvas.height;
    frames.forEach((k, index) => {
      const pixels = (run.stdout as Buffer).subarray(index * size, (index + 1) * size);
      const want = studio(piece, k, rate)!;
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity, peak = 0;
      for (let at = 0; at < size; at++) {
        const value = pixels[at]!;
        if (value <= 24) continue;
        const x = at % canvas.width, y = Math.floor(at / canvas.width);
        x1 = Math.min(x1, x); y1 = Math.min(y1, y); x2 = Math.max(x2, x + 1); y2 = Math.max(y2, y + 1);
        peak = Math.max(peak, value);
      }
      const centre = pixels[Math.round(want.top + want.height / 2) * canvas.width + Math.round(want.left + want.width / 2)]!;
      const where = `frame ${k}`;
      expect({ where, left: Math.abs(x1 - want.left) <= 1.5, top: Math.abs(y1 - want.top) <= 1.5, right: Math.abs(x2 - (want.left + want.width)) <= 1.5, bottom: Math.abs(y2 - (want.top + want.height)) <= 1.5 })
        .toEqual({ where, left: true, top: true, right: true, bottom: true });
      // Opacity: white over black reads back (as full-range gray) as 255α.
      expect({ where, alpha: Math.abs(centre / 255 - want.alpha) < 0.03 }).toEqual({ where, alpha: true });
      expect(peak).toBeGreaterThan(0);
    });
  });
});

describe("upload orientation", () => {
  /** A little-endian TIFF block whose IFD0 holds only the Orientation tag. */
  const tiff = (orientation: number) => {
    const bytes = new Uint8Array(26);
    const view = new DataView(bytes.buffer);
    bytes.set([0x49, 0x49, 0x2a, 0x00]);
    view.setUint32(4, 8, true);
    view.setUint16(8, 1, true);
    view.setUint16(10, 0x0112, true);
    view.setUint16(12, 3, true);
    view.setUint32(14, 1, true);
    view.setUint16(18, orientation, true);
    return bytes;
  };
  const concat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  };
  const text = (value: string) => new TextEncoder().encode(value);

  /** A JPEG segment: marker, big-endian length (payload + 2), payload. */
  const segment = (marker: number, payload: Uint8Array) => concat(new Uint8Array([0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload);
  /** Five 64 KiB APP2 metadata segments: more than any fixed prefix read, ahead of the EXIF APP1. */
  const app2Padding = () => concat(...Array.from({ length: 5 }, () => segment(0xe2, concat(text("NARRIFLOW_PAD\0"), new Uint8Array(65_500).fill(7)))));
  /** `jpegBytes` with an orientation APP1 inserted after SOI, behind `before`. */
  const withExif = (jpegBytes: Uint8Array, orientation: number, before = new Uint8Array(0)) =>
    concat(jpegBytes.subarray(0, 2), before, segment(0xe1, concat(text("Exif\0\0"), tiff(orientation))), jpegBytes.subarray(2));
  const plainJpeg = async (work: string) => {
    const path = join(work, "plain.jpg");
    // 200 × 100, blue on its left quarter: turned clockwise (orientation 6) the blue is on top.
    spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=200x100,drawbox=x=0:y=0:w=50:h=100:c=blue:t=fill", "-frames:v", "1", "-update", "1", path]);
    return new Uint8Array(await Bun.file(path).arrayBuffer());
  };
  const indexOf = (bytes: Uint8Array, needle: string) => Buffer.from(bytes).indexOf(needle);

  test.skipIf(!hasFfmpeg)("JPEG: the orientation is found behind any amount of other metadata", async () => {
    const work = mkdtempSync(join(tmpdir(), "mg-image-orientation-"));
    const plain = await plainJpeg(work);
    const cases: Array<[string, Uint8Array, number]> = [
      ["plain.jpg", plain, 1],
      ["near.jpg", withExif(plain, 3), 3],
      // The reviewer's case: five valid APP2 segments (over 320 KB) before the EXIF APP1.
      ["late.jpg", withExif(plain, 6, app2Padding()), 6],
      ["bad.jpg", withExif(plain, 42), 1],
    ];
    for (const [name, bytes, want] of cases) {
      writeFileSync(join(work, name), bytes);
      expect({ name, orientation: await readExifOrientation(join(work, name)) }).toEqual({ name, orientation: want });
    }
    expect(indexOf(cases[2]![1], "Exif")).toBeGreaterThan(256 * 1024);
    expect(await readExifOrientation(join(work, "missing.jpg"))).toBe(1);
  });

  test("WebP: an EXIF chunk after the picture data is read; PNG: its eXIf chunk", async () => {
    const work = mkdtempSync(join(tmpdir(), "mg-image-orientation-"));
    // Noise does not compress, so the picture data runs well past 256 KiB and the EXIF chunk (written after it) is late.
    const noise = Buffer.alloc(420 * 420 * 3);
    let seed = 7;
    for (let at = 0; at < noise.length; at++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      noise[at] = seed >>> 24;
    }
    const webp = join(work, "late.webp");
    await sharp(noise, { raw: { width: 420, height: 420, channels: 3 } }).webp({ lossless: true }).withMetadata({ orientation: 8 }).toFile(webp);
    const bytes = new Uint8Array(await Bun.file(webp).arrayBuffer());
    expect(indexOf(bytes, "EXIF")).toBeGreaterThan(Math.max(256 * 1024, indexOf(bytes, "VP8L")));
    expect(await readExifOrientation(webp)).toBe(8);
    const png = join(work, "tagged.png");
    await sharp(noise, { raw: { width: 420, height: 420, channels: 3 } }).png().withMetadata({ orientation: 5 }).toFile(png);
    expect(indexOf(new Uint8Array(await Bun.file(png).arrayBuffer()), "eXIf")).toBeGreaterThan(0);
    expect(await readExifOrientation(png)).toBe(5);
  });

  test.skipIf(!hasFfmpeg)("an orientation-6 JPEG with its EXIF behind 320 KB of metadata is composited upright, as a browser draws it", async () => {
    const work = mkdtempSync(join(tmpdir(), "mg-image-orientation-"));
    const rotated = join(work, "rotated.jpg");
    writeFileSync(rotated, withExif(await plainJpeg(work), 6, app2Padding()));
    const orientation = await readExifOrientation(rotated);
    expect(orientation).toBe(6);
    const piece: ImagePiece = { ...photo(0, 1000, { radius: 0 }), width: 100, height: 200, origin: { dx: 0, dy: 0 }, track: { x: [[0, 100]], y: [[0, 150]] } };
    const rate = RATES[2]!;
    const overlay = imageOverlayOf(piece, rate)!;
    const assPath = join(work, "empty.ass");
    writeFileSync(assPath, assScript([], { width: 200, height: 300 }, DEFAULT_CAPTION_PRESET));
    const filters = motionGraphicStageFilters({ runs: [{ assPath, images: [{ overlay, imagePath: rotated, orientation }] }] }, "[base]", "[out]", "mg");
    const run = spawnSync("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=200x300:r=30:d=0.5",
      "-filter_complex", `[0:v]format=yuv420p[base];${filters.join(";")};[out]select='eq(n,5)',format=rgb24[sel]`,
      "-map", "[sel]", "-fps_mode", "passthrough", "-f", "rawvideo", "-",
    ], { maxBuffer: 16 * 1024 * 1024 });
    expect(run.status).toBe(0);
    const pixel = (x: number, y: number) => [...(run.stdout as Buffer).subarray((y * 200 + x) * 3, (y * 200 + x) * 3 + 3)];
    // The window spans x 50..150, y 50..250: blue across its top quarter, red below.
    const [topR, , topB] = pixel(100, 70);
    const [lowR, , lowB] = pixel(100, 200);
    expect(topB! > 150 && topR! < 100).toBe(true);
    expect(lowR! > 150 && lowB! < 100).toBe(true);
  });
});
