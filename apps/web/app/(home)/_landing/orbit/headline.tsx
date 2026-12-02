"use client";

import { useEffect, useRef } from "react";
import { cubicInOut } from "./geometry";

const WORDS = ["podcast", "webinar", "interview", "livestream", "lecture", "keynote"] as const;
const PREFIX = "Turn any ";
const SUFFIX = " into clips";
const HOLD_MS = 1300;
const SWAP_MS = 650;
const CYCLE_MS = HOLD_MS + SWAP_MS;
/** The cycle clock starts this long after the canvas is set up. */
const DELAY_MS = 700;

export type HeadlineProps = {
  /** The swap may run (hero in view, page not paused). */
  running: boolean;
  /** Reduced motion: plain text, no canvas. */
  reduced: boolean;
  /** The serif's CSS family list (`next/font`), for the canvas. */
  fontFamily: string;
  /** Called whenever the line's layout may have changed (font loaded, resize). */
  onLayout?: () => void;
};

type Metrics = {
  width: number;
  height: number;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  color: string;
  stacked: boolean;
  bleed: number;
  ratio: number;
  font: string;
  baseline: number;
  prefixW: number;
  suffixW: number;
  lineA: string;
  lineC: string;
  lineAW: number;
  lineCW: number;
  wordW: number[];
};

/**
 * "Turn any [word] into clips". The changing word swaps through a pixel mosaic (Melius's method): the word is drawn
 * alone, shrunk by a block size that peaks at `fontSize/8` mid-swap and enlarged back without smoothing, while the rest
 * of the line stays sharp and re-centres as the word's width eases. The server renders the same line as text; the
 * canvas takes over without a jump once the serif has loaded. The accessible name is "Turn any long video into clips".
 */
