import { describe, expect, test } from "bun:test";
import { GifWriter } from "omggif";
import sharp from "sharp";
import { convertStillGif, convertSvgToPng } from "./asset-conversion";
import { ACCEPTED_SVGS, NS, svg } from "./svg-policy.fixtures";

const encode = (source: string) => new TextEncoder().encode(source);

/** A sharp that records every call and must not be reached when `forbidden`. */
function sharpSpy(forbidden = false) {
  const calls: Array<{ input: unknown; options: unknown }> = [];
  const spy = ((input: unknown, options: unknown) => {
    if (forbidden) throw new Error("sharp was called");
    calls.push({ input, options });
    return (sharp as unknown as (input: unknown, options: unknown) => unknown)(input, options);
  }) as unknown as typeof sharp;
  return { spy, calls };
}

function gif(width: number, height: number, frames: Array<{ pixels: number[]; transparent?: number }>, palette = [0xff0000, 0x00ff00, 0x0000ff, 0xffffff]) {
  const buffer = new Uint8Array(4096 + width * height * frames.length * 2);
  const writer = new GifWriter(buffer, width, height, { palette, loop: 0 });
  for (const frame of frames) writer.addFrame(0, 0, width, height, frame.pixels, { delay: 10, ...frame.transparent !== undefined && { transparent: frame.transparent } });
  return buffer.slice(0, writer.end());
}

describe("SVG", () => {
  test("proof: a viewBox-only SVG renders at 4096 px on its long side with a hard edge", async () => {
    const converted = await convertSvgToPng(encode(svg(`<rect width="10" height="10" fill="#ff0000"/>`, `${NS} viewBox="0 0 20 10"`)));
    expect([converted.width, converted.height]).toEqual([4096, 2048]);
    const { data, info } = await sharp(converted.png).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([4096, 2048, 4]);
    const row = 1024, pixel = (x: number) => [...data.subarray((row * info.width + x) * 4, (row * info.width + x) * 4 + 4)];
    expect(pixel(0)).toEqual([255, 0, 0, 255]);
    expect(pixel(4095)).toEqual([0, 0, 0, 0]);
    let lastFill = 0, firstClear = info.width - 1;
    for (let x = 0; x < info.width; x += 1) if (pixel(x)[3] === 255) lastFill = x;
    for (let x = info.width - 1; x >= 0; x -= 1) if (pixel(x)[3] === 0) firstClear = x;
    expect(firstClear - lastFill).toBeGreaterThan(0);
    expect(firstClear - lastFill).toBeLessThanOrEqual(2);
  });

  test("renders the in-memory bytes with the pixel limit, as a PNG with alpha", async () => {
    const { spy, calls } = sharpSpy();
    const converted = await convertSvgToPng(encode(svg(`<rect width="5" height="10"/>`)), { sharp: spy });
    expect(Buffer.isBuffer(calls[0]!.input)).toBe(true);
    expect(calls[0]!.options).toEqual({ limitInputPixels: 268_435_456, unlimited: false });
    const metadata = await sharp(converted.png).metadata();
    expect(metadata).toMatchObject({ format: "png", width: 4096, height: 4096, hasAlpha: true, channels: 4 });
  });

  test("absolute units scale once: an A4 page in millimetres keeps its shape", async () => {
    const converted = await convertSvgToPng(encode(svg(`<rect width="10" height="10"/>`, `${NS} width="210mm" height="297mm"`)));
    expect([converted.width, converted.height]).toEqual([2897, 4096]);
  });

  test("a large declared size (8000x6000, over 40 MP) converts at 4096 px, within the declared-area limit", async () => {
    const converted = await convertSvgToPng(encode(svg(`<rect width="10" height="10"/>`, `${NS} width="8000" height="6000"`)));
    expect([converted.width, converted.height]).toEqual([4096, 3072]);
  });

  test("the same bytes convert to the same PNG bytes", async () => {
    const bytes = encode(svg(`<defs><linearGradient id="g"><stop offset="0" stop-color="#f80"/><stop offset="1" stop-color="#08f" stop-opacity="0.4"/></linearGradient></defs><circle cx="5" cy="5" r="4" fill="url(#g)"/>`));
    const [first, second] = [await convertSvgToPng(bytes), await convertSvgToPng(bytes)];
    expect(first.png.equals(second.png)).toBe(true);
  });

  test("every accepted fixture converts", async () => {
    for (const [name, source] of ACCEPTED_SVGS) {
      const converted = await convertSvgToPng(typeof source === "string" ? encode(source) : source);
      expect({ name, long: Math.max(converted.width, converted.height) }).toEqual({ name, long: 4096 });
    }
  }, 30_000);

  test("a billion-laughs file is refused at the DOCTYPE and never reaches sharp", async () => {
    const { spy } = sharpSpy(true);
    const lol = `<!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]>`;
    await expect(convertSvgToPng(encode(`${lol}${svg(`<desc>&c;</desc>`)}`), { sharp: spy })).rejects.toThrow(/^visual_asset_svg_unsupported$/);
    await expect(convertSvgToPng(encode(svg(`<text>Hi</text>`)), { sharp: spy })).rejects.toThrow(/^visual_asset_svg_text$/);
  });

  test("a render error, a PNG over the byte cap and an output over the pixel cap are unsupported", async () => {
    // Declared at more than 16384 x 16384 at 72 dpi: sharp's input pixel limit refuses it.
    await expect(convertSvgToPng(encode(svg(`<rect width="10" height="10"/>`, `${NS} width="20000" height="20000"`)))).rejects.toThrow(/^visual_asset_svg_unsupported$/);
    const bytes = encode(svg(`<rect width="5" height="10" fill="red"/>`));
    await expect(convertSvgToPng(bytes, { limits: { maxPngBytes: 100 } })).rejects.toThrow(/^visual_asset_svg_unsupported$/);
    await expect(convertSvgToPng(bytes, { limits: { maxPixels: 4096 * 4096 - 1 } })).rejects.toThrow(/^visual_asset_svg_unsupported$/);
  });
});

