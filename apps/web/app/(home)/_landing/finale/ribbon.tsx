"use client";

import { type Ref, type RefObject, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { RIBBON_CARDS } from "./cards";

/*
 * The card ribbon at the end of the page, after melius.com's
 * (`melius-footer-spec.md`, "Ribbon layout" and "Continuous motion"): cards
 * half overlapping along 1.5 sine waves across the screen, drifting right at
 * 42 px/s, each bobbing and tilting on its own slow sine. A mouse resting on a
 * card pauses the whole ribbon, and cards near the pointer grow.
 */

type Metrics = { W: number; H: number; w: number; h: number; pitch: number; count: number; mobile: boolean };

function measure(W: number, H: number): Metrics {
  const mobile = W < 768;
  let w = Math.round(134 * Math.min(1, Math.max(mobile ? 0.558 : 0.5, W / 1024)));
  let h = Math.round((166 / 134) * w);
  const cap = H * (mobile ? 0.2 : 0.28);
  if (h > cap) {
    h = Math.round(cap);
    w = Math.round(h / (166 / 134));
  }
  const pitch = w * (mobile ? 0.35 : 0.5);
  return { W, H, w, h, pitch, count: Math.ceil((W + 2 * w) / pitch) + 1, mobile };
}

/** Centre-line height of the wave at horizontal position `x`. */
function waveY(m: Metrics, x: number): number {
  return m.mobile
    ? m.H * (0.75 - 0.1 * Math.sin((3 * Math.PI * x) / m.W))
    : m.H * (0.7 - 0.2 * Math.sin((3 * Math.PI * x) / m.W));
}

const fract = (x: number) => x - Math.floor(x);
const rand = (n: number) => fract(43758.5453 * Math.sin(n));
const mod = (a: number, n: number) => ((a % n) + n) % n;

function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

export type RibbonHandle = {
  /** The cards' entrance wrappers, left to right. */
  reveals(): HTMLElement[];
};

export type RibbonProps = {
  ref?: Ref<RibbonHandle>;
  /** An element exactly one section (100svh) tall and wide: the ribbon's frame. */
  frameRef: RefObject<HTMLElement | null>;
  /** The drift, bob and tilt run (from 3.2 s into the ending). */
  flowing: boolean;
  /** Page paused: everything holds still. */
  paused: boolean;
  /** Entrance done (or skipped): cards added later by a resize show at once. */
  shown: boolean;
};

export function Ribbon({ ref, frameRef, flowing, paused, shown }: RibbonProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [images] = useState(() => shuffled(RIBBON_CARDS));
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const motion = useRef({ stream: 0, speed: -1, influence: 0, offsetX: 0, offsetY: 0, hoverPaused: false });
  const cards = useRef<{ x: number; y: number; r: number; s: number }[]>([]);
  const pointer = useRef<{ x: number; y: number; at: number; nx: number; ny: number } | null>(null);

  useImperativeHandle(ref, () => ({
    reveals: () => [...(rootRef.current?.querySelectorAll<HTMLElement>(".lp-rib__reveal") ?? [])],
  }));

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const fit = () => {
      const W = frame.clientWidth;
      const H = frame.clientHeight;
      if (!W || !H) return;
      setMetrics((old) => (old && old.W === W && old.H === H ? old : measure(W, H)));
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(frame);
    return () => resize.disconnect();
  }, [frameRef]);

  /** Places every card for stream distance `stream`; `snap` jumps straight to the targets. */
  const place = (m: Metrics, snap: boolean) => {
    const root = rootRef.current;
    if (!root) return;
    const state = motion.current;
    const nodes = root.children;
    const loop = m.count * m.pitch;
    const bobBase = m.mobile ? 7 : 12;
    const near = pointer.current;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i] as HTMLElement;
      const card = cards.current[i] ?? { x: 0, y: 0, r: 0, s: 1 };
      cards.current[i] = card;
      const x = -m.w + mod(-m.w + i * m.pitch + m.w + state.stream, loop);
      const wrapped = Math.abs(x - card.x) > m.pitch * 2;
      card.x = x;
      const phaseY = rand(i + 43) * 2 * Math.PI;
      const phaseR = rand(i + 53) * 2 * Math.PI;
      const bob = (Math.sin(0.025 * state.stream + phaseY) - Math.sin(phaseY)) * bobBase * (0.65 + 0.7 * rand(i + 7));
      const tilt = (Math.sin(0.018 * state.stream + phaseR) - Math.sin(phaseR)) * 2.5 * (0.65 + 0.7 * rand(i + 17));
      const y = waveY(m, x + m.w / 2) - m.h / 2 + bob;
      if (snap || wrapped) {
        card.y = y;
        card.r = tilt;
      } else {
        card.y += (y - card.y) * 0.1;
        card.r += (tilt - card.r) * 0.1;
      }
      let scale = 1;
      if (near && state.influence > 0.001) {
        const d = Math.hypot(near.x - (x + m.w / 2), near.y - (card.y + m.h / 2));
        scale = 1 + 0.3 * Math.max(0, 1 - d / 300) * state.influence;
      }
      card.s = snap ? scale : card.s + (scale - card.s) * 0.08;
      node.style.transform = `translate3d(${(x + state.offsetX).toFixed(2)}px, ${(card.y + state.offsetY).toFixed(2)}px, 0) rotate(${card.r.toFixed(3)}deg) scale(${card.s.toFixed(4)})`;
    }
  };
  const placeRef = useRef(place);
  placeRef.current = place;

  useLayoutEffect(() => {
    if (metrics) placeRef.current(metrics, true);
  }, [metrics]);

  // The drift. Mouse only: resting on a card pauses the ribbon; nearby cards grow.
  useEffect(() => {
    const root = rootRef.current;
    if (!flowing || paused || !metrics || !root) return;
    const state = motion.current;
    const base = metrics.mobile ? 28 : 42;
    if (state.speed < 0) state.speed = base;
    let frame = 0;
    let last = 0;
    let visible = true;

    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const box = root.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      const inside = x >= 0 && y >= 0 && x <= box.width && y <= box.height;
      pointer.current = inside
        ? { x, y, at: performance.now(), nx: (event.clientX / window.innerWidth) * 2 - 1, ny: (event.clientY / window.innerHeight) * 2 - 1 }
        : null;
    };
    const onLeave = () => {
      pointer.current = null;
    };
    const seen = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      if (visible && !frame) frame = requestAnimationFrame(tick);
    });

    function tick(now: number) {
      frame = 0;
      if (!visible || !metrics) {
        last = 0;
        return;
      }
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 1 / 60;
      last = now;
      const near = pointer.current;
      let over = false;
      if (near) {
        for (const card of cards.current) {
          if (near.x >= card.x && near.x <= card.x + metrics.w && near.y >= card.y && near.y <= card.y + metrics.h) {
            over = true;
            break;
          }
        }
      }
      state.hoverPaused = over && (state.hoverPaused || now - near!.at < 160);
      const target = state.hoverPaused ? 0 : base;
      state.speed += (target - state.speed) * (target < state.speed ? 0.22 : 0.08);
      state.influence += ((near ? 1 : 0) - state.influence) * 0.14;
      state.stream += state.speed * dt;
      state.offsetX += ((near ? near.nx * 8 * state.influence : 0) - state.offsetX) * 0.1;
      state.offsetY += ((near ? near.ny * 8 * state.influence : 0) - state.offsetY) * 0.1;
      placeRef.current(metrics, false);
      frame = requestAnimationFrame(tick);
    }

    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    seen.observe(root);
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      seen.disconnect();
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, [flowing, paused, metrics]);

  return (
    <div ref={rootRef} className="lp-rib" data-shown={shown ? "" : undefined} aria-hidden="true">
      {metrics
        ? Array.from({ length: metrics.count }, (_, i) => (
            <div
              key={i}
              className="lp-rib__card"
              style={{ width: metrics.w, height: metrics.h }}
            >
              <div className="lp-rib__reveal">
                <img
                  src={images[i % images.length]}
                  alt=""
                  decoding="async"
                  draggable={false}
                  onLoad={(event) => {
                    event.currentTarget.dataset.loaded = "";
                  }}
                />
              </div>
            </div>
          ))
        : null}
    </div>
  );
}
