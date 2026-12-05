"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { loadFaces, wordFace } from "../projects/[projectId]/clips/[clipId]/studio/_components/caption-block-painter";
import { CAPTION_CARD_CLIPS, PRESET_CARD_FRAME } from "./caption-card-clips";

function clipUrls(presetId: string) {
  const entry = CAPTION_CARD_CLIPS[presetId];
  const version = entry ? `?v=${entry.assetHash.slice(0, 12)}` : "";
  return { video: `/caption-cards/${presetId}.mp4${version}`, poster: `/caption-cards/${presetId}.webp${version}` };
}

/** How far outside the visible area a card starts loading its poster: about two rows of tiles ahead of a scroll. */
const NEAR_MARGIN = "400px 0px";

/**
 * The element a gallery's cards scroll inside (a dialog or panel body), so "near" is measured against it; without one,
 * the viewport.
 */
export const CardScrollRoot = createContext<Element | null>(null);

/**
 * A preset's sample as its pre-rendered clip: the poster loads once the card is near the visible area and shows from
 * then on, the clip plays only while the card is on screen, and with reduced motion the poster (the sample's settled
 * still) stays. A clip or poster that fails to load (the manifest lists it but the file is gone) calls
 * `onUnavailable`, so the card can draw its sample live instead.
 */
export function CaptionCardClip({ presetId, onUnavailable }: { presetId: string; onUnavailable: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const reducedMotion = useReducedMotion() ?? false;
  const { video, poster } = clipUrls(presetId);
  const unavailable = useRef(onUnavailable);
  unavailable.current = onUnavailable;
  const scrollRoot = useContext(CardScrollRoot);
  // A gallery of a hundred cards fetches only the posters someone can scroll to soon.
  const [near, setNear] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (near || !element) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { root: scrollRoot, rootMargin: NEAR_MARGIN },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near, scrollRoot]);

  // The poster is what shows first (and the only thing under reduced motion): check it loads.
  useEffect(() => {
    if (!near) return;
    const probe = new Image();
    probe.onerror = () => unavailable.current();
    probe.src = poster;
    return () => {
      probe.onerror = null;
    };
  }, [near, poster]);

  useEffect(() => {
    const element = ref.current;
    if (!element || reducedMotion) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) {
        void element.play().catch((error: unknown) => {
          // Autoplay refusals keep the poster; a source the browser cannot load means the file is missing.
          if (error instanceof Error && error.name === "NotSupportedError") unavailable.current();
        });
      }
      else element.pause();
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      element.pause();
    };
  }, [reducedMotion]);

  return (
    <video
      ref={ref}
      src={video}
      poster={near ? poster : undefined}
      muted
      loop
      playsInline
      preload="none"
      disablePictureInPicture
      disableRemotePlayback
      onError={() => unavailable.current()}
      aria-hidden
      style={{ display: "block", width: "100%", aspectRatio: PRESET_CARD_FRAME.aspectRatio, objectFit: "cover" }}
    />
  );
}

const preloaded = new Set<string>();

/**
 * Starts loading the faces a preset's Scene Style draws with (pointing at its card is a strong hint it is about to be
 * picked), so the on-video build that follows finds them loaded and measures once instead of twice.
 */
export function preloadCaptionCardFaces(presetId: string): void {
  if (preloaded.has(presetId)) return;
  preloaded.add(presetId);
  for (const name of CAPTION_CARD_CLIPS[presetId]?.faces ?? []) {
    const face = wordFace("text", name, null, null);
    if (face) void loadFaces("Aa", face, null).catch(() => undefined);
  }
}
