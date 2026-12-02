"use client";

import { type RefObject, useEffect, useRef } from "react";

const TILE = 15;
/** Dot centre inside its tile, and the pattern's vertical offset (matches `.o-dots` in orbit.css). */
const DOT_AT = 7.5;
const OFFSET_Y = -14;
const PROXIMITY = 200;
const ACTIVE_ALPHA = 0.25;
const GLOW = 2;

/**
 * Lights the background dots near the pointer (mouse only): within 200 px a dot brightens towards 0.25 white and grows
 * by up to 2 px. Drawn on demand, at most once a frame; nothing runs while the pointer is still or away.
 */
export function DotGlow({ hostRef, enabled }: { hostRef: RefObject<HTMLElement | null>; enabled: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas || !enabled) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    let frame = 0;
    let point: { x: number; y: number } | null = null;
    let drawn = false;
    let ratio = 1;

    const fit = () => {
      ratio = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.round(host.clientWidth * ratio);
      const h = Math.round(host.clientHeight * ratio);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
    };

    const draw = () => {
      frame = 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      if (drawn) ctx.clearRect(0, 0, canvas.width, canvas.height);
      drawn = false;
      if (!point) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.fillStyle = "#ffffff";
      const { x, y } = point;
      const i0 = Math.floor((x - PROXIMITY) / TILE);
      const i1 = Math.ceil((x + PROXIMITY) / TILE);
      const j0 = Math.floor((y - PROXIMITY - OFFSET_Y) / TILE);
      const j1 = Math.ceil((y + PROXIMITY - OFFSET_Y) / TILE);
      for (let i = i0; i <= i1; i++) {
        const dx = i * TILE + DOT_AT - x;
        for (let j = j0; j <= j1; j++) {
          const dy = j * TILE + DOT_AT + OFFSET_Y - y;
          const d = Math.hypot(dx, dy);
          if (d >= PROXIMITY) continue;
          const t = 1 - d / PROXIMITY;
          const size = 2 + GLOW * t * t;
          ctx.globalAlpha = ACTIVE_ALPHA * t * t;
          ctx.beginPath();
          ctx.roundRect(x + dx - size / 2, y + dy - size / 2, size, size, size / 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      drawn = true;
    };

    const request = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      const box = host.getBoundingClientRect();
      point = { x: event.clientX - box.left, y: event.clientY - box.top };
      request();
    };
    const leave = () => {
      point = null;
      request();
    };

    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(host);
    host.addEventListener("pointermove", move, { passive: true });
    host.addEventListener("pointerleave", leave);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      host.removeEventListener("pointermove", move);
      host.removeEventListener("pointerleave", leave);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [hostRef, enabled]);

  return <canvas ref={canvasRef} className="o-dots__glow" />;
}
