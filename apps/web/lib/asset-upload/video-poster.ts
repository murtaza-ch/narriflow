import type { AssetUploadPoster } from "@narriflow/validators";

/**
 * Extracts a <= 480 px poster frame from a local video Blob using `<video>` + `<canvas>`.
 * Runs in parallel with the R2 PUT so video completion adds zero extra wait time.
 * Always fails gracefully to `null` (e.g. HEVC on browsers without hardware decode,
 * headless environments, or corrupt videos), letting the server fall back to Modal.
 */

const POSTER_MAX_SIDE = 480;
const POSTER_MAX_BYTES = 256 * 1024;
const POSTER_TIMEOUT_MS = 4_000;

function blobToBase64(blob: Blob): Promise<string> {
  return blob.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type: "image/webp" | "image/jpeg", quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), type, quality);
    } catch {
      resolve(null);
    }
  });
}

export async function extractVideoPoster(
  file: Blob,
  options: { signal?: AbortSignal } = {},
): Promise<AssetUploadPoster | null> {
  if (
    options.signal?.aborted ||
    typeof document === "undefined" ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return null;
  }

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.crossOrigin = "anonymous";

  const cleanup = () => {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(objectUrl);
  };

  try {
    const ready = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        globalThis.clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        video.onloadedmetadata = null;
        video.onseeked = null;
        video.onerror = null;
        resolve(ok);
      };
      const onAbort = () => done(false);
      const timer = globalThis.setTimeout(() => done(false), POSTER_TIMEOUT_MS);
      options.signal?.addEventListener("abort", onAbort, { once: true });

      video.onerror = () => done(false);
      video.onloadedmetadata = () => {
        if (video.videoWidth < 2 || video.videoHeight < 2) {
          done(false);
          return;
        }
        const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const targetTime = duration > 0 ? Math.min(1, duration / 2) : 0;
        if (targetTime === 0 && video.readyState >= 2) {
          done(true);
          return;
        }
        video.onseeked = () => done(true);
        try {
          video.currentTime = targetTime;
        } catch {
          done(video.readyState >= 2);
        }
      };
      video.src = objectUrl;
    });

    if (!ready || options.signal?.aborted || video.videoWidth < 2 || video.videoHeight < 2) {
      return null;
    }

    const scale = Math.min(1, POSTER_MAX_SIDE / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(2, Math.round(video.videoWidth * scale));
    const height = Math.max(2, Math.round(video.videoHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, width, height);

    const encoded = (await canvasToBlob(canvas, "image/webp", 0.8)) ?? (await canvasToBlob(canvas, "image/jpeg", 0.8));
    if (!encoded || encoded.size < 16 || encoded.size > POSTER_MAX_BYTES) return null;
    const contentType = encoded.type === "image/webp" ? "image/webp" : "image/jpeg";
    const data = await blobToBase64(encoded);
    return { contentType, data };
  } catch {
    return null;
  } finally {
    cleanup();
  }
}
