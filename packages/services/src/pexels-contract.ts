export interface PexelsUser {
  id: number;
  name: string;
  url: string;
}

export interface PexelsVideoFile {
  link: string;
  width: number | null;
  height: number | null;
  quality: string | null;
  file_type: string | null;
}

export interface PexelsVideo {
  id: number;
  width: number;
  height: number;
  duration: number;
  /** The Pexels page URL for this specific video — used as the attribution source link. */
  url: string;
  /** Thumbnail, used by the studio picker's result grid. */
  image: string;
  user: PexelsUser | null;
  video_files: PexelsVideoFile[];
}

export interface BrollSearchResult {
  id: number;
  image: string;
  width: number;
  height: number;
  durationSec: number;
  downloadUrl: string;
  authorName: string | null;
  authorUrl: string | null;
  pageUrl: string | null;
}

/** Picks the smallest mp4 at/above the target width, else the largest available. */
export function pickPexelsFile(
  files: PexelsVideoFile[],
  targetWidth: number,
): PexelsVideoFile | null {
  const mp4s = files.filter(
    (f) => f.link && (f.file_type === "video/mp4" || f.link.includes(".mp4")),
  );
  const pool = mp4s.length > 0 ? mp4s : files.filter((f) => f.link);
  if (pool.length === 0) return null;
  const atLeast = pool
    .filter((f) => (f.width ?? 0) >= targetWidth)
    .sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  if (atLeast.length > 0) return atLeast[0]!;
  return [...pool].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]!;
}
