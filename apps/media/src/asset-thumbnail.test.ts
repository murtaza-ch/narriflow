import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeThumbnail } from "./asset-thumbnail";

let directory = "";
beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), "nf-asset-thumbnail-")); });
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

test("raw RGBA keeps its alpha and fits 480 px on the long side", async () => {
  const { default: sharp } = await import("sharp");
  const width = 1000, height = 400, data = new Uint8Array(width * height * 4);
  for (let index = 0; index < data.length; index += 4) data.set([255, 0, 0, index < data.length / 2 ? 0 : 255], index);
  const tile = await makeThumbnail({ kind: "rgba", data, width, height });
  expect({ width: tile.width, height: tile.height }).toEqual({ width: 480, height: 192 });
  const metadata = await sharp(tile.data).metadata();
  expect({ format: metadata.format, width: metadata.width, height: metadata.height, hasAlpha: metadata.hasAlpha }).toEqual({ format: "webp", width: 480, height: 192, hasAlpha: true });
});

test("a small picture is not enlarged", async () => {
  const tile = await makeThumbnail({ kind: "rgba", data: new Uint8Array(20 * 10 * 4).fill(200), width: 20, height: 10 });
  expect({ width: tile.width, height: tile.height }).toEqual({ width: 20, height: 10 });
});

test("noise that would not fit at the first quality is lowered until it fits 262144 bytes", async () => {
  const { default: sharp } = await import("sharp");
  const width = 480, height = 480, data = new Uint8Array(randomBytes(width * height * 4));
  const first = await sharp(data, { raw: { width, height, channels: 4 } }).webp({ quality: 80, alphaQuality: 80, effort: 4 }).toBuffer();
  const tile = await makeThumbnail({ kind: "rgba", data, width, height });
  expect(first.length).toBeGreaterThan(262_144);
  expect(tile.data.length).toBeLessThanOrEqual(262_144);
});

test("a video whose frame cannot be decoded is a probe failure", async () => {
  const path = join(directory, "broken.mp4");
  await writeFile(path, Buffer.concat([Buffer.from("\0\0\0\x20ftypisom\0\0\x02\0isomiso2avc1mp41"), randomBytes(4096)]));
  await expect(makeThumbnail({ kind: "video", path, timeSec: 0, signal: new AbortController().signal })).rejects.toThrow(/^visual_asset_probe_failed$/);
});

test("a cancelled video frame extraction stays a cancellation", async () => {
  const controller = new AbortController(); controller.abort(new Error("asset_validation_cancelled"));
  await expect(makeThumbnail({ kind: "video", path: join(directory, "none.mp4"), timeSec: 0, signal: controller.signal })).rejects.not.toThrow(/^visual_asset_probe_failed$/);
});
