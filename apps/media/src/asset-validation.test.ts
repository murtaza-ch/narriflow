import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GifReader, GifWriter } from "omggif";
import { assertMp3Payload, parseMp3Header, validateNativeAsset, type Mp3Source } from "./asset-validation";

let directory = "";
beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), "nf-asset-validation-")); });
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

let counter = 0;
const fresh = (name: string) => join(directory, `${++counter}-${name}`);
async function ffmpeg(output: string, ...args: string[]) {
  const made = Bun.spawn(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin", ...args, "-y", output], { stdout: "pipe", stderr: "pipe" });
  if (await made.exited !== 0) throw new Error(await new Response(made.stderr).text());
  return output;
}
const video = (name: string, size: string, ...args: string[]) =>
  ffmpeg(fresh(name), "-f", "lavfi", "-i", `color=c=red:s=${size}:r=24:d=1`, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", ...args);
const tone = (name: string, ...args: string[]) => ffmpeg(fresh(name), "-f", "lavfi", "-i", "sine=d=1", ...args);

async function validate(sourcePath: string, kind: "visual" | "audio", contentType: string, options: { thumbnail?: boolean; storedContentTypes?: string[] } = {}) {
  const bytes = await readFile(sourcePath);
  const outputPath = fresh("validated.bin"), thumbnailPath = options.thumbnail === false ? undefined : fresh("thumbnail.webp");
  const evidence = await validateNativeAsset({ kind, sourcePath, outputPath, ...(kind === "visual" && thumbnailPath && { thumbnailPath }),
    expected: { contentType, byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), storedContentTypes: options.storedContentTypes ?? [contentType] } },
  new AbortController().signal);
  return { evidence, bytes, outputPath, thumbnailPath };
}
async function refused(promise: Promise<unknown>, code: string) { await expect(promise).rejects.toThrow(new RegExp(`^${code}$`)); }

describe("images", () => {
  test("PNG, JPEG and WebP are stored unchanged with a WebP tile", async () => {
    const { default: sharp } = await import("sharp");
    for (const [format, contentType] of [["png", "image/png"], ["jpeg", "image/jpeg"], ["webp", "image/webp"]] as const) {
      const sourcePath = fresh(`input.${format}`);
      await writeFile(sourcePath, await sharp({ create: { width: 1200, height: 600, channels: 3, background: "#4488bb" } }).toFormat(format).toBuffer());
      const { evidence, bytes, outputPath, thumbnailPath } = await validate(sourcePath, "visual", contentType);
      expect(evidence).toMatchObject({ kind: "visual", contentType, mediaKind: "image", width: 1200, height: 600, durationSec: null, converted: false, thumbnail: { width: 480, height: 240 } });
      expect(await readFile(outputPath)).toEqual(bytes);
      const tile = await readFile(thumbnailPath!);
      expect(evidence.kind === "visual" && evidence.thumbnail).toMatchObject({ sha256: createHash("sha256").update(tile).digest("hex"), byteLength: tile.length });
      expect((await sharp(tile).metadata()).format).toBe("webp");
    }
  });

  test("EXIF orientations 5 to 8 report the upright size and an upright tile", async () => {
    const { default: sharp } = await import("sharp");
    for (const orientation of [1, 5, 6, 7, 8]) {
      const sourcePath = fresh("oriented.jpg");
      await writeFile(sourcePath, await sharp({ create: { width: 64, height: 32, channels: 3, background: "#ff0000" } }).jpeg().withMetadata({ orientation }).toBuffer());
      const { evidence } = await validate(sourcePath, "visual", "image/jpeg");
      const upright = orientation >= 5 ? { width: 32, height: 64 } : { width: 64, height: 32 };
      expect(evidence).toMatchObject({ ...upright, thumbnail: upright });
    }
  });

  test("a transparent PNG keeps its alpha in the tile", async () => {
    const { default: sharp } = await import("sharp");
    const sourcePath = fresh("alpha.png");
    await writeFile(sourcePath, await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer());
    const { thumbnailPath } = await validate(sourcePath, "visual", "image/png");
    const tile = sharp(await readFile(thumbnailPath!));
    expect((await tile.metadata()).hasAlpha).toBe(true);
    expect((await tile.stats()).channels[3]?.max).toBe(0);
  });

  test("under 2 px a side is a probe failure; a PNG sent as JPEG is a MIME mismatch; nothing is written", async () => {
    const { default: sharp } = await import("sharp");
    const thin = fresh("thin.png");
    await writeFile(thin, await sharp({ create: { width: 1, height: 40, channels: 3, background: "#000" } }).png().toBuffer());
    await refused(validate(thin, "visual", "image/png"), "visual_asset_probe_failed");
    const png = fresh("real.png");
    await writeFile(png, await sharp({ create: { width: 8, height: 8, channels: 3, background: "#000" } }).png().toBuffer());
    const bytes = await readFile(png), outputPath = fresh("never.bin"), thumbnailPath = fresh("never.webp");
    await refused(validateNativeAsset({ kind: "visual", sourcePath: png, outputPath, thumbnailPath,
      expected: { contentType: "image/jpeg", byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), storedContentTypes: ["image/jpeg"] } }, new AbortController().signal), "visual_asset_mime_mismatch");
    for (const path of [outputPath, thumbnailPath]) await expect(access(path)).rejects.toBeDefined();
  });

  test("an SVG is stored as its 4096 px PNG with converted evidence and a tile from the PNG", async () => {
    const { default: sharp } = await import("sharp");
    const sourcePath = fresh("logo.svg");
    await writeFile(sourcePath, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="10" height="10" fill="#ff0000"/></svg>`);
    const { evidence, outputPath, thumbnailPath } = await validate(sourcePath, "visual", "image/svg+xml", { storedContentTypes: ["image/png"] });
    const png = await readFile(outputPath);
    expect(evidence).toMatchObject({ kind: "visual", contentType: "image/png", mediaKind: "image", width: 4096, height: 2048, durationSec: null, converted: true,
      sha256: createHash("sha256").update(png).digest("hex"), byteLength: png.length, thumbnail: { width: 480, height: 240 } });
    expect(await sharp(png).metadata()).toMatchObject({ format: "png", width: 4096, height: 2048, hasAlpha: true });
    const tile = sharp(await readFile(thumbnailPath!));
    expect((await tile.metadata()).format).toBe("webp");
    const { data } = await tile.raw().toBuffer({ resolveWithObject: true });
    // Lossy WebP: opaque red on the left, transparent on the right.
    expect(data[0]).toBeGreaterThan(240);
    expect(data[3]).toBe(255);
    expect(data.at(-1)).toBe(0);
  });

  test("a one-frame GIF is stored as a PNG", async () => {
    const { default: sharp } = await import("sharp");
    const writeGif = (frames: number) => {
      const buffer = new Uint8Array(4096);
      const writer = new GifWriter(buffer, 4, 2, { palette: [0xff0000, 0x00ff00, 0x0000ff, 0xffffff], loop: 0 });
      for (let frame = 0; frame < frames; frame += 1) writer.addFrame(0, 0, 4, 2, [0, 1, 2, 3, 3, 2, 1, frame], { delay: 10, transparent: 3 });
      return buffer.slice(0, writer.end());
    };
    const still = fresh("still.gif"); await writeFile(still, writeGif(1));
    const { evidence, outputPath } = await validate(still, "visual", "image/gif", { storedContentTypes: ["image/gif", "image/png"] });
    const png = await readFile(outputPath);
    expect(evidence).toMatchObject({ contentType: "image/png", width: 4, height: 2, converted: true, byteLength: png.length,
      sha256: createHash("sha256").update(png).digest("hex"), thumbnail: { width: 4, height: 2 } });
    expect(await sharp(png).metadata()).toMatchObject({ format: "png", hasAlpha: true });
  });

  test("PNG bytes declared GIF and GIF bytes declared PNG are MIME mismatches; refused SVGs write nothing", async () => {
    const { default: sharp } = await import("sharp");
    const png = fresh("real.png");
    await writeFile(png, await sharp({ create: { width: 8, height: 8, channels: 3, background: "#000" } }).png().toBuffer());
    await refused(validate(png, "visual", "image/gif", { storedContentTypes: ["image/gif", "image/png"] }), "visual_asset_mime_mismatch");
    const gif = await ffmpeg(fresh("still.gif"), "-f", "lavfi", "-i", "color=c=red:s=8x8:d=0.1", "-frames:v", "1");
    await refused(validate(gif, "visual", "image/png"), "visual_asset_mime_mismatch");
    for (const [body, code] of [[`<text>Hi</text>`, "visual_asset_svg_text"], [`<image href="https://x/a.png"/>`, "visual_asset_svg_unsupported"]] as const) {
      const sourcePath = fresh("refused.svg");
      await writeFile(sourcePath, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${body}</svg>`);
      const bytes = await readFile(sourcePath), outputPath = fresh("never.bin"), thumbnailPath = fresh("never.webp");
      await refused(validateNativeAsset({ kind: "visual", sourcePath, outputPath, thumbnailPath,
        expected: { contentType: "image/svg+xml", byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), storedContentTypes: ["image/png"] } }, new AbortController().signal), code);
      for (const path of [outputPath, thumbnailPath]) await expect(access(path)).rejects.toBeDefined();
    }
  });

  test("a caller with no thumbnail path gets evidence without a tile", async () => {
    const { default: sharp } = await import("sharp");
    const sourcePath = fresh("generated.png");
    await writeFile(sourcePath, await sharp({ create: { width: 8, height: 8, channels: 3, background: "#000" } }).png().toBuffer());
    const { evidence } = await validate(sourcePath, "visual", "image/png", { thumbnail: false });
    expect(evidence).not.toHaveProperty("thumbnail");
  });
});

