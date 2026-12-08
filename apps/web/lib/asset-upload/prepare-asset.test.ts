import { describe, expect, test } from "bun:test";
import type { AssetUploadThumbnail } from "@narriflow/validators";
import { Window } from "happy-dom";
import type { SourceContentType } from "./file-check";
import { browserPlatform, type Picture, type PreparePlatform, PrepareRefusal, prepareAsset, SVG_LONG_SIDE_PX } from "./prepare-asset";
import { MESSAGES } from "./upload-messages";

// --- fakes -----------------------------------------------------------------------

const TILE: AssetUploadThumbnail = { contentType: "image/webp", data: "UklGRg==", width: 480, height: 270 } as AssetUploadThumbnail;
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function platform(overrides: Partial<PreparePlatform> = {}) {
  const window = new Window();
  const drawn: { svg: string[]; rgba: Array<{ width: number; height: number; pixels: number[] }>; png: Array<[number, number]> } = {
    svg: [],
    rgba: [],
    png: [],
  };
  const fake: PreparePlatform = {
    parseXml: (text) => new window.DOMParser().parseFromString(text, "image/svg+xml") as unknown as Document,
    serializeXml: (document) => new window.XMLSerializer().serializeToString(document as never),
    svgPicture: async (svg) => {
      drawn.svg.push(await svg.text());
      return { width: 0, height: 0, source: {} as CanvasImageSource };
    },
    bitmap: async () => ({ width: 640, height: 480, source: {} as CanvasImageSource }),
    rgbaPicture: (rgba, width, height) => {
      drawn.rgba.push({ width, height, pixels: Array.from(rgba) });
      return { width, height, source: {} as CanvasImageSource };
    },
    video: async () => ({ width: 1920, height: 1080, durationSec: 12.5, frame: { width: 1920, height: 1080, source: {} as CanvasImageSource } }),
    audioDuration: async () => 42.25,
    png: async (_picture: Picture, width: number, height: number) => {
      drawn.png.push([width, height]);
      return new Blob([PNG_BYTES], { type: "image/png" });
    },
    thumbnail: async () => TILE,
    ...overrides,
  };
  return { fake, drawn };
}

async function sha256(bytes: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await bytes.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function prepare(file: File, contentType: SourceContentType, fake: PreparePlatform) {
  const kind = contentType.startsWith("video/") ? "video" : contentType.startsWith("audio/") ? "audio" : contentType.startsWith("font/") ? "font" : "image";
  return prepareAsset(file, { contentType, kind, signal: new AbortController().signal, hash: (bytes) => sha256(bytes) }, fake);
}

async function refusalOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PrepareRefusal) return error.upload;
    throw error;
  }
  throw new Error("Expected a refusal");
}

/**
 * A GIF with a 4-colour global table whose frames are full-screen pictures of palette indexes. The LZW stream
 * sends a clear code before every pixel, so every code stays 3 bits wide and the table never grows.
 */
function gif(width: number, height: number, frames: Array<{ pixels: number[]; delay: number }>): Uint8Array {
  const out: number[] = [...new TextEncoder().encode("GIF89a")];
  const u16 = (value: number) => out.push(value & 0xff, value >> 8);
  u16(width);
  u16(height);
  out.push(0x81, 0, 0);
  out.push(0xff, 0, 0, 0, 0xff, 0, 0, 0, 0xff, 0xff, 0xff, 0xff);
  for (const frame of frames) {
    out.push(0x21, 0xf9, 4, 0x04);
    u16(frame.delay);
    out.push(0, 0);
    out.push(0x2c);
    u16(0);
    u16(0);
    u16(width);
    u16(height);
    out.push(0, 2);
    const codes = [...frame.pixels.flatMap((pixel) => [4, pixel]), 5];
    const data: number[] = [];
    let buffer = 0;
    let bits = 0;
    for (const code of codes) {
      buffer |= code << bits;
      bits += 3;
      while (bits >= 8) {
        data.push(buffer & 0xff);
        buffer >>= 8;
        bits -= 8;
      }
    }
    if (bits > 0) data.push(buffer & 0xff);
    for (let index = 0; index < data.length; index += 255) {
      const block = data.slice(index, index + 255);
      out.push(block.length, ...block);
    }
    out.push(0);
  }
  out.push(0x3b);
  return new Uint8Array(out);
}

const file = (bytes: BlobPart, name: string, type = "") => new File([bytes], name, { type });

// --- SVG -------------------------------------------------------------------------

