/**
 * What the browser does to a file before its offer: the bytes to upload, the type and name they are offered under,
 * the facts `complete` sends (size, duration) and the library tile. SVG and one-frame GIFs become PNG here; every
 * other file is uploaded as it is. The SHA-256 is taken of the final bytes, alongside the metadata.
 *
 * The browser's decoders are the platform (`browserPlatform`); tests pass their own.
 */
import { AnimatedImageError, assertAnimatedImageLimits, openAnimatedImage } from "@narriflow/composition-plan/animated-image";
import {
  ASSET_UPLOAD_THUMBNAIL_MAX_BYTES,
  ASSET_UPLOAD_THUMBNAIL_MAX_SIDE_PX,
  type AssetUploadContentType,
  type AssetUploadKind,
  type AssetUploadThumbnail,
} from "@narriflow/validators";
import type { SourceContentType } from "./file-check";
import { MESSAGES, type UploadMessage, unreadableMessage } from "./upload-messages";

/** The SVG raster's long side. A vector has no pixel size, so it is drawn at the largest size the library keeps. */
export const SVG_LONG_SIDE_PX = 4096;
/** The largest side `complete` accepts. */
const MAX_SIDE_PX = 16_384;
/** A still GIF's frame is held as RGBA pixels before it is encoded. */
const STILL_GIF_MAX_PIXELS = 40_000_000;
const MEDIA_TIMEOUT_MS = 15_000;

export interface PreparedAsset {
  bytes: Blob;
  contentType: AssetUploadContentType;
  filename: string;
  /** SHA-256 of `bytes`, lowercase hex. */
  fingerprint: string;
  /** What `complete` sends besides the tile. */
  metadata: { width?: number; height?: number; durationSec?: number };
  thumbnail?: AssetUploadThumbnail;
}

/** A file the browser refuses before any request, with the message to show. */
export class PrepareRefusal extends Error {
  constructor(readonly upload: UploadMessage) {
    super(upload.title);
    this.name = "PrepareRefusal";
  }
}

/** Something that can be drawn onto a canvas. */
export interface Picture {
  width: number;
  height: number;
  source: CanvasImageSource;
}

export interface PreparePlatform {
  parseXml(text: string): Document;
  serializeXml(document: Document): string;
  /** The SVG drawn by an `<img>` from a Blob URL: scripts and external loads never run there. */
  svgPicture(svg: Blob): Promise<Picture>;
  /** A PNG, JPEG or WebP decoded by `createImageBitmap`. */
  bitmap(file: Blob): Promise<Picture>;
  rgbaPicture(rgba: Uint8ClampedArray, width: number, height: number): Picture;
  /** The video's size and duration and the frame at `min(1, duration / 2)`, or null when the browser can't decode it. */
  video(file: Blob, signal: AbortSignal): Promise<{ width: number; height: number; durationSec: number; frame: Picture | null } | null>;
  /** The audio's duration in seconds, or null when the browser can't read it. */
  audioDuration(file: Blob, signal: AbortSignal): Promise<number | null>;
  /** `picture` drawn at `width` × `height`, as PNG. */
  png(picture: Picture, width: number, height: number): Promise<Blob>;
  /** WebP (JPEG where WebP is missing) at most 480 px a side and 256 KB, or null when none fits. */
  thumbnail(picture: Picture): Promise<AssetUploadThumbnail | null>;
}

export interface PrepareOptions {
  contentType: SourceContentType;
  kind: AssetUploadKind;
  signal: AbortSignal;
  /** The hash: `fingerprintFile` in the app. */
  hash(bytes: Blob, options: { signal: AbortSignal; onProgress: (bytes: number) => void }): Promise<string>;
  /** 0 to 1 over the hash. */
  onProgress?(fraction: number): void;
}

function stem(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return (dot > 0 ? filename.slice(0, dot) : filename) || "image";
}

const refuse = (message: UploadMessage) => new PrepareRefusal(message);