/** A GIF built with `GifWriter`. `pixels` defaults to a repeating pattern; the large fixtures pass a shared two-colour fill so they build in milliseconds. */
function animatedGif(width: number, height: number, frames: Array<{ delay?: number; pixels?: number[] }>, options: { loop?: number; palette?: number[] } = {}) {
  const buffer = new Uint8Array(4096 + frames.length * (Math.ceil((width * height) / 50) + 1024));
  const writer = new GifWriter(buffer, width, height, { palette: options.palette ?? [0xff0000, 0x00ff00, 0x0000ff, 0xffffff], loop: options.loop ?? 0 });
  const pattern = Array.from({ length: width * height }, (_, index) => index % 4);
  for (const [index, frame] of frames.entries()) writer.addFrame(0, 0, width, height, frame.pixels ?? pattern.map(value => (value + index) % 4), { delay: frame.delay ?? 10 });
  return buffer.slice(0, writer.end());
}
const twoColour = (width: number, height: number) => new Array<number>(width * height).fill(0);
const TWO_COLOURS = [0x000000, 0xffffff];
const gifInput = ["visual", "image/gif", { storedContentTypes: ["image/gif", "image/png"] }] as const;
async function validateGif(bytes: Uint8Array, name = "animated.gif") {
  const sourcePath = fresh(name); await writeFile(sourcePath, bytes);
  return validate(sourcePath, ...gifInput);
}