describe("SVG", () => {
  test("is drawn to a PNG at the long side, from a viewBox, and offered as <name>.png with the PNG's hash", async () => {
    const { fake, drawn } = platform();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100"/></svg>';
    const prepared = await prepare(file(svg, "logo.svg"), "image/svg+xml", fake);
    expect(prepared).toMatchObject({ contentType: "image/png", filename: "logo.png", metadata: { width: SVG_LONG_SIDE_PX, height: SVG_LONG_SIDE_PX / 2 }, thumbnail: TILE });
    expect(new Uint8Array(await prepared.bytes.arrayBuffer())).toEqual(PNG_BYTES);
    expect(prepared.fingerprint).toBe(await sha256(new Blob([PNG_BYTES])));
    expect(drawn.png).toEqual([[4096, 2048]]);
    expect(drawn.svg[0]).toContain('width="4096"');
    expect(drawn.svg[0]).toContain('height="2048"');
  });

  test("takes its size from absolute width and height when it has no viewBox, and gets one", async () => {
    const { fake, drawn } = platform();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="48pt"><circle r="4"/></svg>';
    const prepared = await prepare(file(svg, "dot.svg"), "image/svg+xml", fake);
    // 1 in = 96 px, 48 pt = 64 px.
    expect(prepared.metadata).toEqual({ width: 4096, height: Math.round((64 / 96) * 4096) });
    expect(drawn.svg[0]).toContain('viewBox="0 0 96 64"');
  });

  test("refuses live text, invalid XML, a non-SVG root and an SVG without a size", async () => {
    const { fake } = platform();
    const svg = (body: string, attributes = 'viewBox="0 0 10 10"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;
    expect(await refusalOf(prepare(file(svg("<text>Hi</text>"), "a.svg"), "image/svg+xml", fake))).toEqual(MESSAGES.svgText);
    expect(await refusalOf(prepare(file(svg("<g><tspan>x</tspan></g>"), "a.svg"), "image/svg+xml", fake))).toEqual(MESSAGES.svgText);
    expect(await refusalOf(prepare(file("<svg xmlns='http://www.w3.org/2000/svg'><rect></svg>", "a.svg"), "image/svg+xml", fake))).toEqual(
      MESSAGES.svgUnsupported,
    );
    expect(await refusalOf(prepare(file("<html><body/></html>", "a.svg"), "image/svg+xml", fake))).toEqual(MESSAGES.svgUnsupported);
    expect(await refusalOf(prepare(file(svg("<rect/>", 'width="100%" height="100%"'), "a.svg"), "image/svg+xml", fake))).toEqual(
      MESSAGES.svgUnsupported,
    );
    expect(await refusalOf(prepare(file(new Uint8Array([0xff, 0xfe, 0x00]), "a.svg"), "image/svg+xml", fake))).toEqual(MESSAGES.svgUnsupported);
  });

  test("a browser that can't draw it refuses it as unconvertible", async () => {
    const { fake } = platform({ svgPicture: async () => Promise.reject(new Error("decode")) });
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>';
    expect(await refusalOf(prepare(file(svg, "a.svg"), "image/svg+xml", fake))).toEqual(MESSAGES.svgUnsupported);
  });
});

// --- GIF -------------------------------------------------------------------------

describe("GIF", () => {
  test("a one-frame GIF becomes a PNG of its pixels", async () => {
    const { fake, drawn } = platform();
    const prepared = await prepare(file(gif(2, 1, [{ pixels: [0, 2], delay: 0 }]), "still.gif"), "image/gif", fake);
    expect(prepared).toMatchObject({ contentType: "image/png", filename: "still.png", metadata: { width: 2, height: 1 }, thumbnail: TILE });
    expect(drawn.rgba).toEqual([{ width: 2, height: 1, pixels: [255, 0, 0, 255, 0, 0, 255, 255] }]);
    expect(drawn.png).toEqual([[2, 1]]);
    expect(prepared.fingerprint).toBe(await sha256(new Blob([PNG_BYTES])));
  });

  test("an animated GIF keeps its bytes, with the decoder's duration and frame 0 as the tile", async () => {
    const { fake, drawn } = platform();
    const bytes = gif(2, 1, [
      { pixels: [1, 1], delay: 10 },
      { pixels: [3, 3], delay: 25 },
    ]);
    const prepared = await prepare(file(bytes, "loop.gif"), "image/gif", fake);
    expect(prepared).toMatchObject({ contentType: "image/gif", filename: "loop.gif", metadata: { width: 2, height: 1, durationSec: 0.35 }, thumbnail: TILE });
    expect(new Uint8Array(await prepared.bytes.arrayBuffer())).toEqual(bytes);
    expect(prepared.fingerprint).toBe(await sha256(new Blob([bytes])));
    expect(drawn.rgba[0]?.pixels).toEqual([0, 255, 0, 255, 0, 255, 0, 255]);
    expect(drawn.png).toEqual([]);
  });

  test("an animated GIF outside the limits, or a malformed one, is refused", async () => {
    const { fake } = platform();
    const wide = gif(2049, 1, [
      { pixels: Array(2049).fill(0), delay: 10 },
      { pixels: Array(2049).fill(1), delay: 10 },
    ]);
    expect(await refusalOf(prepare(file(wide, "wide.gif"), "image/gif", fake))).toEqual(MESSAGES.gifUnsupported);
    const tooLong = gif(1, 1, [
      { pixels: [0], delay: 4000 },
      { pixels: [1], delay: 3000 },
    ]);
    expect(await refusalOf(prepare(file(tooLong, "long.gif"), "image/gif", fake))).toEqual(MESSAGES.gifUnsupported);
    expect(await refusalOf(prepare(file("GIF89a nope", "bad.gif"), "image/gif", fake))).toEqual({
      title: "“bad.gif” couldn't be read",
      description: "The file is damaged or isn't a real image.",
    });
  });
});

// --- images, video, audio, fonts -------------------------------------------------

describe("metadata", () => {
  test("an image keeps its bytes and sends its decoded size and a tile", async () => {
    const { fake } = platform();
    const source = file(new Uint8Array([1, 2, 3]), "photo.jpg", "image/jpeg");
    const prepared = await prepare(source, "image/jpeg", fake);
    expect(prepared).toMatchObject({ bytes: source, contentType: "image/jpeg", filename: "photo.jpg", metadata: { width: 640, height: 480 }, thumbnail: TILE });
    expect(prepared.fingerprint).toBe(await sha256(source));
  });

  test("an image the browser can't decode is unreadable; one over 16384 px a side is too large", async () => {
    expect(await refusalOf(prepare(file("x", "a.png"), "image/png", platform({ bitmap: () => Promise.reject(new Error("decode")) }).fake))).toMatchObject({
      title: "“a.png” couldn't be read",
    });
    const huge = platform({ bitmap: async () => ({ width: 16_385, height: 10, source: {} as CanvasImageSource }) }).fake;
    expect(await refusalOf(prepare(file("x", "a.png"), "image/png", huge))).toEqual(MESSAGES.imageTooLarge);
  });

  test("a video sends its size, duration and a tile; one the browser can't play is refused with the codec message", async () => {
    const prepared = await prepare(file("x", "clip.mp4"), "video/mp4", platform().fake);
    expect(prepared).toMatchObject({ contentType: "video/mp4", metadata: { width: 1920, height: 1080, durationSec: 12.5 }, thumbnail: TILE });
    expect(await refusalOf(prepare(file("x", "clip.mov"), "video/quicktime", platform({ video: async () => null }).fake))).toEqual(
      MESSAGES.codecUnsupported,
    );
    const endless = platform({ video: async () => ({ width: 10, height: 10, durationSec: Number.POSITIVE_INFINITY, frame: null }) }).fake;
    expect(await refusalOf(prepare(file("x", "live.mp4"), "video/mp4", endless))).toEqual(MESSAGES.codecUnsupported);
  });

  test("a video without a decodable frame still goes up, with no tile", async () => {
    const prepared = await prepare(file("x", "clip.mp4"), "video/mp4", platform({ video: async () => ({ width: 10, height: 10, durationSec: 1, frame: null }) }).fake);
    expect(prepared.thumbnail).toBeUndefined();
    expect(prepared.metadata).toEqual({ width: 10, height: 10, durationSec: 1 });
  });

  test("audio sends only its duration; audio the browser can't read is unreadable", async () => {
    const prepared = await prepare(file("x", "voice.mp3"), "audio/mpeg", platform().fake);
    expect(prepared.metadata).toEqual({ durationSec: 42.25 });
    expect(prepared.thumbnail).toBeUndefined();
    expect(await refusalOf(prepare(file("x", "voice.wav"), "audio/wav", platform({ audioDuration: async () => null }).fake))).toEqual({
      title: "“voice.wav” couldn't be read",
      description: "The file is damaged or isn't a real audio file.",
    });
  });

  test("a font sends nothing besides its bytes and hash", async () => {
    const source = file("ttf", "Brand.ttf");
    const prepared = await prepare(source, "font/ttf", platform().fake);
    expect(prepared).toEqual({ bytes: source, contentType: "font/ttf", filename: "Brand.ttf", fingerprint: await sha256(source), metadata: {} });
  });

  test("hash progress is reported as a fraction of the final bytes", async () => {
    const fractions: number[] = [];
    const source = file(new Uint8Array(10), "a.ttf");
    await prepareAsset(
      source,
      {
        contentType: "font/ttf",
        kind: "font",
        signal: new AbortController().signal,
        hash: async (_bytes, { onProgress }) => {
          onProgress(5);
          onProgress(10);
          return "f".repeat(64);
        },
        onProgress: (fraction) => fractions.push(fraction),
      },
      platform().fake,
    );
    expect(fractions).toEqual([0.5, 1]);
  });
});

describe("browserPlatform media facts", () => {
  /** A media element that, like a real one, forgets its duration once released (`src` removed and `load()`). */
  function resettingAudio() {
    const element = {
      duration: Number.NaN,
      preload: "",
      onloadedmetadata: null as null | (() => void),
      onseeked: null,
      onerror: null,
      set src(_url: string) {
        queueMicrotask(() => {
          element.duration = 2.5;
          element.onloadedmetadata?.();
        });
      },
      removeAttribute() {},
      load() {
        element.duration = Number.NaN;
      },
    };
    return element;
  }

  test("audio duration is read before the element is released", async () => {
    const original = globalThis.document;
    globalThis.document = { createElement: () => resettingAudio() } as unknown as Document;
    try {
      expect(await browserPlatform().audioDuration(new Blob([new Uint8Array(4)]), new AbortController().signal)).toBe(2.5);
    } finally {
      globalThis.document = original;
    }
  });
});
