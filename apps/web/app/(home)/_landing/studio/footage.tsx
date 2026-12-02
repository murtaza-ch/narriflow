"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type MediaTime, useDecoderSlot, useInView } from "../demo";

export type StudioFootageProps = {
  time: MediaTime;
  /** Muted vertical footage and its poster. */
  src: string;
  poster: string;
  alt: string;
  /** Length of the footage file, ms. The clip's clock is longer: the footage repeats under it. */
  loopMs: number;
  sizes?: string;
};

/**
 * The Studio preview's footage: a real video that follows the demo's media clock (play,
 * pause, seek and scrub), repeating under a clip longer than the file. It decodes only
 * while in view and the clock runs, and holds one of the page's decoder slots while it
 * does; otherwise the poster (or the paused frame) shows.
 */
export function StudioFootage({ time, src, poster, alt, loopMs, sizes = "320px" }: StudioFootageProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const near = useInView(rootRef, "400px", { once: true });
  const inView = useInView(rootRef, "80px");
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState(false);
  const running = useSyncExternalStore(
    useCallback((listener: () => void) => time.subscribeState(listener), [time]),
    () => time.running(),
    () => false,
  );
  const slot = useDecoderSlot(!failed && inView && running);
  const attach = near && !failed;

  useEffect(() => {
    const node = videoRef.current;
    if (!node || !attach) return;
    const follow = () => {
      const target = (time.now() % loopMs) / 1000;
      const drift = Math.abs(node.currentTime - target);
      // A wrap of the file (or a seek) jumps; small drift is left to playback.
      if (drift > 0.3 && drift < loopMs / 1000 - 0.3) node.currentTime = target;
      if (time.running() && slot) node.play().catch(() => setFailed(true));
      else node.pause();
    };
    follow();
    const unsubscribe = time.subscribeState(follow);
    node.addEventListener("timeupdate", follow);
    return () => {
      unsubscribe();
      node.removeEventListener("timeupdate", follow);
    };
  }, [time, attach, slot, loopMs]);

  return (
    <div ref={rootRef} className="lp-st-footage">
      <Image className="lp-st-footage__media" src={poster} alt={shown && !failed ? "" : alt} fill sizes={sizes} />
      {!failed ? (
        <video
          ref={videoRef}
          className="lp-st-footage__media lp-st-footage__video"
          data-shown={shown ? "" : undefined}
          src={attach ? src : undefined}
          poster={poster}
          muted
          loop
          playsInline
          preload={attach ? "auto" : "none"}
          aria-hidden={shown ? undefined : true}
          aria-label={shown ? alt : undefined}
          onLoadedData={() => setShown(true)}
          onError={() => setFailed(true)}
        />
      ) : null}
    </div>
  );
}