describe("animated GIF", () => {
  test("two frames are stored unchanged with a loop length, frame count and a tile of frame 0", async () => {
    const { default: sharp } = await import("sharp");
    const bytes = animatedGif(6, 4, [{ delay: 10, pixels: new Array(24).fill(0) }, { delay: 25, pixels: new Array(24).fill(1) }]);
    const { evidence, outputPath, thumbnailPath } = await validateGif(bytes);
    expect(evidence).toMatchObject({ kind: "visual", contentType: "image/gif", mediaKind: "image", width: 6, height: 4, durationSec: 0.35, frameCount: 2,
      converted: false, byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), thumbnail: { width: 6, height: 4 } });
    expect(Buffer.from(await readFile(outputPath)).equals(Buffer.from(bytes))).toBe(true);
    // The tile is frame 0 (red), not frame 1 (green).
    const { data } = await sharp(await readFile(thumbnailPath!)).raw().toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeGreaterThan(240);
    expect(data[1]).toBeLessThan(20);
    expect(data[2]).toBeLessThan(20);
  });

  test("a GIF asked for no tile writes none", async () => {
    const sourcePath = fresh("no-tile.gif"), bytes = animatedGif(4, 4, [{}, {}]);
    await writeFile(sourcePath, bytes);
    const { evidence } = await validate(sourcePath, "visual", "image/gif", { thumbnail: false, storedContentTypes: ["image/gif", "image/png"] });
    expect(evidence.kind === "visual" && evidence.thumbnail).toBeUndefined();
  });

  test("zero delays count 100 ms each, a 1 cs delay counts 100 ms, and a play-once loop count is ignored", async () => {
    expect((await validateGif(animatedGif(4, 4, [{ delay: 0 }, { delay: 0 }, { delay: 0 }]))).evidence).toMatchObject({ durationSec: 0.3, frameCount: 3 });
    expect((await validateGif(animatedGif(4, 4, [{ delay: 50 }, { delay: 1 }, { delay: 50 }]))).evidence).toMatchObject({ durationSec: 1.1, frameCount: 3 });
    expect((await validateGif(animatedGif(4, 4, [{ delay: 10 }, { delay: 10 }], { loop: 1 }))).evidence).toMatchObject({ durationSec: 0.2, frameCount: 2, converted: false });
  });

  test("the limits give visual_asset_gif_unsupported and write nothing", async () => {
    const fixtures: Array<[string, Uint8Array]> = [
      ["2049 px wide", animatedGif(2049, 2, [{ pixels: twoColour(2049, 2) }, { pixels: twoColour(2049, 2) }], { palette: TWO_COLOURS })],
      ["1001 frames", animatedGif(2, 2, Array.from({ length: 1001 }, () => ({ delay: 10, pixels: [0, 1, 1, 0] })), { palette: TWO_COLOURS })],
      ["a 50 ms loop", animatedGif(2, 2, [{ delay: 2, pixels: [0, 1, 1, 0] }, { delay: 3, pixels: [1, 0, 0, 1] }], { palette: TWO_COLOURS })],
      ["a 61 s loop", animatedGif(2, 2, [{ delay: 3000, pixels: [0, 1, 1, 0] }, { delay: 3100, pixels: [1, 0, 0, 1] }], { palette: TWO_COLOURS })],
      ["65 million pixels", animatedGif(1000, 1000, Array.from({ length: 65 }, () => ({ delay: 10, pixels: twoColour(1000, 1000) })), { palette: TWO_COLOURS })],
    ];
    for (const [name, bytes] of fixtures) {
      const sourcePath = fresh("limit.gif"), outputPath = fresh("never.bin"), thumbnailPath = fresh("never.webp");
      await writeFile(sourcePath, bytes);
      await refused(validateNativeAsset({ kind: "visual", sourcePath, outputPath, thumbnailPath,
        expected: { contentType: "image/gif", byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), storedContentTypes: ["image/gif", "image/png"] } },
      new AbortController().signal), "visual_asset_gif_unsupported").catch(error => { throw new Error(`${name}: ${error instanceof Error ? error.message : error}`); });
      await expect(access(outputPath)).rejects.toThrow();
      await expect(access(thumbnailPath)).rejects.toThrow();
    }
  });

  test("64 frames of 1000 x 1000 (64 million pixels) are accepted and the decode is logged", async () => {
    const lines: string[] = [];
    const original = console.warn;
    console.warn = (line: unknown) => { lines.push(String(line)); };
    try {
      const bytes = animatedGif(1000, 1000, Array.from({ length: 64 }, () => ({ delay: 10, pixels: twoColour(1000, 1000) })), { palette: TWO_COLOURS });
      expect((await validateGif(bytes)).evidence).toMatchObject({ contentType: "image/gif", width: 1000, height: 1000, frameCount: 64, durationSec: 6.4, converted: false });
    } finally { console.warn = original; }
    const logged = lines.map(line => JSON.parse(line) as Record<string, unknown>).find(line => line.message === "animated_image_validated");
    expect(logged).toMatchObject({ level: "info", frameCount: 64, pixelsDecoded: 64_000_000, durationMs: 6400 });
    expect(typeof logged?.decodeMs).toBe("number");
  });

  test("a GIF cut in the middle and one cut 20 bytes short are visual_asset_probe_failed", async () => {
    const pixels = Array.from({ length: 64 * 64 }, (_, index) => (index * 2654435761 >>> 7) % 4);
    const whole = animatedGif(64, 64, Array.from({ length: 8 }, () => ({ pixels })));
    await refused(validateGif(whole.slice(0, Math.floor(whole.length * 0.6)), "half.gif"), "visual_asset_probe_failed");
    await refused(validateGif(whole.slice(0, whole.length - 20), "short.gif"), "visual_asset_probe_failed");
    await validateGif(whole, "whole.gif");
  });

  test("a frame whose pixel stream ends early still validates: the decoder is tolerant, not an integrity check (D3)", async () => {
    const whole = animatedGif(4, 4, [{ delay: 10 }, { delay: 10 }]);
    const first = new GifReader(whole).frameInfo(0);
    // Keep the container intact but give frame 0 one data byte instead of its whole pixel stream.
    const damaged = Uint8Array.from([...whole.subarray(0, first.data_offset + 1), 1, whole[first.data_offset + 2]!, 0, ...whole.subarray(first.data_offset + first.data_length)]);
    expect(damaged.length).toBeLessThan(whole.length);
    const { evidence } = await validateGif(damaged, "tolerant.gif");
    expect(evidence).toMatchObject({ contentType: "image/gif", frameCount: 2, durationSec: 0.2, converted: false });
  });

  test("the CLI keeps stdout to the evidence JSON when the tolerant decoder warns", async () => {
    const whole = animatedGif(4, 4, [{ delay: 10 }, { delay: 10 }]);
    const first = new GifReader(whole).frameInfo(0);
    const damaged = Uint8Array.from([...whole.subarray(0, first.data_offset + 1), 1, whole[first.data_offset + 2]!, 0, ...whole.subarray(first.data_offset + first.data_length)]);
    const sourcePath = fresh("cli-tolerant.gif"); await writeFile(sourcePath, damaged);
    const child = Bun.spawn([process.execPath, "run", `${import.meta.dir}/asset-validation-cli.ts`], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    child.stdin.write(JSON.stringify({ kind: "visual", sourcePath, outputPath: fresh("cli-tolerant.bin"), thumbnailPath: fresh("cli-tolerant.webp"),
      expected: { contentType: "image/gif", byteLength: damaged.length, sha256: createHash("sha256").update(damaged).digest("hex"), storedContentTypes: ["image/gif", "image/png"] } }));
    child.stdin.end();
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ kind: "visual", contentType: "image/gif", frameCount: 2 });
    expect(stderr).toContain("gif stream shorter than expected");
  });

  test("an animated GIF narrower or shorter than 2 px is refused before decoding; 2 x 2 is accepted", async () => {
    for (const [width, height] of [[1, 4], [4, 1], [1, 1]] as const) {
      const outputPath = fresh(`thin-${width}x${height}.bin`), thumbnailPath = fresh(`thin-${width}x${height}.webp`);
      const bytes = animatedGif(width, height, [{ delay: 10 }, { delay: 10 }]);
      const sourcePath = fresh(`thin-${width}x${height}.gif`); await writeFile(sourcePath, bytes);
      await refused(validateNativeAsset({ kind: "visual", sourcePath, outputPath, thumbnailPath,
        expected: { contentType: "image/gif", byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), storedContentTypes: ["image/gif", "image/png"] } },
      new AbortController().signal), "visual_asset_probe_failed");
      expect(await Bun.file(outputPath).exists()).toBe(false);
      expect(await Bun.file(thumbnailPath).exists()).toBe(false);
    }
    await validateGif(animatedGif(2, 2, [{ delay: 10 }, { delay: 10 }]), "two-by-two.gif");
  });

  test("a GIF over the byte cap is refused before it is read", async () => {
    const sourcePath = fresh("huge.gif"), bytes = animatedGif(4, 4, [{}, {}]);
    // Padding before the trailer keeps it a valid GIF, so only the 50 MiB cap can refuse it.
    const padded = Buffer.concat([bytes.subarray(0, -1), Buffer.alloc(50 * 1024 ** 2), Buffer.from([0x3b])]);
    await writeFile(sourcePath, padded);
    await refused(validate(sourcePath, ...gifInput), "visual_asset_gif_unsupported");
  });
});

describe("video", () => {
  test("H.264 MP4 and HEVC MOV are stored unchanged with a tile from the frame at min(1 s, duration / 2)", async () => {
    const mp4 = await video("plain.mp4", "64x36");
    const { evidence, bytes, outputPath } = await validate(mp4, "visual", "video/mp4");
    expect(evidence).toMatchObject({ contentType: "video/mp4", mediaKind: "video", width: 64, height: 36, durationSec: 1, converted: false, thumbnail: { width: 64, height: 36 } });
    expect(await readFile(outputPath)).toEqual(bytes);
    const mov = await video("hevc.mov", "64x36", "-c:v", "libx265", "-x265-params", "log-level=none", "-tag:v", "hvc1");
    expect((await validate(mov, "visual", "video/quicktime")).evidence).toMatchObject({ contentType: "video/quicktime", width: 64, height: 36 });
  });

  test("an anamorphic video reports its displayed size, and a rotation of 90 or -90 swaps the sides", async () => {
    const anamorphic = await video("anamorphic.mp4", "1440x1080", "-vf", "setsar=4/3");
    expect((await validate(anamorphic, "visual", "video/mp4")).evidence).toMatchObject({ width: 1920, height: 1080, thumbnail: { width: 480, height: 270 } });
    for (const rotation of ["90", "-90", "270"]) {
      const rotated = await ffmpeg(fresh("rotated.mp4"), "-display_rotation", rotation, "-i", anamorphic, "-c", "copy");
      expect((await validate(rotated, "visual", "video/mp4")).evidence).toMatchObject({ width: 1080, height: 1920, thumbnail: { width: 270, height: 480 } });
    }
  });

  test("ProRes MOV and AV1 MP4 are refused by codec; a file with no video stream is a probe failure", async () => {
    const prores = await ffmpeg(fresh("prores.mov"), "-f", "lavfi", "-i", "color=c=red:s=64x64:r=24:d=0.2", "-c:v", "prores_ks");
    await refused(validate(prores, "visual", "video/quicktime"), "visual_asset_codec_unsupported");
    const av1 = await ffmpeg(fresh("av1.mp4"), "-f", "lavfi", "-i", "color=c=red:s=64x64:r=24:d=0.2", "-c:v", "libaom-av1", "-cpu-used", "8", "-pix_fmt", "yuv420p");
    await refused(validate(av1, "visual", "video/mp4"), "visual_asset_codec_unsupported");
    await refused(validate(await tone("audio-only.mp4", "-c:a", "aac"), "visual", "video/mp4"), "visual_asset_probe_failed");
  });
});

