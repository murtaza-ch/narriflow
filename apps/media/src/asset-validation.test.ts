import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateNativeAsset } from "./asset-validation";

let directory = "";
beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), "nf-asset-validation-")); });
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

let counter = 0;
const fresh = (name: string) => join(directory, `${++counter}-${name}`);
const expectedOf = (bytes: Buffer, contentType: string) => ({ contentType, byteLength: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });

async function validate(sourcePath: string, contentType: string) {
  const bytes = await readFile(sourcePath);
  const outputPath = fresh("validated.bin");
  const evidence = await validateNativeAsset({ kind: "visual", sourcePath, outputPath, expected: expectedOf(bytes, contentType) }, new AbortController().signal);
  return { evidence, bytes, outputPath };
}
async function refused(promise: Promise<unknown>, code: string) { await expect(promise).rejects.toThrow(new RegExp(`^${code}$`)); }

describe("generated images", () => {
  test("PNG, JPEG and WebP are stored unchanged", async () => {
    const { default: sharp } = await import("sharp");
    for (const [format, contentType] of [["png", "image/png"], ["jpeg", "image/jpeg"], ["webp", "image/webp"]] as const) {
      const sourcePath = fresh(`input.${format}`);
      await writeFile(sourcePath, await sharp({ create: { width: 1200, height: 600, channels: 3, background: "#4488bb" } }).toFormat(format).toBuffer());
      const { evidence, bytes, outputPath } = await validate(sourcePath, contentType);
      expect(evidence).toEqual({ kind: "visual", sha256: createHash("sha256").update(bytes).digest("hex"), byteLength: bytes.length, contentType, mediaKind: "image", width: 1200, height: 600, durationSec: null, converted: false });
      expect(await readFile(outputPath)).toEqual(bytes);
    }
  });

  test("EXIF orientations 5 to 8 report the upright size", async () => {
    const { default: sharp } = await import("sharp");
    for (const orientation of [1, 5, 6, 7, 8]) {
      const sourcePath = fresh("oriented.jpg");
      await writeFile(sourcePath, await sharp({ create: { width: 64, height: 32, channels: 3, background: "#ff0000" } }).jpeg().withMetadata({ orientation }).toBuffer());
      const { evidence } = await validate(sourcePath, "image/jpeg");
      expect(evidence).toMatchObject(orientation >= 5 ? { width: 32, height: 64 } : { width: 64, height: 32 });
    }
  });

  test("under 2 px a side is a probe failure; a PNG sent as JPEG is a MIME mismatch; a GIF is no generated image; nothing is written", async () => {
    const { default: sharp } = await import("sharp");
    const thin = fresh("thin.png");
    await writeFile(thin, await sharp({ create: { width: 1, height: 40, channels: 3, background: "#000" } }).png().toBuffer());
    await refused(validate(thin, "image/png"), "visual_asset_probe_failed");
    const png = fresh("real.png");
    await writeFile(png, await sharp({ create: { width: 8, height: 8, channels: 3, background: "#000" } }).png().toBuffer());
    const bytes = await readFile(png), outputPath = fresh("never.bin");
    await refused(validateNativeAsset({ kind: "visual", sourcePath: png, outputPath, expected: expectedOf(bytes, "image/jpeg") }, new AbortController().signal), "visual_asset_mime_mismatch");
    await expect(access(outputPath)).rejects.toBeDefined();
    const gif = fresh("still.gif");
    await writeFile(gif, await sharp({ create: { width: 8, height: 8, channels: 3, background: "#000" } }).gif().toBuffer());
    await refused(validate(gif, "image/gif"), "visual_asset_probe_failed");
  });

  test("a fingerprint or size the command does not match is refused before any decode", async () => {
    const { default: sharp } = await import("sharp");
    const sourcePath = fresh("input.png");
    await writeFile(sourcePath, await sharp({ create: { width: 8, height: 8, channels: 3, background: "#000" } }).png().toBuffer());
    const bytes = await readFile(sourcePath);
    const signal = new AbortController().signal;
    await refused(validateNativeAsset({ kind: "visual", sourcePath, outputPath: fresh("a.bin"), expected: { ...expectedOf(bytes, "image/png"), sha256: "0".repeat(64) } }, signal), "asset_validation_fingerprint_mismatch");
    await refused(validateNativeAsset({ kind: "visual", sourcePath, outputPath: fresh("b.bin"), expected: { ...expectedOf(bytes, "image/png"), byteLength: bytes.length + 1 } }, signal), "asset_validation_size_mismatch");
  });

  test("a command for an upload kind is not accepted", async () => {
    const sourcePath = fresh("font.ttf");
    await writeFile(sourcePath, "x");
    await expect(validateNativeAsset({ kind: "font", sourcePath, outputPath: fresh("c.bin"), expected: expectedOf(Buffer.from("x"), "font/ttf") }, new AbortController().signal)).rejects.toThrow();
  });
});