/** Prepares `file`. Rejects with `PrepareRefusal` for a file to refuse, or an `AbortError` when `signal` aborts. */
export async function prepareAsset(file: File, options: PrepareOptions, platform: PreparePlatform = browserPlatform()): Promise<PreparedAsset> {
  const unreadable = () => refuse(unreadableMessage(file.name, options.kind));
  const hashOf = (bytes: Blob) =>
    options.hash(bytes, { signal: options.signal, onProgress: (done) => options.onProgress?.(done / Math.max(1, bytes.size)) });
  const finish = async (
    bytes: Blob,
    contentType: AssetUploadContentType,
    filename: string,
    facts: Promise<{ metadata: PreparedAsset["metadata"]; thumbnail?: AssetUploadThumbnail | null }>,
  ): Promise<PreparedAsset> => {
    const [fingerprint, { metadata, thumbnail }] = await Promise.all([hashOf(bytes), facts]);
    return { bytes, contentType, filename, fingerprint, metadata, ...(thumbnail ? { thumbnail } : {}) };
  };
  const sized = (picture: { width: number; height: number }) => {
    if (picture.width < 1 || picture.height < 1) throw unreadable();
    if (picture.width > MAX_SIDE_PX || picture.height > MAX_SIDE_PX) throw refuse(MESSAGES.imageTooLarge);
    return { width: picture.width, height: picture.height };
  };

  switch (options.contentType) {
    case "image/svg+xml": {
      const picture = await svgRaster(file, platform);
      const png = await platform.png(picture, picture.width, picture.height).catch(() => { throw refuse(MESSAGES.svgUnsupported); });
      return finish(png, "image/png", `${stem(file.name)}.png`, platform.thumbnail(picture).then((thumbnail) => ({ metadata: sized(picture), thumbnail })));
    }
    case "image/gif": {
      let image: ReturnType<typeof openAnimatedImage>;
      try {
        image = openAnimatedImage(new Uint8Array(await file.arrayBuffer()));
      } catch {
        throw unreadable();
      }
      const { width, height, frameCount, durationMs } = image.info;
      if (frameCount === 1) {
        if (width * height > STILL_GIF_MAX_PIXELS || width > MAX_SIDE_PX || height > MAX_SIDE_PX) throw refuse(MESSAGES.gifUnsupported);
        const picture = platform.rgbaPicture(image.frame(0), width, height);
        const png = await platform.png(picture, width, height).catch(() => { throw unreadable(); });
        return finish(png, "image/png", `${stem(file.name)}.png`, platform.thumbnail(picture).then((thumbnail) => ({ metadata: { width, height }, thumbnail })));
      }
      try {
        assertAnimatedImageLimits(image.info);
      } catch (error) {
        if (error instanceof AnimatedImageError) throw refuse(MESSAGES.gifUnsupported);
        throw error;
      }
      const facts = Promise.resolve().then(async () => ({
        metadata: { width, height, durationSec: durationMs / 1000 },
        thumbnail: await platform.thumbnail(platform.rgbaPicture(image.frame(0), width, height)),
      }));
      return finish(file, "image/gif", file.name, facts);
    }
    case "image/png":
    case "image/jpeg":
    case "image/webp": {
      const facts = platform.bitmap(file).then(
        async (picture) => ({ metadata: sized(picture), thumbnail: await platform.thumbnail(picture) }),
        () => { throw unreadable(); },
      );
      return finish(file, options.contentType, file.name, facts);
    }
    case "video/mp4":
    case "video/quicktime": {
      const facts = platform.video(file, options.signal).then(async (video) => {
        if (!video || !(video.durationSec > 0) || !Number.isFinite(video.durationSec)) throw refuse(MESSAGES.codecUnsupported);
        const size = sized(video);
        return { metadata: { ...size, durationSec: video.durationSec }, thumbnail: video.frame ? await platform.thumbnail(video.frame) : null };
      });
      return finish(file, options.contentType, file.name, facts);
    }
    case "audio/mpeg":
    case "audio/wav":
    case "audio/x-wav":
    case "audio/mp4":
    case "audio/x-m4a": {
      const facts = platform.audioDuration(file, options.signal).then((durationSec) => {
        if (durationSec === null || !(durationSec > 0) || !Number.isFinite(durationSec)) throw unreadable();
        return { metadata: { durationSec } };
      });
      return finish(file, options.contentType, file.name, facts);
    }
    default:
      // Fonts: the API parses them.
      return finish(file, options.contentType, file.name, Promise.resolve({ metadata: {} }));
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";
const TEXT_ELEMENTS = ["text", "tspan", "textPath", "tref"];
/** CSS absolute lengths in px. A unitless length is px. */
const UNITS: Readonly<Record<string, number>> = { "": 1, px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };

function length(value: string | null): number | null {
  const match = /^\s*([0-9]*\.?[0-9]+(?:e[+-]?[0-9]+)?)\s*(px|pt|pc|mm|cm|in)?\s*$/i.exec(value ?? "");
  if (!match) return null;
  const px = Number(match[1]) * UNITS[(match[2] ?? "").toLowerCase()]!;
  return Number.isFinite(px) && px > 0 ? px : null;
}

/** The SVG's aspect: its viewBox, or its absolute width and height. Null when it declares neither. */
function declaredSize(root: Element): { width: number; height: number; viewBox: string | null } | null {
  const box = (root.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  if (box.length === 4 && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0) return { width: box[2]!, height: box[3]!, viewBox: null };
  const width = length(root.getAttribute("width"));
  const height = length(root.getAttribute("height"));
  return width && height ? { width, height, viewBox: `0 0 ${width} ${height}` } : null;
}

/**
 * The SVG subset the library takes: UTF-8, well-formed, an `<svg>` root with a size, and no live text (it would
 * render in whatever font this browser has). Drawn at `SVG_LONG_SIDE_PX` on its long side: the root is given that
 * size (and a viewBox when it had only a width and height), so every browser draws it at the size asked.
 */
async function svgRaster(file: File, platform: PreparePlatform): Promise<Picture> {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw refuse(MESSAGES.svgUnsupported);
  }
  let document: Document;
  try {
    document = platform.parseXml(text);
  } catch {
    throw refuse(MESSAGES.svgUnsupported);
  }
  const root = document.documentElement;
  if (!root || document.getElementsByTagName("parsererror").length > 0 || root.namespaceURI !== SVG_NS || root.localName !== "svg") {
    throw refuse(MESSAGES.svgUnsupported);
  }
  if (TEXT_ELEMENTS.some((name) => document.getElementsByTagNameNS(SVG_NS, name).length > 0)) throw refuse(MESSAGES.svgText);
  const size = declaredSize(root);
  if (!size) throw refuse(MESSAGES.svgUnsupported);
  const scale = SVG_LONG_SIDE_PX / Math.max(size.width, size.height);
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  if (size.viewBox) root.setAttribute("viewBox", size.viewBox);
  root.setAttribute("width", String(width));
  root.setAttribute("height", String(height));
  root.setAttribute("preserveAspectRatio", root.getAttribute("preserveAspectRatio") ?? "xMidYMid meet");
  try {
    const picture = await platform.svgPicture(new Blob([platform.serializeXml(document)], { type: "image/svg+xml" }));
    return { ...picture, width, height };
  } catch {
    throw refuse(MESSAGES.svgUnsupported);
  }
}

// --- the browser ---------------------------------------------------------------

function canvasOf(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function draw(picture: Picture, width: number, height: number): HTMLCanvasElement {
  const canvas = canvasOf(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No 2D canvas");
  context.drawImage(picture.source, 0, 0, width, height);
  return canvas;
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), type, quality);
    } catch {
      // A tainted canvas.
      resolve(null);
    }
  });
}

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