export function OrbitHeadline({ running, reduced, fontFamily, onLayout }: HeadlineProps) {
  const rootRef = useRef<HTMLHeadingElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const runningRef = useRef(running);
  const api = useRef<{ setRunning(on: boolean): void } | null>(null);
  const onLayoutRef = useRef(onLayout);
  onLayoutRef.current = onLayout;

  useEffect(() => {
    runningRef.current = running;
    api.current?.setRunning(running);
  }, [running]);

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    if (!root) return;
    if (reduced || !canvas) {
      root.removeAttribute("data-ready");
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const word = document.createElement("canvas");
    const small = document.createElement("canvas");
    const wordCtx = word.getContext("2d");
    const smallCtx = small.getContext("2d");
    if (!wordCtx || !smallCtx) return;

    let metrics: Metrics | null = null;
    let disposed = false;
    // The cycle clock: elapsed = now - anchor while running; frozen while not.
    let anchor = 0;
    let frozenAt = -DELAY_MS;
    let ticking = false;
    let frame = 0;
    let timer = 0;

    const setFont = (target: CanvasRenderingContext2D, m: Metrics) => {
      target.font = m.font;
      target.letterSpacing = `${m.letterSpacing}px`;
      target.fontKerning = "normal";
      target.textBaseline = "alphabetic";
      target.textAlign = "left";
      target.fillStyle = m.color;
    };

    const measure = () => {
      const style = getComputedStyle(root);
      const fontSize = Number.parseFloat(style.fontSize) || 56;
      const lineHeight = Number.parseFloat(style.lineHeight) || fontSize;
      const letterSpacing = Number.parseFloat(style.letterSpacing) || 0;
      const wordEl = root.querySelector<HTMLElement>(".o-head__layout .o-head__word");
      const stacked = wordEl ? getComputedStyle(wordEl).display === "block" : false;
      const width = root.clientWidth;
      const height = root.clientHeight;
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const bleed = Math.round(fontSize * 0.3);
      const font = `400 ${fontSize}px ${fontFamily}`;
      const m: Metrics = {
        width,
        height,
        fontSize,
        lineHeight,
        letterSpacing,
        color: style.color,
        stacked,
        bleed,
        ratio,
        font,
        baseline: 0,
        prefixW: 0,
        suffixW: 0,
        lineA: PREFIX.trimEnd(),
        lineC: SUFFIX.trimStart(),
        lineAW: 0,
        lineCW: 0,
        wordW: [],
      };
      setFont(ctx, m);
      const probe = ctx.measureText("Hg");
      const ascent = probe.fontBoundingBoxAscent;
      const descent = probe.fontBoundingBoxDescent;
      m.baseline = (lineHeight - (ascent + descent)) / 2 + ascent;
      m.prefixW = ctx.measureText(PREFIX).width;
      m.suffixW = ctx.measureText(SUFFIX).width;
      m.lineAW = ctx.measureText(m.lineA).width;
      m.lineCW = ctx.measureText(m.lineC).width;
      m.wordW = WORDS.map((text) => ctx.measureText(text).width);
      const cw = Math.round((width + 2 * bleed) * ratio);
      const ch = Math.round((height + 2 * bleed) * ratio);
      for (const target of [canvas, word]) {
        if (target.width !== cw) target.width = cw;
        if (target.height !== ch) target.height = ch;
      }
      canvas.style.width = `${width + 2 * bleed}px`;
      canvas.style.height = `${height + 2 * bleed}px`;
      canvas.style.left = `${-bleed}px`;
      canvas.style.top = `${-bleed}px`;
      metrics = m;
    };

    const elapsed = (now: number) => (ticking ? now - anchor : frozenAt);

    /** Where the word's slot sits (CSS px, canvas space) and the line's layout for slot width `slotW`. */
    const draw = (now: number) => {
      const m = metrics;
      if (!m) return;
      const t = elapsed(now);
      const cycle = t < 0 ? 0 : Math.floor(t / CYCLE_MS);
      const within = t < 0 ? 0 : t - cycle * CYCLE_MS;
      const from = cycle % WORDS.length;
      const to = (cycle + 1) % WORDS.length;
      const p = within > HOLD_MS ? Math.min(1, (within - HOLD_MS) / SWAP_MS) : 0;
      const swapping = p > 0 && p < 1;
      const shownIndex = p >= 0.5 ? to : from;
      const fromW = m.wordW[from] ?? 0;
      const toW = m.wordW[to] ?? 0;
      const slotW = p >= 1 ? toW : fromW + (toW - fromW) * cubicInOut(p);
      const shown = WORDS[p >= 1 ? to : shownIndex];

      const r = m.ratio;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(r, 0, 0, r, 0, 0);
      setFont(ctx, m);
      const b = m.bleed;
      const centre = b + m.width / 2;
      let slotX: number;
      let slotY: number;
      if (m.stacked) {
        ctx.fillText(m.lineA, centre - m.lineAW / 2, b + m.baseline);
        ctx.fillText(m.lineC, centre - m.lineCW / 2, b + 2 * m.lineHeight + m.baseline);
        slotX = centre - slotW / 2;
        slotY = b + m.lineHeight;
      } else {
        const lineW = m.prefixW + slotW + m.suffixW;
        const left = centre - lineW / 2;
        ctx.fillText(PREFIX, left, b + m.baseline);
        ctx.fillText(SUFFIX, left + m.prefixW + slotW, b + m.baseline);
        slotX = left + m.prefixW;
        slotY = b;
      }
      const shownW = m.wordW[WORDS.indexOf(shown as (typeof WORDS)[number])] ?? slotW;
      const wordX = slotX + (slotW - shownW) / 2;
      if (!swapping) {
        ctx.fillText(shown ?? "", wordX, slotY + m.baseline);
        return;
      }
      // The mosaic: draw the word alone, shrink it by `block`, enlarge it without smoothing, clipped to its slot.
      const maxBlock = Math.max(2, Math.round(m.fontSize / 8));
      const block = (1 + Math.round((maxBlock - 1) * Math.sin(Math.PI * p))) * r;
      wordCtx.setTransform(1, 0, 0, 1, 0, 0);
      wordCtx.clearRect(0, 0, word.width, word.height);
      wordCtx.setTransform(r, 0, 0, r, 0, 0);
      setFont(wordCtx, m);
      wordCtx.fillText(shown ?? "", wordX, slotY + m.baseline);
      const sw = Math.ceil(word.width / block);
      const sh = Math.ceil(word.height / block);
      if (small.width !== sw) small.width = sw;
      if (small.height !== sh) small.height = sh;
      smallCtx.imageSmoothingEnabled = true;
      smallCtx.clearRect(0, 0, sw, sh);
      smallCtx.drawImage(word, 0, 0, sw, sh);
      // Clipped to the word's slot (vertically with 0.2 × font size of room for ascenders and descenders), so the
      // wider word never spills over its neighbours while the slot is still growing.
      const pad = 0.2 * m.fontSize;
      ctx.save();
      ctx.beginPath();
      ctx.rect(slotX, slotY - pad, slotW, m.lineHeight + 2 * pad);
      ctx.clip();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(small, 0, 0, sw * block, sh * block);
      ctx.restore();
      ctx.imageSmoothingEnabled = true;
    };

    const schedule = () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      if (!ticking || disposed) return;
      const now = performance.now();
      const t = elapsed(now);
      if (t < 0) {
        timer = window.setTimeout(schedule, -t);
        return;
      }
      const within = t % CYCLE_MS;
      if (within < HOLD_MS) {
        draw(now);
        timer = window.setTimeout(schedule, HOLD_MS - within + 1);
        return;
      }
      frame = requestAnimationFrame(function step(stamp) {
        draw(stamp);
        const w = elapsed(stamp) % CYCLE_MS;
        if (w >= HOLD_MS) frame = requestAnimationFrame(step);
        else schedule();
      });
    };

    const setRunning = (on: boolean) => {
      const now = performance.now();
      if (on === ticking) return;
      if (on) {
        anchor = now - frozenAt;
        ticking = true;
        schedule();
      } else {
        frozenAt = now - anchor;
        ticking = false;
        cancelAnimationFrame(frame);
        window.clearTimeout(timer);
        draw(now);
      }
    };

    const relayout = () => {
      if (disposed) return;
      measure();
      draw(performance.now());
      root.setAttribute("data-ready", "");
      onLayoutRef.current?.();
    };

    let resizeFrame = 0;
    const resize = new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(relayout);
    });

    const font = `400 ${Number.parseFloat(getComputedStyle(root).fontSize) || 56}px ${fontFamily}`;
    void document.fonts
      .load(font, PREFIX + WORDS.join(""))
      .catch(() => [])
      .then(() => document.fonts.ready)
      .then(() => {
        if (disposed) return;
        relayout();
        resize.observe(root);
        api.current = { setRunning };
        setRunning(runningRef.current);
      });

    return () => {
      disposed = true;
      api.current = null;
      resize.disconnect();
      cancelAnimationFrame(frame);
      cancelAnimationFrame(resizeFrame);
      window.clearTimeout(timer);
    };
  }, [reduced, fontFamily]);

  return (
    <h1 ref={rootRef} id="hero-title" className="o-head">
      <span className="lp-sr">Turn any long video into clips</span>
      {/* Reserves the line with the widest word, so line breaks never change as the words swap. */}
      <span className="o-head__layout" aria-hidden="true">
        {PREFIX}
        <span className="o-head__word">livestream</span>
        {SUFFIX}
      </span>
      {/* What shows until the canvas is ready, and under reduced motion. */}
      <span className="o-head__plain" aria-hidden="true">
        {PREFIX}
        <span className="o-head__word">podcast</span>
        {SUFFIX}
      </span>
      {reduced ? null : <canvas ref={canvasRef} className="o-head__canvas" />}
    </h1>
  );
}
