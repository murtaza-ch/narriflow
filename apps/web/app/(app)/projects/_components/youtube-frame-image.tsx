"use client";

import { type ReactNode, useState } from "react";
import { isYoutubeStandInFrame, youtubeThumbnailUrl } from "../_lib/youtube";

const COVER = { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" } as const;

/** A YouTube video's frame, or `fallback` when the video has none (missing or private). */
export function YoutubeFrameImage({ videoId, fallback }: { videoId: string; fallback: ReactNode }) {
  const [missingId, setMissingId] = useState<string | null>(null);
  if (missingId === videoId) return <>{fallback}</>;
  return (
    <img
      src={youtubeThumbnailUrl(videoId, "hq")}
      alt=""
      style={COVER}
      onError={() => setMissingId(videoId)}
      onLoad={(event) => {
        if (isYoutubeStandInFrame(event.currentTarget)) setMissingId(videoId);
      }}
    />
  );
}
