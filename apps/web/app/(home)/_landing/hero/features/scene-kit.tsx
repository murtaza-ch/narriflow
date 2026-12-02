"use client";

import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { EASE, gsap } from "../motion";
import type { WallController } from "../wall";
import "./kit.css";

/*
 * What the composed features (Clean up, Publish) share: a layer in the pinned scene to draw on, the scene box the
 * layer lays out in, and the drawn cursor. Moving the wall's own clip elements with the scroll is `slot-pose.ts`.
 */

export type Box = { left: number; top: number; width: number; height: number };

/** The Features frame's box inside the pin, px (the frame only fades, it never moves, so this is its resting place). */
export function frameBoxOf(pin: HTMLElement): Box | null {
  const frame = pin.querySelector<HTMLElement>(".hs-frame");
  if (!frame) return null;
  const p = pin.getBoundingClientRect();
  const f = frame.getBoundingClientRect();
  return { left: Math.round(f.left - p.left), top: Math.round(f.top - p.top), width: Math.round(f.width), height: Math.round(f.height) };
}

/**
 * A scene layer's style on `box`: its place, plus `--u` (1 % of the frame's width in px) for the layer's own padding
 * and gaps; the layer is a size container, so everything inside it sizes in `cqw`.
 */
export function boxStyle(box: Box): CSSProperties {
  return { left: box.left, top: box.top, width: box.width, height: box.height, "--u": `${(box.width / 100).toFixed(3)}px` } as CSSProperties;
}

/** The scene box: the Features frame inside the pin, px. Re-measured on resize. */
export function useSceneBox(pin: HTMLElement | null): Box | null {
  const [box, setBox] = useState<Box | null>(null);
  useLayoutEffect(() => {
    if (!pin) {
      setBox(null);
      return;
    }
    const measure = () => {
      const next = frameBoxOf(pin);
      setBox((prior) =>
        prior && next && prior.left === next.left && prior.top === next.top && prior.width === next.width && prior.height === next.height ? prior : next,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pin);
    const frame = pin.querySelector(".hs-frame");
    if (frame) observer.observe(frame);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [pin]);
  return box;
}

/**
 * A layer over the whole pinned scene. `under` sits beneath the wall (clips moving into the scene pass over it),
 * `over` above it.
 */
export function SceneLayer({ pin, z, children, interactive = true }: { pin: HTMLElement; z: "under" | "over"; children: ReactNode; interactive?: boolean }) {
  return createPortal(
    <div className={`hk-layer hk-layer--${z}`} style={interactive ? undefined : ({ pointerEvents: "none" } as CSSProperties)}>
      {children}
    </div>,
    pin,
  );
}

/* ---------- The wall while a scene owns the stage ---------- */

/** Turns the wall inert to the pointer while a feature's scene owns the stage (its box still covers the scene). */
export function useInertWall(wall: WallController | null, inert: boolean) {
  useEffect(() => {
    if (!wall || !inert) return;
    const box = (wall.root.closest(".hs__wall") as HTMLElement | null) ?? wall.root;
    box.style.pointerEvents = "none";
    return () => {
      box.style.pointerEvents = "";
    };
  }, [wall, inert]);
}

/* ---------- The drawn cursor ---------- */

export function Cursor({ cursorRef }: { cursorRef: (node: HTMLSpanElement | null) => void }) {
  return (
    <span ref={cursorRef} className="hk-cursor" aria-hidden="true">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5.2 2.8 19.4 13.9c.6.5.3 1.4-.5 1.4h-6.1l3.3 6.1c.3.5.1 1.1-.4 1.4l-1.7.9c-.5.3-1.1.1-1.4-.4l-3.4-6.2-3.6 4.4c-.5.6-1.4.3-1.4-.5V3.6c0-.8.9-1.3 1.6-.8Z" />
      </svg>
    </span>
  );
}

/** A point on `el` (fractions of its box) in `root`'s coordinates. */
export function pointIn(root: Element, el: Element | null, fx = 0.5, fy = 0.6): { x: number; y: number } {
  const base = root.getBoundingClientRect();
  const box = el?.getBoundingClientRect();
  return box ? { x: box.left - base.left + box.width * fx, y: box.top - base.top + box.height * fy } : { x: base.width / 2, y: base.height / 2 };
}

/**
 * Appends a click to `tl`: the cursor travels to `target()` (resolved when the move starts), pauses 120 ms, presses
 * 80 ms (`onPress(true)`), then lets go and the UI responds (`onPress(false)`, `act()`).
 */
export function clickStep(
  tl: gsap.core.Timeline,
  cursor: HTMLElement,
  root: HTMLElement,
  target: () => Element | null,
  onPress: (down: boolean) => void,
  act: () => void,
  options: { at?: string | number; ms?: number; fx?: number; fy?: number } = {},
) {
  const moveS = (options.ms ?? 700) / 1000;
  tl.add(() => {
    gsap.to(cursor, { ...pointIn(root, target(), options.fx ?? 0.55, options.fy ?? 0.6), duration: moveS, ease: EASE });
  }, options.at);
  tl.call(() => onPress(true), undefined, `+=${moveS + 0.12}`);
  tl.call(
    () => {
      onPress(false);
      act();
    },
    undefined,
    "+=0.08",
  );
}

export type CursorStop = { at: number; x: number; y: number };

/**
 * Places a drawn cursor for a demo that follows the scroll: `stops` are points in `root`'s coordinates at progress
 * values (ascending). Between two stops the cursor glides from one to the next; it fades in at the first and out at the
 * last. Repeat a point at two values to hold it there.
 */
export function cursorAlong(cursor: HTMLElement | null, d: number, stops: readonly CursorStop[], fade = 0.04) {
  if (!cursor) return;
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (!first || !last || d <= first.at || d >= last.at) {
    gsap.set(cursor, { opacity: 0 });
    return;
  }
  let k = 0;
  while (k < stops.length - 2 && d > (stops[k + 1] as CursorStop).at) k++;
  const a = stops[k] as CursorStop;
  const b = stops[k + 1] as CursorStop;
  const t = b.at === a.at ? 1 : Math.min(1, Math.max(0, (d - a.at) / (b.at - a.at)));
  const e = t * t * (3 - 2 * t);
  const opacity = Math.min(1, (d - first.at) / fade, (last.at - d) / fade);
  gsap.set(cursor, { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e, opacity });
}

/** Seconds as the Studio transport prints them: `00:07.42`. */
export function transportTime(sec: number): string {
  const safe = Math.max(0, sec);
  const minutes = Math.floor(safe / 60);
  const seconds = safe - minutes * 60;
  return `${String(minutes).padStart(2, "0")}:${seconds.toFixed(2).padStart(5, "0")}`;
}