/**
 * Waits until `element` has its metadata (and, with `seek`, has shown that frame), then returns `read(element)`, or
 * null on error or timeout. `read` runs before the element is released: releasing it resets its duration and size.
 */
function loadMedia<T extends HTMLMediaElement, R>(
  element: T,
  file: Blob,
  signal: AbortSignal,
  read: (element: T) => R,
  seek?: (element: T) => number | null,
): Promise<R | null> {
  const url = URL.createObjectURL(file);
  return new Promise<T | null>((resolve, reject) => {
    const stop = () => {
      globalThis.clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      element.onloadedmetadata = null;
      element.onseeked = null;
      element.onerror = null;
    };
    const done = (value: T | null) => {
      stop();
      resolve(value);
    };
    const onAbort = () => {
      stop();
      reject(new DOMException("Stopped", "AbortError"));
    };
    const timer = globalThis.setTimeout(() => done(null), MEDIA_TIMEOUT_MS);
    signal.addEventListener("abort", onAbort, { once: true });
    element.onerror = () => done(null);
    element.onloadedmetadata = () => {
      const at = seek?.(element) ?? null;
      if (at === null) return done(element);
      element.onseeked = () => done(element);
      try {
        element.currentTime = at;
      } catch {
        done(element);
      }
    };
    element.preload = "auto";
    element.src = url;
  })
    .then((loaded) => (loaded ? read(loaded) : null))
    .finally(() => {
      element.removeAttribute("src");
      element.load();
      URL.revokeObjectURL(url);
    });
}

