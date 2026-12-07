import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { parseBrandFont } from "../../../apps/media/src/brand-font-parser";
import { parseWorkerBrandFont } from "./worker-font-parser";

const CAPTION_FONTS_DIR = resolve(import.meta.dir, "../../caption-fonts/fonts");

/** Wraps an uncompressed SFNT (.ttf/.otf) into a spec-valid untransformed WOFF2 buffer. */
function wrapSfntAsWoff2(sfnt: Uint8Array): Uint8Array {
  const view = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  const numTables = view.getUint16(4, false);
  const entries: Array<{ tag: string; data: Uint8Array }> = [];
  for (let i = 0; i < numTables; i += 1) {
    const base = 12 + i * 16;
    const tag = String.fromCharCode(sfnt[base]!, sfnt[base + 1]!, sfnt[base + 2]!, sfnt[base + 3]!);
    const offset = view.getUint32(base + 8, false);
    const length = view.getUint32(base + 12, false);
    entries.push({ tag, data: sfnt.subarray(offset, offset + length) });
  }
  const encodeUIntBase128 = (n: number): number[] => {
    const out: number[] = [n & 0x7f];
    let v = n >>> 7;
    while (v > 0) {
      out.unshift((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    return out;
  };
  const dirBytes: number[] = [];
  const rawChunks: Uint8Array[] = [];
  for (const entry of entries) {
    // Use tagIndex = 63 (custom 4-byte tag) + transformVersion = 3 for glyf/loca (untransformed) or 0 for others.
    const untransformedVersion = entry.tag === "glyf" || entry.tag === "loca" ? 3 : 0;
    dirBytes.push((untransformedVersion << 6) | 63);
    for (let i = 0; i < 4; i += 1) dirBytes.push(entry.tag.charCodeAt(i));
    dirBytes.push(...encodeUIntBase128(entry.data.byteLength));
    rawChunks.push(entry.data);
  }
  const totalRaw = rawChunks.reduce((sum, c) => sum + c.byteLength, 0);
  const concat = new Uint8Array(totalRaw);
  let pos = 0;
  for (const chunk of rawChunks) {
    concat.set(chunk, pos);
    pos += chunk.byteLength;
  }
  const compressed = new Uint8Array(brotliCompressSync(concat));
  const totalLength = 48 + dirBytes.length + compressed.byteLength;
  const out = new Uint8Array(totalLength);
  const outView = new DataView(out.buffer);
  out.set([0x77, 0x4f, 0x46, 0x32], 0); // wOF2
  out.set(sfnt.subarray(0, 4), 4); // flavor
  outView.setUint32(8, totalLength, false);
  outView.setUint16(12, numTables, false);
  outView.setUint16(14, 0, false);
  outView.setUint32(16, sfnt.byteLength, false);
  outView.setUint32(20, compressed.byteLength, false);
  out.set(dirBytes, 48);
  out.set(compressed, 48 + dirBytes.length);
  return out;
}

describe("parseWorkerBrandFont", () => {
  const fontFiles = readdirSync(CAPTION_FONTS_DIR).filter((name) => /\.(ttf|otf)$/i.test(name));

  test("matches fontkit bit-for-bit on every real TTF and OTF font in packages/caption-fonts", () => {
    expect(fontFiles.length).toBeGreaterThan(5);
    for (const file of fontFiles) {
      const bytes = new Uint8Array(readFileSync(resolve(CAPTION_FONTS_DIR, file)));
      const expected = parseBrandFont(bytes);
      const actual = parseWorkerBrandFont(bytes);
      expect(actual).toEqual(expected);
    }
  });

  test("parses WOFF2 fonts (Brotli-compressed SFNT) with exact metric parity", () => {
    const ttfFile = fontFiles.find((name) => name.endsWith(".ttf"))!;
    const ttfBytes = new Uint8Array(readFileSync(resolve(CAPTION_FONTS_DIR, ttfFile)));
    const expected = parseBrandFont(ttfBytes);
    const woff2Bytes = wrapSfntAsWoff2(ttfBytes);
    const actual = parseWorkerBrandFont(woff2Bytes);
    expect(actual).toEqual({ ...expected, format: "woff2" });
  });

  test("rejects font collections, corrupt bytes, and empty inputs with exact error codes", () => {
    expect(() => parseWorkerBrandFont(new Uint8Array([0x74, 0x74, 0x63, 0x66, 0, 0]))).toThrow(
      expect.objectContaining({ code: "brand_font_collection_unsupported" }),
    );
    expect(() => parseWorkerBrandFont(new Uint8Array([1, 2, 3]))).toThrow(
      expect.objectContaining({ code: "brand_font_malformed" }),
    );
    expect(() => parseWorkerBrandFont(new TextEncoder().encode("not a font file at all"))).toThrow(
      expect.objectContaining({ code: "brand_font_malformed" }),
    );
  });
});
