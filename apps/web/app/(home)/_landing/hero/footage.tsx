"use client";

import { type Ref, useEffect, useRef, useState } from "react";
import Image from "next/image";

export type FootageProps = {
  /** Still: shown until the video plays, and whenever it cannot. */
  poster: string;
  /** Muted looping video for this slot; without it the still is the footage. */
  video?: string;
  alt: string;
  /** Whether the video should run (the caller folds in pause control and reduced motion). */
  playing: boolean;
  /** Whether the video may load at all (default true). Until then, and until it first comes near the viewport, only the still shows. */
  load?: boolean;
  /** Above-the-fold still: eager, high fetch priority. */
  priority?: boolean;
  sizes?: string;
  className?: string;
  /** The `<video>` element, for frame grabs (the cut, the ambient glow). */
  videoRef?: Ref<HTMLVideoElement>;
};

/**
 * A footage layer that fills its positioned parent: a still underneath and,
 * when given, a muted looping video over it. The video only decodes while it
 * is in view and `playing`, so a row of these never runs more than the
 * visible ones. A rejected `play()` or a load error keeps the still.
 */
export function Footage({ poster, video, alt, playing, load = true, priority = false, sizes = "300px", className, videoRef }: FootageProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const ownVideo = useRef<HTMLVideoElement | null>(null);
  // False on the server and until the first view check, so no video is fetched from the HTML.
  const [inView, setInView] = useState(false);
  const [seen, setSeen] = useState(false);
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const hit = entries[0]?.isIntersecting ?? true;
        setInView(hit);
        if (hit) setSeen(true);
      },
      { rootMargin: "80px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const live = Boolean(video) && !failed;
  const mounted = live && load && seen;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `mounted` brings the video element into existence.
  useEffect(() => {
    const node = ownVideo.current;
    if (!node || failed) return;
    if (playing && inView) {
      node.play().catch(() => {
        // Autoplay refused: the still stays.
      });
    } else node.pause();
  }, [playing, inView, failed, mounted]);

  const setVideo = (node: HTMLVideoElement | null) => {
    ownVideo.current = node;
    if (typeof videoRef === "function") videoRef(node);
    else if (videoRef) (videoRef as { current: HTMLVideoElement | null }).current = node;
  };

  return (
    <div ref={rootRef} className={className ? `hf ${className}` : "hf"}>
      <Image
        className="hf__media"
        src={poster}
        alt={mounted && shown ? "" : alt}
        fill
        sizes={sizes}
        preload={priority}
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "auto"}
      />
      {mounted ? (
        <video
          ref={setVideo}
          className="hf__media hf__video"
          data-shown={shown ? "" : undefined}
          src={video}
          poster={poster}
          muted
          loop
          playsInline
          preload="auto"
          aria-label={shown ? alt : undefined}
          aria-hidden={shown ? undefined : true}
          onPlaying={() => setShown(true)}
          onError={() => setFailed(true)}
        />
      ) : null}
    </div>
  );
}