describe("audio", () => {
  test("MP3, WAV and M4A are stored unchanged with their real duration and no tile", async () => {
    const cases: Array<[string, string, string[]]> = [
      ["tone.mp3", "audio/mpeg", ["-c:a", "libmp3lame"]], ["tone.wav", "audio/wav", []], ["tone2.wav", "audio/x-wav", []],
      ["tone.m4a", "audio/mp4", ["-c:a", "aac"]], ["tone2.m4a", "audio/x-m4a", ["-c:a", "alac"]],
    ];
    for (const [name, contentType, args] of cases) {
      const { evidence, bytes, outputPath } = await validate(await tone(name, ...args), "audio", contentType);
      expect(evidence).toMatchObject({ kind: "audio", contentType, byteLength: bytes.length });
      expect(evidence.kind === "audio" && Math.abs(evidence.durationSec - 1)).toBeLessThan(0.1);
      expect(Object.keys(evidence).sort()).toEqual(["byteLength", "contentType", "durationSec", "kind", "sha256"]);
      expect(await readFile(outputPath)).toEqual(bytes);
    }
  });

  test("text, truncated, video-only, mislabelled and zero-length files are probe failures", async () => {
    const text = fresh("notes.mp3"); await writeFile(text, "these are not the bytes you are looking for\n");
    const mp3 = await tone("whole.mp3", "-c:a", "libmp3lame");
    const truncated = fresh("cut.mp3"); await writeFile(truncated, (await readFile(mp3)).subarray(0, 300));
    const videoOnly = await video("silent.mp4", "32x24");
    const wav = await tone("labelled.wav");
    const empty = await ffmpeg(fresh("empty.wav"), "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-frames:a", "0");
    for (const [path, contentType] of [[text, "audio/mpeg"], [truncated, "audio/mpeg"], [videoOnly, "audio/mp4"], [wav, "audio/mpeg"], [empty, "audio/wav"]] as const)
      await refused(validate(path, "audio", contentType), "audio_asset_probe_failed");
  });

  test("a payload cut short after valid headers and frames is a probe failure", async () => {
    const halved = async (path: string) => {
      const bytes = await readFile(path), cut = fresh(`half-${path.split("-").at(-1)}`);
      await writeFile(cut, bytes.subarray(0, Math.floor(bytes.length / 2) + 17));
      return cut;
    };
    const twoSeconds = (name: string, ...args: string[]) => ffmpeg(fresh(name), "-f", "lavfi", "-i", "sine=d=2", ...args);
    const mp3 = await twoSeconds("two.mp3", "-c:a", "libmp3lame");
    const m4a = await twoSeconds("two.m4a", "-c:a", "aac", "-movflags", "+faststart");
    const wav = await twoSeconds("two.wav");
    for (const [path, contentType] of [[mp3, "audio/mpeg"], [m4a, "audio/mp4"], [wav, "audio/wav"]] as const) {
      const { evidence } = await validate(path, "audio", contentType);
      expect(evidence.kind === "audio" && Math.abs(evidence.durationSec - 2)).toBeLessThan(0.05);
    }
    await refused(validate(await halved(mp3), "audio", "audio/mpeg"), "audio_asset_probe_failed");
    await refused(validate(await halved(m4a), "audio", "audio/mp4"), "audio_asset_probe_failed");
    // A WAV cut short declares what is left, so it is a shorter WAV, not a lie.
    const { evidence } = await validate(await halved(wav), "audio", "audio/wav");
    expect(evidence.kind === "audio" && Math.abs(evidence.durationSec - 1)).toBeLessThan(0.05);
  });

  test("an MP3 without a VBR header reports the demuxed length, not FFmpeg's bitrate estimate", async () => {
    // A quiet head encodes at a low bitrate, so an estimate from the first frame triples the length.
    const sourcePath = await ffmpeg(fresh("noxing.mp3"), "-f", "lavfi", "-i", "anoisesrc=d=6:c=pink,volume=enable='lt(t,2)':volume=0",
      "-ac", "2", "-c:a", "libmp3lame", "-q:a", "2", "-write_xing", "0");
    const { evidence } = await validate(sourcePath, "audio", "audio/mpeg");
    expect(evidence.kind === "audio" && Math.abs(evidence.durationSec - 6)).toBeLessThan(0.1);
  });

  test("a 87% truncated MP3 that kept its Xing header is refused", async () => {
    const mp3 = await ffmpeg(fresh("full.mp3"), "-f", "lavfi", "-i", "sine=duration=2", "-c:a", "libmp3lame");
    const bytes = await readFile(mp3), cut = fresh("cut87.mp3");
    await writeFile(cut, bytes.subarray(0, Math.floor(bytes.length * 0.87)));
    await refused(validate(cut, "audio", "audio/mpeg"), "audio_asset_probe_failed");
    const { evidence } = await validate(mp3, "audio", "audio/mpeg");
    expect(evidence.kind === "audio" && Math.abs(evidence.durationSec - 2)).toBeLessThan(0.1);
  });

  test("Info bytes inside a headerless MP3 never pick the duration or refuse it", async () => {
    for (const gate of ["lt(t,2)", "gte(t,2)"]) {
      const clean = await ffmpeg(fresh("plain.mp3"), "-f", "lavfi", "-i", `anoisesrc=d=6:c=pink:seed=1,volume=enable='${gate}':volume=0`,
        "-ac", "2", "-c:a", "libmp3lame", "-q:a", "2", "-write_xing", "0");
      const bytes = await readFile(clean);
      expect(parseMp3Header(bytes)).toMatchObject({ metadataFrame: false, declaredFrames: null, declaredBytes: null });
      const first = parseMp3Header(bytes)!.offset;
      const forged = Buffer.from(bytes);
      forged.write("Info", first + 50, "latin1");
      const forgedPath = fresh("forged.mp3"); await writeFile(forgedPath, forged);
      const [plain, tagged] = [await validate(clean, "audio", "audio/mpeg"), await validate(forgedPath, "audio", "audio/mpeg")];
      expect(tagged.evidence).toMatchObject({ kind: "audio", durationSec: (plain.evidence as { durationSec: number }).durationSec });
    }
  });

  /** Start offsets of every frame after the leading ID3v2 tag, walked with the header parser alone. */
  const frameStarts = (bytes: Buffer) => {
    let at = bytes.toString("latin1", 0, 3) === "ID3" ? 10 + (((bytes[6]! & 0x7f) << 21) | ((bytes[7]! & 0x7f) << 14) | ((bytes[8]! & 0x7f) << 7) | (bytes[9]! & 0x7f)) : 0;
    at += parseMp3Header(bytes.subarray(at))!.offset;
    const starts: number[] = [];
    for (let next = parseMp3Header(bytes.subarray(at, at + 4096)); next && at < bytes.length; next = parseMp3Header(bytes.subarray(at, at + 4096))) {
      starts.push(at); at += next.frameBytes;
    }
    return starts;
  };
  const cutTo = async (bytes: Buffer, length: number, name = "cut.mp3") => { const path = fresh(name); await writeFile(path, bytes.subarray(0, length)); return path; };

  test("a partial final frame is refused even when the missing bytes are fewer than the Info frame", async () => {
    const mp3 = await ffmpeg(fresh("full.mp3"), "-f", "lavfi", "-i", "sine=duration=2", "-c:a", "libmp3lame");
    const bytes = await readFile(mp3);
    await validate(mp3, "audio", "audio/mpeg");
    await refused(validate(await cutTo(bytes, bytes.length - 180), "audio", "audio/mpeg"), "audio_asset_probe_failed");
    await refused(validate(await cutTo(bytes, bytes.length - 1), "audio", "audio/mpeg"), "audio_asset_probe_failed");
  });

  test("a VBR file missing its whole final frame is refused at every quality", async () => {
    for (const quality of ["5", "9"]) {
      const mp3 = await ffmpeg(fresh(`vbr${quality}.mp3`), "-f", "lavfi", "-i", "sine=d=2", "-c:a", "libmp3lame", "-q:a", quality);
      const bytes = await readFile(mp3);
      expect((await validate(mp3, "audio", "audio/mpeg")).evidence.kind).toBe("audio");
      await refused(validate(await cutTo(bytes, frameStarts(bytes).at(-1)!), "audio", "audio/mpeg"), "audio_asset_probe_failed");
    }
  });

  // One test per rate: each runs its own encodes, so a loaded machine cannot push the whole matrix past one timeout.
  test.each(["8000", "11025", "16000", "22050", "44100", "48000"])("whole files pass at %s Hz, CBR and VBR", async (rate) => {
    for (const quality of [["-b:a", "64k"], ["-q:a", "2"]]) {
      const { evidence } = await validate(await tone(`rate${rate}.mp3`, "-ar", rate, "-c:a", "libmp3lame", ...quality), "audio", "audio/mpeg");
      expect(evidence.kind === "audio" && Math.abs(evidence.durationSec - 1)).toBeLessThan(0.1);
    }
  });

  test("whole files pass with ID3v1 and with CRC-protected frames", async () => {
    const tagged = await tone("v1.mp3", "-c:a", "libmp3lame", "-write_id3v1", "1", "-metadata", "title=probe");
    const taggedBytes = await readFile(tagged);
    expect(taggedBytes.toString("latin1", taggedBytes.length - 128, taggedBytes.length - 125)).toBe("TAG");
    await validate(tagged, "audio", "audio/mpeg");
    // A cut-off ID3v1 tag is no tag: its leftover bytes trail the last frame.
    await refused(validate(await cutTo(taggedBytes, taggedBytes.length - 5), "audio", "audio/mpeg"), "audio_asset_probe_failed");
    // CRC protection is the header's protection bit; the frame length does not change.
    const plain = await readFile(await tone("crc.mp3", "-c:a", "libmp3lame", "-b:a", "128k"));
    const crc = Buffer.from(plain);
    for (const start of frameStarts(plain)) crc[start + 1]! &= 0xfe;
    const crcPath = fresh("crc-protected.mp3"); await writeFile(crcPath, crc);
    await validate(crcPath, "audio", "audio/mpeg");
  });

  test("an ID3v2.4 tag with a footer passes; an FFmpeg-tagged byte count is the producer's, to the byte", async () => {
    const plain = await readFile(await tone("footer.mp3", "-c:a", "libmp3lame", "-write_id3v2", "0"));
    const body = 300, tag = Buffer.alloc(10 + body + 10);
    tag.write("ID3", 0, "latin1"); tag[3] = 4; tag[5] = 0x10; tag[8] = body >> 7; tag[9] = body & 0x7f;
    tag.write("3DI", 10 + body, "latin1"); tag[10 + body + 3] = 4;
    const withFooter = fresh("with-footer.mp3"); await writeFile(withFooter, Buffer.concat([tag, plain]));
    await validate(withFooter, "audio", "audio/mpeg");
    const header = parseMp3Header(plain)!;
    expect(header.metadataFrame).toBe(true);
    expect(header.countsTrusted).toBe(true);
    const flagsAt = Math.max(plain.indexOf("Xing"), plain.indexOf("Info")) + 7;
    expect(plain[flagsAt]! & 3).toBe(3);
    // The producer counts the metadata frame in the byte count; a count that leaves it out, or is off by one, is not the producer's.
    for (const wrong of [header.declaredBytes! - header.frameBytes, header.declaredBytes! + 1, header.declaredBytes! - header.frameBytes - 1, header.declaredBytes! - 1]) {
      const bad = Buffer.from(plain); bad.writeUInt32BE(wrong, flagsAt + 1 + 4);
      const badPath = fresh("xing-wrong.mp3"); await writeFile(badPath, bad);
      await refused(validate(badPath, "audio", "audio/mpeg"), "audio_asset_probe_failed");
    }
  });

  /** Where the LAME extension's 9-byte encoder string sits in an all-flags Xing or Info header. */
  const encoderOffset = (bytes: Buffer) => Math.max(bytes.indexOf("Xing"), bytes.indexOf("Info")) + 8 + 4 + 4 + 100 + 4;

  test.each(["8000", "11025", "12000", "16000", "22050", "24000", "32000", "44100", "48000"])("real FFmpeg headers at %s Hz carry the measured convention, and a missing last frame is refused", async (rate) => {
    {
      for (const [label, args] of [["cbr", ["-b:a", "64k"]], ["vbr", ["-q:a", "5"]]] as const) {
        const mp3 = await ffmpeg(fresh(`${label}${rate}.mp3`), "-f", "lavfi", "-i", "sine=d=2", "-ar", rate, "-c:a", "libmp3lame", ...args);
        const bytes = await readFile(mp3), header = parseMp3Header(bytes)!;
        expect({ rate, label, trusted: header.countsTrusted, encoder: bytes.toString("latin1", encoderOffset(bytes), encoderOffset(bytes) + 4) }).toEqual({ rate, label, trusted: true, encoder: "Lavc" });
        await validate(mp3, "audio", "audio/mpeg");
        await refused(validate(await cutTo(bytes, frameStarts(bytes).at(-1)!, `short${label}${rate}.mp3`), "audio", "audio/mpeg"), "audio_asset_probe_failed");
      }
    }
  });

  test.skipIf(!Bun.which("lame"))("standalone LAME output is tagged, whole files pass and a missing last frame is refused", async () => {
    const wav = await ffmpeg(fresh("lame-in.wav"), "-f", "lavfi", "-i", "sine=d=2", "-ar", "44100");
    for (const args of [[], ["-V2"], ["--abr", "112"], ["-p"], ["-b", "320"]]) {
      const out = fresh("lame.mp3");
      const run = Bun.spawn(["lame", "-S", ...args, wav, out], { stdout: "pipe", stderr: "pipe" });
      expect(await run.exited).toBe(0);
      const bytes = await readFile(out);
      expect(parseMp3Header(bytes)).toMatchObject({ metadataFrame: true, countsTrusted: true });
      expect(bytes.toString("latin1", encoderOffset(bytes), encoderOffset(bytes) + 4)).toBe("LAME");
      await validate(out, "audio", "audio/mpeg");
      await refused(validate(await cutTo(bytes, frameStarts(bytes).at(-1)!, "lame-short.mp3"), "audio", "audio/mpeg"), "audio_asset_probe_failed");
    }
  });

  test("an edited byte count is refused whole or shortened: no convention is chosen from the remaining payload", async () => {
    // 48 kHz and 32 kHz have equal-length Info and audio frames, which let a payload satisfy the other convention by accident.
    for (const rate of ["48000", "32000"]) {
      const mp3 = await ffmpeg(fresh(`collide${rate}.mp3`), "-f", "lavfi", "-i", "sine=d=2", "-ar", rate, "-c:a", "libmp3lame", "-b:a", "128k");
      const bytes = await readFile(mp3), header = parseMp3Header(bytes)!, flagsAt = Math.max(bytes.indexOf("Xing"), bytes.indexOf("Info")) + 7;
      expect(bytes[flagsAt]! & 2).toBe(2);
      const edited = Buffer.from(bytes); edited.writeUInt32BE(header.declaredBytes! - header.frameBytes, flagsAt + 1 + 4);
      const editedPath = fresh("edited.mp3"); await writeFile(editedPath, edited);
      await refused(validate(editedPath, "audio", "audio/mpeg"), "audio_asset_probe_failed");
      await refused(validate(await cutTo(edited, frameStarts(edited).at(-1)!, "edited-short.mp3"), "audio", "audio/mpeg"), "audio_asset_probe_failed");
    }
  });

  test("a tagged header's flag-present zero count is compared, not skipped", async () => {
    const mp3 = await ffmpeg(fresh("zero-counts.mp3"), "-f", "lavfi", "-i", "sine=d=2", "-ar", "48000", "-c:a", "libmp3lame", "-b:a", "128k");
    const bytes = await readFile(mp3), flagsAt = Math.max(bytes.indexOf("Xing"), bytes.indexOf("Info")) + 7;
    expect(bytes[flagsAt]! & 3).toBe(3);
    for (const [label, offsets] of [["frames", [1]], ["bytes", [5]], ["both", [1, 5]]] as const) {
      const edited = Buffer.from(bytes);
      for (const offset of offsets) edited.writeUInt32BE(0, flagsAt + offset);
      expect(parseMp3Header(edited)).toMatchObject({ countsTrusted: true, ...(label !== "bytes" ? { declaredFrames: 0 } : {}), ...(label !== "frames" ? { declaredBytes: 0 } : {}) });
      const path = fresh(`zero-${label}.mp3`); await writeFile(path, edited);
      await refused(validate(path, "audio", "audio/mpeg"), "audio_asset_probe_failed");
      await refused(validate(await cutTo(edited, frameStarts(edited).at(-1)!, `zero-${label}-short.mp3`), "audio", "audio/mpeg"), "audio_asset_probe_failed");
    }
  });

  test("an FFmpeg Xing header without its encoder tag is checked at the frame boundary only", async () => {
    const mp3 = await ffmpeg(fresh("untagged.mp3"), "-f", "lavfi", "-i", "sine=duration=2", "-c:a", "libmp3lame");
    const bytes = Buffer.from(await readFile(mp3));
    bytes.fill(0, encoderOffset(bytes), encoderOffset(bytes) + 9);
    expect(parseMp3Header(bytes)).toMatchObject({ metadataFrame: true, countsTrusted: false });
    const path = fresh("untagged-blank.mp3"); await writeFile(path, bytes);
    await validate(path, "audio", "audio/mpeg");
    // Documented limit of the contract: without a known producer a missing whole frame is a shorter MP3; a partial one is still refused.
    await validate(await cutTo(bytes, frameStarts(bytes).at(-1)!, "untagged-short.mp3"), "audio", "audio/mpeg");
    await refused(validate(await cutTo(bytes, bytes.length - 1, "untagged-partial.mp3"), "audio", "audio/mpeg"), "audio_asset_probe_failed");
  });

  test("zero padding after the last whole frame is accepted; zeros followed by anything else are refused", async () => {
    const mp3 = await tone("padded.mp3", "-c:a", "libmp3lame");
    const bytes = await readFile(mp3);
    for (const zeros of [1, 128, 1024]) {
      const path = fresh("padded-out.mp3"); await writeFile(path, Buffer.concat([bytes, Buffer.alloc(zeros)]));
      const { evidence } = await validate(path, "audio", "audio/mpeg");
      expect(evidence.kind === "audio" && Math.abs(evidence.durationSec - 1)).toBeLessThan(0.1);
    }
    const junk = fresh("padded-junk.mp3"); await writeFile(junk, Buffer.concat([bytes, Buffer.alloc(128), Buffer.from([0xff])]));
    await refused(validate(junk, "audio", "audio/mpeg"), "audio_asset_probe_failed");
  });

  test("a headerless MP3 passes whole and when cut between frames, and is refused mid-frame", async () => {
    const mp3 = await ffmpeg(fresh("headerless.mp3"), "-f", "lavfi", "-i", "sine=d=2", "-c:a", "libmp3lame", "-q:a", "5", "-write_xing", "0");
    const bytes = await readFile(mp3), starts = frameStarts(bytes);
    expect(parseMp3Header(bytes)).toMatchObject({ metadataFrame: false });
    await validate(mp3, "audio", "audio/mpeg");
    // Nothing declares how long it was, so a cut that lands exactly on a frame boundary is a shorter MP3.
    expect((await validate(await cutTo(bytes, starts.at(-1)!), "audio", "audio/mpeg")).evidence.kind).toBe("audio");
    await refused(validate(await cutTo(bytes, starts.at(-1)! + 1), "audio", "audio/mpeg"), "audio_asset_probe_failed");
    await refused(validate(await cutTo(bytes, bytes.length - 1), "audio", "audio/mpeg"), "audio_asset_probe_failed");
  });

  test("a playlist cannot make the probe open another file", async () => {
    const mp3 = await tone("target.mp3", "-c:a", "libmp3lame");
    const playlist = fresh("list.mp3"); await writeFile(playlist, `#EXTM3U\n#EXTINF:1,\n${mp3}\n`);
    await refused(validate(playlist, "audio", "audio/mpeg"), "audio_asset_probe_failed");
  });
});

