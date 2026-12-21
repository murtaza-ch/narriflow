"use client";

import { ProductCaptionLazy } from "../../(home)/_landing/caption/lazy";
import { CLIP_LOOP_MS, HEADLINE_WORDS, HERO_CLIPS, speakWords } from "../../(home)/_landing/hero/hero-data";

const WORDS = [
  { text: "Clips", startMs: 120, endMs: 900 },
  { text: "out.", startMs: 900, endMs: 2200 },
];

export function Lines({ ids }: { ids: string[] }) {
  return (
    <div style={{ background: "#000", minHeight: "100vh", padding: 16, display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 10 }}>
      {ids.map((id) => (
        <div key={id} style={{ color: "#888", font: "11px monospace" }}>
          {id}
          <div style={{ position: "relative", height: 84, background: "#0b0b0b", borderRadius: 8 }}>
            <ProductCaptionLazy presetId={id} words={WORDS} time={2100} fit="line" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** `?h=id:size,…&t=ms,…`: each preset at headline size under the plain first line, at each time. */
export function Heads({ presets, times }: { presets: { id: string; size: number }[]; times: number[] }) {
  // Mirrors the hero's line-2 slot (hero.css `.hh__line--caption`, `.hh__caption`, `.hh__cap`).
  return (
    <div style={{ background: "#000", minHeight: "100vh", padding: 16, display: "grid", gap: 8, color: "#fff" }}>
      {presets.map(({ id, size }) => (
        <div key={id} style={{ display: "flex", gap: 8 }}>
          {times.map((t) => (
            <div key={t} style={{ width: 640, fontSize: 96, fontWeight: 500, lineHeight: 0.94, letterSpacing: "-0.055em", textAlign: "center", background: "#070707", padding: "8px 0" }}>
              <div style={{ font: "11px monospace", letterSpacing: 0, color: "#777", textAlign: "left", paddingLeft: 6 }}>
                {id} {size}em t={t}
              </div>
              <div>Long video in.</div>
              <div style={{ position: "relative", height: "1.36em", clipPath: "inset(0.12em -50vw -0.1em -50vw)" }}>
                <div style={{ position: "absolute", left: 0, right: 0, top: "calc(50% + 0.11em)", height: `${size}em`, marginTop: `${-size / 2}em` }}>
                  <ProductCaptionLazy presetId={id} words={[...HEADLINE_WORDS]} time={t} fit="line" />
                </div>
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** `?w=clipId:preset:phrase:anchorY:boost;…`: candidate wall captions over each clip's poster at wall size, at `t`. */
export function WallCaps({ cells, times }: { cells: { clip: string; preset: string; phrase: string; anchor?: number; boost: number }[]; times: number[] }) {
  return (
    <div style={{ background: "#000", minHeight: "100vh", padding: 12, display: "flex", flexWrap: "wrap", gap: 8 }}>
      {cells.flatMap((cell, index) =>
        times.map((t) => {
          const clip = HERO_CLIPS.find((item) => item.id === cell.clip)!;
          const words = speakWords(cell.phrase, CLIP_LOOP_MS);
          return (
            <div key={`${index}-${t}`} style={{ position: "relative", width: 236, height: 420, borderRadius: 16, overflow: "hidden" }}>
              <img src={clip.poster} alt="" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
              <ProductCaptionLazy presetId={cell.preset} words={words} time={t} anchorYPct={cell.anchor} boost={cell.boost} />
              <div style={{ position: "absolute", left: 6, top: 6, font: "11px monospace", color: "#ff0", background: "#000a", padding: 2 }}>
                {cell.preset} {t}
              </div>
            </div>
          );
        }),
      )}
    </div>
  );
}
