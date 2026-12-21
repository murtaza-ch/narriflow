const YT_RE =
  /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|v\/))([A-Za-z0-9_-]{11})/;

export function extractYoutubeId(
  ...inputs: Array<string | null | undefined>
): string | null {
  for (const url of inputs) {
    if (!url) continue;
    const match = url.match(YT_RE);
    if (match && match[1]) return match[1];
  }
  return null;
}

/** YouTube's auto-generated frames from about ¼, ½ and ¾ of the way through a video. */
export function youtubeFrameUrls(id: string): string[] {
  return [1, 2, 3].map((n) => `https://i.ytimg.com/vi/${id}/hq${n}.jpg`);
}

/** YouTube answers a missing frame (no such video, or no such size) with a
 * 120-pixel grey stand-in rather than an error; it counts as no frame. Only a
 * frame drawn straight from YouTube is judged by width: an optimised candidate
 * reports a density-corrected width, and its optimiser fails on the stand-in's
 * 404, which `onError` already handles. */
export function isYoutubeStandInFrame(image: { naturalWidth: number; currentSrc: string }): boolean {
  return image.currentSrc.startsWith("https://i.ytimg.com/") && image.naturalWidth > 0 && image.naturalWidth <= 120;
}

export function youtubeThumbnailUrl(id: string, quality: "max" | "hq" = "max") {
  const file = quality === "max" ? "maxresdefault.jpg" : "hqdefault.jpg";
  return `https://i.ytimg.com/vi/${id}/${file}`;
}
