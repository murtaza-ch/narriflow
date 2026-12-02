"use client";

import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import type { MediaTime } from "./clock";
import { useDecoderSlot } from "./decoders";
import { useInView, useReducedMotion } from "./hooks";
import { usePageMotion } from "./page-motion";
import "./demo.css";

export type MediaWellProps = {
  /** Still image: the footage until a video replaces it, and the video's poster. */
  src: string;
  alt: string;
  /** CSS aspect-ratio of the well, e.g. "9 / 16" or 16 / 9. The well reserves this space before anything loads. */
  ratio: string | number;
  /** object-position for crops of a wider frame, e.g. "2% 30%". */
  position?: string;
  /** next/image `sizes`. Default suits a well up to about 40% of the viewport. */
  sizes?: string;
  /** Above-the-fold footage: preloaded, eager, high fetch priority. */
  priority?: boolean;
  /** Optional muted video for this slot. Its source is attached only near view. */
  video?: string;
  /**
   * Timed mode: the demo's media clock. The video never free-runs; its
   * `currentTime` follows play, pause and seek. The still drifts while time runs.
   */
  time?: MediaTime;
  /**
   * Free-running mode (no `time`): whether the footage runs. The video loops on
   * its own clock while in view, the page is not paused and a decoder slot is
   * free; a still drifts on a slow 12 s zoom instead. Default `false`.
   */
  playing?: boolean;
  className?: string;
  style?: CSSProperties;
  /** Overlays drawn over the footage (LiveCaption, chips). */
  children?: ReactNode;
};

const NEVER_RUNNING = () => false;
const NO_SUBSCRIBE = () => () => {};

/**
 * A rounded, fixed-aspect footage well (spec 4). Every footage slot on the
 * page goes through it so real videos can replace stills by adding `video`.
 * It is an inline-size query container and `position: relative`, so a
 * `LiveCaption` inside sizes against the well's width. Set its width from
 * outside; the height follows `ratio`. The still is always rendered beneath
 * the video, so a rejected `play()`, a missing decoder slot or no JavaScript
 * all fall back to the poster.
 */
export function MediaWell({
  src,
  alt,
  ratio,
  position,
  sizes = "(max-width: 700px) 100vw, 40vw",
  priority = false,
  video,
  time,
  playing = false,
  className,
  style,
  children,
}: MediaWellProps) {
  const ref = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const near = useInView(ref, "400px", { once: true });
  const inView = useInView(ref, "120px");
  const reduced = useReducedMotion();
  const { paused: pagePaused } = usePageMotion();
  const [shown, setShown] = useState(false);
  const [failed, setFailed] = useState(false);

  const timeRunning = useSyncExternalStore(
    useCallback((listener: () => void) => (time ? time.subscribeState(listener) : NO_SUBSCRIBE()), [time]),
    time ? () => time.running() : NEVER_RUNNING,
    NEVER_RUNNING,
  );
  const runs = time ? timeRunning : playing && !pagePaused && !reduced;
  const hasSlot = useDecoderSlot(Boolean(video) && !failed && inView && runs);
  const attach = Boolean(video) && near && !failed;

  // Free-running: play while holding a slot.
  useEffect(() => {
    const node = videoRef.current;
    if (!node || time || !attach) return;
    if (hasSlot) {
      node.play().then(
        () => setShown(true),
        () => setFailed(true),
      );
    } else node.pause();
  }, [hasSlot, time, attach]);

  // Timed: follow the clock's play, pause and seek.
  useEffect(() => {
    const node = videoRef.current;
    if (!node || !time || !attach) return;
    const follow = () => {
      const target = time.now() / 1000;
      if (Math.abs(node.currentTime - target) > 0.25) node.currentTime = target;
      if (time.running() && hasSlot) node.play().catch(() => setFailed(true));
      else node.pause();
    };
    follow();
    const unsubscribe = time.subscribeState(follow);
    // Correct drift (and the clock's silent wrap at the end) a few times a second.
    node.addEventListener("timeupdate", follow);
    return () => {
      unsubscribe();
      node.removeEventListener("timeupdate", follow);
    };
  }, [time, attach, hasSlot]);

  const drift = runs && !(shown && !failed);

  return (
    <div
      ref={ref}
      className={className ? `lp-well ${className}` : "lp-well"}
      data-drift={drift ? "" : undefined}
      style={{ aspectRatio: String(ratio), ...style }}
    >
      <Image
        className="lp-well__media lp-well__still lp-loop"
        src={src}
        alt={video && shown && !failed ? "" : alt}
        fill
        sizes={sizes}
        preload={priority}
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "auto"}
        style={{ objectPosition: position }}
      />
      {video && !failed ? (
        <video
          ref={videoRef}
          className="lp-well__media lp-well__video"
          data-shown={shown ? "" : undefined}
          src={attach ? video : undefined}
          poster={src}
          muted
          loop={!time}
          playsInline
          preload={attach ? "auto" : "none"}
          aria-hidden={shown ? undefined : true}
          aria-label={shown ? alt : undefined}
          onLoadedData={time ? () => setShown(true) : undefined}
          onError={() => setFailed(true)}
          style={{ objectPosition: position }}
        />
      ) : null}
      {children}
    </div>
  );
}
