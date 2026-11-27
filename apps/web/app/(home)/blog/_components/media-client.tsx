"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A muted, inline loop that plays only while it is on screen. With reduced motion it
 * never starts by itself: it shows its poster and native controls instead.
 */
export function LoopVideo({ src, poster, width, height, label }: { src: string; poster?: string; width: number; height: number; label?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setReduced(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) video.play().catch(() => {});
        else video.pause();
      },
      { threshold: 0.25 },
    );
    observer.observe(video);
    return () => observer.disconnect();
  }, []);

  return (
    <video
      ref={ref}
      className="lx-media__video"
      src={src}
      poster={poster}
      width={width}
      height={height}
      style={{ aspectRatio: `${width} / ${height}` }}
      aria-label={label}
      muted
      loop
      playsInline
      preload="none"
      controls={reduced}
    />
  );
}

/**
 * A YouTube video behind a click-to-load facade: only the thumbnail loads until the
 * reader presses play; then the privacy-enhanced player replaces it.
 */
export function YouTube({ id, title }: { id: string; title: string }) {
  const [playing, setPlaying] = useState(false);
  const videoId = encodeURIComponent(id);
  return (
    <figure className="lx-media">
      <div className="lx-yt">
        {playing ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`}
            title={title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
          />
        ) : (
          <button type="button" onClick={() => setPlaying(true)} aria-label={`Play video: ${title}`}>
            <img src={`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`} alt="" width={480} height={360} loading="lazy" decoding="async" />
            <span className="lx-yt__play" aria-hidden="true">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />
              </svg>
            </span>
          </button>
        )}
      </div>
      <figcaption>{title}</figcaption>
    </figure>
  );
}
