"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void) {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** The reader's reduced-motion setting, live: it updates when they change it. */
function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => false,
  );
}

/**
 * A muted, inline loop that plays only while it is on screen, with a pause/play
 * button. With reduced motion it never starts by itself: it shows its poster
 * until the reader presses play, and turning reduced motion on pauses it at once.
 */
export function LoopVideo({ src, poster, width, height, label }: { src: string; poster?: string; width: number; height: number; label?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const reduced = useReducedMotion();
  const [inView, setInView] = useState(false);
  const [playing, setPlaying] = useState(false);
  // The reader's own choice, kept only under the motion setting it was made in:
  // flipping the setting drops it and the default for the new setting applies.
  const [choice, setChoice] = useState<{ play: boolean; reduced: boolean } | null>(null);
  const wantsPlay = choice && choice.reduced === reduced ? choice.play : !reduced;

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const observer = new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? false), { threshold: 0.25 });
    observer.observe(video);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (wantsPlay && inView) video.play().catch(() => {});
    else video.pause();
  }, [wantsPlay, inView]);

  return (
    <div className="lx-loop">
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
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
      />
      <button
        type="button"
        className="lx-loop__toggle"
        aria-label={playing ? "Pause clip" : "Play clip"}
        onClick={() => {
          const play = !playing;
          setChoice({ play, reduced });
          // Act now as well: a blocked autoplay leaves the choice unchanged, so no effect would rerun.
          if (play) ref.current?.play().catch(() => {});
          else ref.current?.pause();
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          {playing ? <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /> : <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />}
        </svg>
      </button>
    </div>
  );
}

/**
 * A YouTube video behind a click-to-load facade. Nothing loads from YouTube until
 * the reader presses play: the placeholder is local (title and a play button), and
 * only then does the privacy-enhanced player replace it.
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
            <span className="lx-yt__title lx-serif" aria-hidden="true">
              {title}
            </span>
            <span className="lx-yt__note" aria-hidden="true">
              Plays from YouTube
            </span>
            <span className="lx-yt__play" aria-hidden="true">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />
              </svg>
            </span>
          </button>
        )}
      </div>
    </figure>
  );
}
