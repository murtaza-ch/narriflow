"use client";

import { useEffect, useRef } from "react";
import styles from "./reel.module.css";

// Sixteen frames sampled from the same conversation. Bend the strip once at
// the device's resolution. Scrolling only moves the finished layer.
function printFilm(canvas: HTMLCanvasElement, frames: HTMLImageElement) {
  const scale = Math.min(2, devicePixelRatio);
  const w = Math.min(3400, Math.round(canvas.clientWidth * scale));
  if (!w || w === canvas.width) return;
  canvas.width = w;
  canvas.height = Math.round(w * 0.32);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const strip = document.createElement("canvas");
  strip.width = 16 * 364;
  strip.height = 256;
  const film = strip.getContext("2d");
  if (!film) return;
  film.fillStyle = "#232326";
  film.fillRect(0, 0, strip.width, strip.height);
  for (let i = 0; i < 16; i++) {
    film.drawImage(frames, (i % 4) * 352, Math.floor(i / 4) * 198, 352, 198, i * 364 + 6, 29, 352, 198);
    for (let j = 0; j < 12; j++) {
      for (const y of [8, 235]) {
        film.beginPath();
        film.roundRect(i * 364 + (j * 364) / 12 + 6, y, 16, 13, 3);
        film.fillStyle = "#050506";
        film.fill();
      }
    }
  }
  // Vary the apparent depth and speed of the frames along the curve.
  let start = 0;
  for (let x = 0; x < w; x++) {
    const t = x / w;
    const height = (0.088 + 0.072 * Math.cos(t * Math.PI) ** 2) * w;
    const center = w * (0.169 - 0.071 * Math.sin((t * 2.8 + 0.26) * Math.PI));
    const step = strip.height / height;
    ctx.drawImage(strip, start, 0, Math.max(step, 1), strip.height, x, center - height / 2, 1, height);
    start += step;
  }
  ctx.globalCompositeOperation = "source-atop";
  const burn = ctx.createLinearGradient(0, 0, w, 0);
  for (const [stop, color] of [
    [0, "#0003"],
    [0.12, "#d2e0ff40"],
    [0.3, "#000b"],
    [0.65, "#000b"],
    [0.84, "#d2e0ff44"],
    [1, "#0002"],
  ] as const)
    burn.addColorStop(stop, color);
  ctx.fillStyle = burn;
  ctx.fillRect(0, 0, w, canvas.height);
}

export function Ribbon() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const image = new Image();
    const resize = new ResizeObserver(() => printFilm(canvas, image));
    image.onload = () => resize.observe(canvas);
    image.src = "/landing/v2/episode.webp";
    return () => {
      image.onload = null;
      resize.disconnect();
    };
  }, []);
  return <canvas className={styles.film} ref={ref} />;
}
