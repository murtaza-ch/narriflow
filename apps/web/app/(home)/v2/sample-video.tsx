"use client";

import { useRef } from "react";
import { ProductCaptionLazy } from "../_landing/caption/lazy";
import { MediaWell } from "../_landing/demo/media-well";
import { speakWords } from "../_landing/hero/hero-data";
import { CaptionGuard } from "../_landing/studio/caption-guard";
import { usePreviewClock } from "./playback";

// Only mounted after someone requests a preview. One clock drives the video and its caption.
export function SampleVideo({
  file,
  line,
  preset,
  className,
}: {
  file: string;
  line: string;
  preset: string;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const clock = usePreviewClock(root, 5000, { loop: true, autoplay: true, selected: true });
  const src = "/landing/v6/" + file;
  return (
    <div ref={root} className={className}>
      <MediaWell ratio="9 / 16" src={src + ".webp"} video={src + ".mp4"} time={clock} alt={line}>
        <CaptionGuard resetKey={preset} fallback={line}>
          <ProductCaptionLazy
            words={speakWords(line, 5000, 0, 320, 5000)}
            presetId={preset}
            time={{ get: () => clock.now(), subscribe: (cb) => clock.subscribe(cb) }}
            boost={1.48}
            anchorYPct={file === "studio-stacked" ? 50 : 71}
          />
        </CaptionGuard>
      </MediaWell>
    </div>
  );
}