test("the CLI passes audio_asset codes through", async () => {
  const sourcePath = fresh("cli.mp3"); await writeFile(sourcePath, "not audio");
  const bytes = await readFile(sourcePath);
  const child = Bun.spawn([process.execPath, "run", `${import.meta.dir}/asset-validation-cli.ts`], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write(JSON.stringify({ kind: "audio", sourcePath, outputPath: fresh("cli.bin"),
    expected: { contentType: "audio/mpeg", byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), storedContentTypes: ["audio/mpeg"] } }));
  child.stdin.end();
  expect(await child.exited).toBe(1);
  expect(JSON.parse((await new Response(child.stderr).text()).trim().split("\n").at(-1)!)).toMatchObject({ errorCode: "audio_asset_probe_failed" });
});

describe("parseMp3Header", () => {
  /** A synthetic frame: sync, version, Layer III, bitrate index 9, sample-rate index 0, mono flag. */
  function frame(options: { mpeg1: boolean; mono: boolean; tag?: { name: string; at: number; flags?: number; frames?: number; bytes?: number } }) {
    const buffer = Buffer.alloc(512);
    buffer[0] = 0xff; buffer[1] = options.mpeg1 ? 0xfb : 0xf3; buffer[2] = 0x90; buffer[3] = options.mono ? 0xc0 : 0x00;
    if (options.tag) {
      const { name, at, flags = 3, frames = 100, bytes = 40_000 } = options.tag;
      buffer.write(name, at, "latin1");
      buffer.writeUInt32BE(flags, at + 4);
      buffer.writeUInt32BE(frames, at + 8);
      buffer.writeUInt32BE(bytes, at + 12);
    }
    return buffer;
  }
  const sideInfo = (mpeg1: boolean, mono: boolean) => (mpeg1 ? (mono ? 17 : 32) : mono ? 9 : 17);

  test("reads Xing and Info counts right after the side information for each version and channel mode", () => {
    for (const mpeg1 of [true, false]) for (const mono of [true, false]) for (const name of ["Xing", "Info"]) {
      const at = 4 + sideInfo(mpeg1, mono);
      const header = parseMp3Header(frame({ mpeg1, mono, tag: { name, at } }));
      expect({ mpeg1, mono, name, header }).toEqual({ mpeg1, mono, name, header: {
        offset: 0, frameBytes: mpeg1 ? 417 : 261, samplesPerFrame: mpeg1 ? 1152 : 576, sampleRate: mpeg1 ? 44100 : 22050, metadataFrame: true, declaredFrames: 100, declaredBytes: 40_000, countsTrusted: false } });
    }
  });

  test("honours the Xing flags and finds VBRI at byte 36", () => {
    const at = 4 + sideInfo(true, false);
    expect(parseMp3Header(frame({ mpeg1: true, mono: false, tag: { name: "Xing", at, flags: 1 } }))).toMatchObject({ declaredFrames: 100, declaredBytes: null });
    expect(parseMp3Header(frame({ mpeg1: true, mono: false, tag: { name: "Xing", at, flags: 2 } }))).toMatchObject({ declaredFrames: null, declaredBytes: 100 });
    const vbri = frame({ mpeg1: true, mono: false });
    vbri.write("VBRI", 36, "latin1"); vbri.writeUInt32BE(777, 36 + 10); vbri.writeUInt32BE(55, 36 + 14);
    expect(parseMp3Header(vbri)).toMatchObject({ declaredFrames: 55, declaredBytes: 777 });
  });

  test("counts are trusted only for a Xing or Info header whose LAME extension names LAME, Lavc or Lavf", () => {
    const at = 4 + sideInfo(true, false);
    // The encoder string sits after the fields the flags announce.
    const encoderAt = (flags: number) => at + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
    for (const flags of [1, 2, 3, 7, 15]) for (const encoder of ["LAME3.100", "Lavc61.19", "Lavf\0\0\0\0\0"]) {
      const buffer = frame({ mpeg1: true, mono: false, tag: { name: "Info", at, flags } });
      buffer.write(encoder, encoderAt(flags), "latin1");
      expect(parseMp3Header(buffer)?.countsTrusted).toBe(true);
    }
    for (const encoder of ["", "GOGO3.00 ", "XING 1.00", "Lavx61.19"]) {
      const buffer = frame({ mpeg1: true, mono: false, tag: { name: "Xing", at } });
      buffer.write(encoder, encoderAt(3), "latin1");
      expect(parseMp3Header(buffer)?.countsTrusted).toBe(false);
    }
    // The string at the wrong place (flags say frames only, string where all flags would put it) does not count.
    const misplaced = frame({ mpeg1: true, mono: false, tag: { name: "Info", at, flags: 1 } });
    misplaced.write("LAME3.100", at + 120, "latin1");
    expect(parseMp3Header(misplaced)?.countsTrusted).toBe(false);
    const vbri = frame({ mpeg1: true, mono: false }); vbri.write("VBRI", 36, "latin1"); vbri.write("LAME3.100", 36 + 40, "latin1");
    expect(parseMp3Header(vbri)).toMatchObject({ metadataFrame: true, countsTrusted: false });
  });

  test("ignores a tag at the wrong offset and skips bytes that are not a valid Layer III frame", () => {
    for (const name of ["Xing", "Info", "VBRI"]) {
      const wrong = frame({ mpeg1: true, mono: false, tag: { name, at: 50 } });
      expect(parseMp3Header(wrong)).toMatchObject({ offset: 0, metadataFrame: false, declaredFrames: null, declaredBytes: null, countsTrusted: false });
    }
    // Garbage before the frame is skipped; a sync pair with a reserved bitrate or sample-rate index is no frame.
    const lead = Buffer.concat([Buffer.from([0x00, 0xff, 0xe0, 0x00, 0xff, 0xff, 0x00]), frame({ mpeg1: true, mono: true })]);
    expect(parseMp3Header(lead)?.offset).toBe(7);
    expect(parseMp3Header(Buffer.from([0xff, 0xfb, 0x00, 0x00, 0xff, 0xfb, 0xf0, 0x00]))).toBeNull();
    expect(parseMp3Header(Buffer.alloc(64))).toBeNull();
  });
});