/** The page's decoders. Nothing is ever inserted into the document. */
export function browserPlatform(): PreparePlatform {
  return {
    parseXml: (text) => new DOMParser().parseFromString(text, "image/svg+xml"),
    serializeXml: (document) => new XMLSerializer().serializeToString(document),
    async svgPicture(svg) {
      const url = URL.createObjectURL(svg);
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        return { width: image.naturalWidth, height: image.naturalHeight, source: image };
      } finally {
        // The decoded image keeps its pixels; the URL is not needed to draw it.
        URL.revokeObjectURL(url);
      }
    },
    async bitmap(file) {
      const bitmap = await createImageBitmap(file);
      return { width: bitmap.width, height: bitmap.height, source: bitmap };
    },
    rgbaPicture(rgba, width, height) {
      const canvas = canvasOf(width, height);
      canvas.getContext("2d")?.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
      return { width, height, source: canvas };
    },
    async video(file, signal) {
      const element = document.createElement("video");
      element.muted = true;
      element.playsInline = true;
      return loadMedia(
        element,
        file,
        signal,
        (loaded) => {
          if (loaded.videoWidth < 2 || loaded.videoHeight < 2) return null;
          const { videoWidth: width, videoHeight: height, duration } = loaded;
          let frame: Picture | null = null;
          try {
            // Drawn into a canvas now: the element is released right after this returns.
            frame = { width, height, source: draw({ width, height, source: loaded }, width, height) };
          } catch {
            frame = null;
          }
          return { width, height, durationSec: duration, frame };
        },
        (video) => (video.videoWidth >= 2 && video.videoHeight >= 2 && Number.isFinite(video.duration) ? Math.min(1, video.duration / 2) : null),
      );
    },
    async audioDuration(file, signal) {
      return loadMedia(document.createElement("audio"), file, signal, (loaded) => loaded.duration);
    },
    async png(picture, width, height) {
      const blob = await toBlob(draw(picture, width, height), "image/png");
      if (!blob || blob.type !== "image/png") throw new Error("PNG encoding failed");
      return blob;
    },
    async thumbnail(picture) {
      try {
        const scale = Math.min(1, ASSET_UPLOAD_THUMBNAIL_MAX_SIDE_PX / Math.max(picture.width, picture.height));
        const canvas = draw(picture, Math.max(1, Math.round(picture.width * scale)), Math.max(1, Math.round(picture.height * scale)));
        for (const [type, quality] of [["image/webp", 0.8], ["image/jpeg", 0.8], ["image/jpeg", 0.6]] as const) {
          // A browser without the encoder answers PNG: skip it.
          const blob = await toBlob(canvas, type, quality);
          if (!blob || blob.type !== type || blob.size > ASSET_UPLOAD_THUMBNAIL_MAX_BYTES) continue;
          return { contentType: type, base64: base64Of(new Uint8Array(await blob.arrayBuffer())) };
        }
      } catch {
        // No tile: the library shows the kind's icon.
      }
      return null;
    },
  };
}