describe("still GIF", () => {
  test("frame 0 is stored as a PNG with alpha", async () => {
    const converted = await convertStillGif(gif(4, 2, [{ pixels: [0, 1, 2, 3, 3, 2, 1, 0], transparent: 3 }]));
    expect([converted.width, converted.height]).toEqual([4, 2]);
    const { data, info } = await sharp(converted.png).raw().toBuffer({ resolveWithObject: true });
    expect((await sharp(converted.png).metadata()).format).toBe("png");
    expect(info.channels).toBe(4);
    expect([...data.subarray(0, 16)]).toEqual([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 0, 0, 0, 0]);
    expect(converted.rgba.equals(data)).toBe(true);
  });

  test("the same GIF converts to the same PNG bytes", async () => {
    const bytes = gif(3, 3, [{ pixels: [0, 1, 2, 3, 0, 1, 2, 3, 0] }]);
    expect((await convertStillGif(bytes)).png.equals((await convertStillGif(bytes)).png)).toBe(true);
  });

  test("more than one frame is unsupported until animated GIFs land", async () => {
    await expect(convertStillGif(gif(2, 2, [{ pixels: [0, 1, 2, 3] }, { pixels: [3, 2, 1, 0] }]))).rejects.toThrow(/^visual_asset_gif_unsupported$/);
  });

  test("an unreadable GIF is a probe failure", async () => {
    await expect(convertStillGif(encode("GIF89a not really"))).rejects.toThrow(/^visual_asset_probe_failed$/);
  });

  test("over the pixel cap, over the PNG byte cap, or wider than 16384 px is unsupported", async () => {
    const small = gif(4, 2, [{ pixels: [0, 1, 2, 3, 3, 2, 1, 0] }]);
    await expect(convertStillGif(small, { limits: { maxPixels: 7 } })).rejects.toThrow(/^visual_asset_gif_unsupported$/);
    await expect(convertStillGif(small, { limits: { maxPngBytes: 10 } })).rejects.toThrow(/^visual_asset_gif_unsupported$/);
    const { spy } = sharpSpy(true);
    await expect(convertStillGif(gif(16_385, 2, [{ pixels: new Array(16_385 * 2).fill(0) }]), { sharp: spy })).rejects.toThrow(/^visual_asset_gif_unsupported$/);
  });
});