describe("assertMp3Payload", () => {
  const source = (bytes: Uint8Array): Mp3Source => ({ size: bytes.length, read: async (offset, length) => bytes.subarray(offset, Math.min(bytes.length, offset + length)) });
  const accepts = (...parts: Buffer[]) => expect(assertMp3Payload(source(Buffer.concat(parts)))).resolves.toBeUndefined();
  const refuses = (...parts: Buffer[]) => expect(assertMp3Payload(source(Buffer.concat(parts)))).rejects.toThrow(/^audio_asset_probe_failed$/);

  /** A zero-filled Layer III frame of exactly the length its header implies. */
  function frame(options: { mpeg1?: boolean; bitrateIndex?: number; rateIndex?: number; padding?: number; crc?: boolean; mono?: boolean } = {}) {
    const { mpeg1 = true, bitrateIndex = 9, rateIndex = 0, padding = 0, crc = false, mono = false } = options;
    const kbps = (mpeg1 ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320] : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[bitrateIndex]!;
    const rate = (mpeg1 ? [44100, 48000, 32000] : [22050, 24000, 16000])[rateIndex]!;
    const buffer = Buffer.alloc(Math.floor(((mpeg1 ? 144 : 72) * kbps * 1000) / rate) + padding);
    buffer[0] = 0xff; buffer[1] = (mpeg1 ? 0xfa : 0xf2) | (crc ? 0 : 1); buffer[2] = (bitrateIndex << 4) | (rateIndex << 2) | (padding << 1); buffer[3] = mono ? 0xc0 : 0;
    return buffer;
  }
  /** A Xing, Info or VBRI frame in front of the audio, declaring what it is given. Xing and Info carry a LAME encoder tag unless `encoder` is null. */
  function metadata(kind: "Xing" | "Info" | "VBRI", frames: number, bytes: number, encoder: string | null = "LAME3.100") {
    const buffer = frame();
    if (kind === "VBRI") { buffer.write("VBRI", 36, "latin1"); buffer.writeUInt32BE(bytes, 46); buffer.writeUInt32BE(frames, 50); return buffer; }
    buffer.write(kind, 36, "latin1"); buffer[43] = 3; buffer.writeUInt32BE(frames, 44); buffer.writeUInt32BE(bytes, 48);
    if (encoder !== null) buffer.write(encoder, 52, "latin1"); // 36 + 4-byte tag + 4 flags + 4 frames + 4 bytes
    return buffer;
  }
  const audio = (count: number) => Buffer.concat(Array.from({ length: count }, (_, index) => frame({ bitrateIndex: 5 + (index % 7), padding: index % 2 })));
  const synchsafe = (value: number) => Buffer.from([(value >> 21) & 0x7f, (value >> 14) & 0x7f, (value >> 7) & 0x7f, value & 0x7f]);
  const id3v2 = (body: number, footer: boolean) => Buffer.concat([Buffer.from("ID3\x04\x00", "latin1"), Buffer.from([footer ? 0x10 : 0]), synchsafe(body), Buffer.alloc(body), footer ? Buffer.from("3DI\x04\x00\x10\0\0\0\0", "latin1") : Buffer.alloc(0)]);
  const id3v1 = () => Buffer.concat([Buffer.from("TAG", "latin1"), Buffer.alloc(125)]);
  const ape = (items: number, header: boolean) => {
    const part = (flags: number) => { const buffer = Buffer.alloc(32); buffer.write("APETAGEX", 0, "latin1"); buffer.writeUInt32LE(2000, 8); buffer.writeUInt32LE(items + 32, 12); buffer.writeUInt32LE(flags, 20); return buffer; };
    return Buffer.concat([header ? part(0xa0000000) : Buffer.alloc(0), Buffer.alloc(items), part(header ? 0x80000000 : 0)]);
  };
  const lyrics = (text: string) => Buffer.from(`LYRICSBEGIN${text}${String(11 + text.length).padStart(6, "0")}LYRICS200`, "latin1");

  test("frames that end exactly at the end of the audio pass, with and without padding, CRC and mono", async () => {
    await accepts(audio(40));
    await accepts(frame({ crc: true }), frame({ mono: true }), frame({ padding: 1 }));
    await accepts(Buffer.alloc(7), audio(5)); // junk before the first sync is skipped
    for (const rateIndex of [0, 1, 2]) await accepts(frame({ rateIndex }), frame({ rateIndex, bitrateIndex: 12 }));
    for (const rateIndex of [0, 1, 2]) await accepts(frame({ mpeg1: false, rateIndex }), frame({ mpeg1: false, rateIndex, bitrateIndex: 14 }));
  });

  test("a partial or missing last frame, leftover bytes, and any invalid header are refused", async () => {
    const whole = audio(20), last = frame({ bitrateIndex: 5 + (19 % 7), padding: 1 });
    expect(last.length).toBeGreaterThan(100);
    for (const cut of [1, 3, 4, 100, last.length - 1]) await refuses(whole.subarray(0, whole.length - cut));
    await refuses(whole, Buffer.from([0x01])); // a zero-only suffix is padding (own test below); any other leftover is not
    await refuses(whole, Buffer.from("TAG", "latin1"));
    await refuses(audio(3), Buffer.alloc(417), audio(3)); // a zeroed header mid-stream
    await refuses(audio(3), frame({ rateIndex: 1 }), audio(3)); // another sample rate
    await refuses(audio(3), frame({ mpeg1: false }), audio(3)); // another MPEG version
    await refuses(audio(3), Buffer.from([0xff, 0xfb, 0xf0, 0x00]), Buffer.alloc(300)); // bitrate index 15
    await refuses(audio(3), Buffer.from([0xff, 0xfb, 0x00, 0x00]), Buffer.alloc(300)); // free-format bitrate
    await refuses(audio(3), Buffer.from([0xff, 0xf9, 0x90, 0x00]), Buffer.alloc(300)); // Layer II
    await refuses(Buffer.alloc(600)); // no frame at all
    await refuses(Buffer.alloc(0));
  });

  test("leading ID3v2 (with a footer) and trailing ID3v1, APEv2 and Lyrics3v2 blocks are not audio", async () => {
    await accepts(id3v2(500, false), audio(8));
    await accepts(id3v2(500, true), audio(8));
    await accepts(audio(8), id3v1());
    await accepts(audio(8), ape(120, false));
    await accepts(audio(8), ape(120, true));
    await accepts(audio(8), lyrics("IND0000100"));
    await accepts(audio(8), lyrics("EAL0000100"), ape(64, true), id3v1());
    await accepts(id3v2(40, true), audio(8), ape(64, false), lyrics("abc"), id3v1());
    await accepts(audio(8), ape(40, false), id3v1());
    // A block that lies about its size or marker is no block, so its bytes trail the last frame.
    await refuses(audio(8), ape(120, false).subarray(3));
    await refuses(audio(8), Buffer.from("LYRICSBEGINxyz000014LYRICS200", "latin1"), Buffer.alloc(1));
    await refuses(audio(8), id3v1().subarray(1));
    await refuses(audio(8), ape(120, false), Buffer.alloc(2));
  });

  test("with a LAME-format encoder tag the frame count is the audio frames without the metadata frame, exactly", async () => {
    for (const kind of ["Xing", "Info"] as const) for (const encoder of ["LAME3.100", "Lavc61.19", "Lavf\0\0\0\0\0"]) {
      const body = audio(30), bytesWith = frame().length + body.length;
      await accepts(metadata(kind, 30, bytesWith, encoder), body);
      for (const declared of [28, 29, 31, 32, 33, 60]) await refuses(metadata(kind, declared, bytesWith, encoder), body);
      // A complete frame missing from the end is caught by the count, partial frames by the boundary.
      await refuses(metadata(kind, 30, bytesWith, encoder), audio(29));
      await refuses(metadata(kind, 29, bytesWith, encoder), audio(29)); // ...and the byte count still names the lost frame
    }
  });

  test("with a LAME-format encoder tag the byte count is the walked MPEG bytes including the metadata frame, to the byte", async () => {
    for (const kind of ["Xing", "Info"] as const) {
      const body = audio(30), head = frame().length;
      await accepts(metadata(kind, 30, head + body.length), body);
      for (const declared of [head + body.length + 1, head + body.length - 1, body.length, body.length - 1, body.length + 1, body.length - head]) await refuses(metadata(kind, 30, declared), body);
    }
    // Each field is checked only when its flag is set (flags are 3 in metadata(); the encoder string moves with them).
    const body = audio(10), head = frame().length;
    const only = (flags: number) => {
      const buffer = metadata("Xing", 10, head + body.length, null); buffer[43] = flags;
      let at = 44;
      if (flags & 1) { buffer.writeUInt32BE(10, at); at += 4; }
      if (flags & 2) { buffer.writeUInt32BE(head + body.length, at); at += 4; }
      buffer.write("LAME3.100", at, "latin1");
      return buffer;
    };
    await accepts(only(1), body); await accepts(only(2), body); await accepts(only(0), body);
    await refuses(only(2), audio(9));
    await refuses(only(1), audio(9)); // frames-only header: the removed last frame is refused
    await accepts(only(0), audio(9)); // declares nothing, so there is nothing to compare
    // Counts follow the audio region: tags around it are not part of either.
    await accepts(id3v2(100, true), metadata("Xing", 30, head + audio(30).length), audio(30), ape(50, true), id3v1());
  });

  test("without a known encoder tag, and under VBRI, counts are ignored and only whole frames are required", async () => {
    for (const [kind, encoder] of [["Xing", null], ["Info", null], ["Xing", "GOGO3.00 "], ["Info", "Lavx61.19"], ["VBRI", null]] as const) {
      const body = audio(30), head = frame().length;
      await accepts(metadata(kind, 30, head + body.length, encoder), body);
      await accepts(metadata(kind, 31, body.length, encoder), body); // a "byte count excludes the metadata frame" file
      await accepts(metadata(kind, 30, head + body.length, encoder), audio(29)); // a whole missing frame is a shorter file here
      await refuses(metadata(kind, 30, head + body.length, encoder), body.subarray(0, body.length - 1));
      await refuses(metadata(kind, 30, head + body.length, encoder), Buffer.concat([body, Buffer.from([0xff, 0xfb, 0x90])]));
    }
  });

  test("an all-zero suffix after the last whole frame is padding; anything else after it, or inside a frame, is refused", async () => {
    const body = audio(30), head = frame().length, tagged = metadata("Xing", 30, head + body.length);
    for (const zeros of [1, 3, 4, 5, 128, 1024]) {
      await accepts(audio(8), Buffer.alloc(zeros));
      await accepts(tagged, body, Buffer.alloc(zeros)); // declared counts are compared without the padding
      await accepts(id3v2(40, true), audio(8), Buffer.alloc(zeros), id3v1());
      await refuses(tagged, audio(29), Buffer.alloc(zeros)); // padding does not hide a missing frame under a trusted header
    }
    await accepts(audio(8), Buffer.alloc(3 * 1024 ** 2)); // a suffix longer than one read chunk
    for (const junk of [Buffer.from([0xff]), Buffer.from([0x01]), Buffer.from("TAG", "latin1"), frame({ rateIndex: 1 })]) {
      await refuses(audio(8), Buffer.alloc(128), junk);
      await refuses(audio(8), Buffer.alloc(1024), junk, Buffer.alloc(300));
    }
    await refuses(audio(8), Buffer.alloc(2 * 1024 ** 2), Buffer.from([0x01])); // a non-zero byte after a run longer than one chunk
    // A final frame cut short is damaged payload; zero bytes after it cannot make it whole, and none count inside a frame.
    const last = frame({ bitrateIndex: 5 + (7 % 7), padding: 1 });
    await refuses(audio(7), last.subarray(0, last.length - 10));
    await refuses(audio(7), last.subarray(0, last.length - 10), Buffer.alloc(8));
    await refuses(audio(7), last.subarray(0, 100), Buffer.alloc(100)); // zeros inside the frame are payload that stops short of its length
    await refuses(audio(7), last, Buffer.alloc(100), last); // a frame after padding
  });

  test("a stream longer than one read chunk, headers straddling the chunk edge, walks to the same verdict", async () => {
    const body = Buffer.concat(Array.from({ length: 3200 }, () => frame({ bitrateIndex: 9 })));
    expect(body.length).toBeGreaterThan(2 * 1024 ** 2 - 1_000_000);
    await accepts(metadata("Xing", 3200, frame().length + body.length), body);
    await refuses(metadata("Xing", 3200, frame().length + body.length), body.subarray(0, body.length - 1));
    await refuses(metadata("Xing", 3200, frame().length + body.length), body.subarray(0, body.length - frame().length));
    // The walker reads bounded chunks, never the whole file.
    let largest = 0;
    await assertMp3Payload({ size: body.length, read: async (offset, length) => { if (offset > 0) largest = Math.max(largest, length); return body.subarray(offset, Math.min(body.length, offset + length)); } });
    expect(largest).toBeLessThanOrEqual(1024 ** 2);
  });

  test("an aborted signal stops the walk", async () => {
    const controller = new AbortController(); controller.abort();
    await expect(assertMp3Payload(source(audio(10)), controller.signal)).rejects.toBeDefined();
  });
});
