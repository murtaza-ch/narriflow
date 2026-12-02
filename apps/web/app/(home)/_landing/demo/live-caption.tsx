"use client";

import type { CSSProperties } from "react";
import type { CaptionStyle } from "../../_components/caption-styles";
import type { CaptionCue, CutCues } from "../types";
import type { MediaTime } from "./clock";
import { useDemoTime } from "./use-demo";
import "./demo.css";

function shadowCss(style: CaptionStyle) {
  const layers: string[] = [];
  if (style.shadow === "soft") layers.push(`0 0.05em 0.28em ${style.shadowColor}99`);
  if (style.shadow === "hard") layers.push(`0 0.07em 0 ${style.shadowColor}`);
  if (style.shadow === "extrude") {
    layers.push(
      `0.03em 0.03em 0 ${style.shadowColor}`,
      `0.06em 0.06em 0 ${style.shadowColor}`,
      `0.09em 0.09em 0 ${style.shadowColor}`,
    );
  }
  if (style.glow) layers.push(`0 0 0.3em ${style.glow}`, `0 0 0.7em ${style.glow}`);
  return layers.length ? layers.join(", ") : "none";
}

/** The CSS variables a Classic preset paints with (font, size, colours, outline, box, shadow). */
export function captionVars(style: CaptionStyle): CSSProperties {
  return {
    "--cap-font": `var(${style.fontVar})`,
    "--canvas-font-px": style.size,
    "--canvas-stroke-px": style.outlineWidth,
    "--cap-tracking": `${style.tracking}em`,
    "--cap-transform": style.transform,
    "--cap-color": style.color,
    "--cap-hl": style.highlight,
    "--cap-outline": style.outlineColor,
    "--cap-shadow": shadowCss(style),
    "--cap-box": style.box ?? "transparent",
    "--cap-plate": style.plate ?? "transparent",
    "--cap-hl-glow": style.highlightGlow ?? "transparent",
  } as CSSProperties;
}

/** The cues for `style` from a cut's cue map (by `wordsPerCue`, falling back to the first set). */
export function cuesForStyle(cues: CutCues | readonly CaptionCue[], style: CaptionStyle): readonly CaptionCue[] {
  if (Array.isArray(cues)) return cues;
  const map = cues as CutCues;
  return map[style.wordsPerCue] ?? Object.values(map)[0] ?? [];
}

/** Index of the cue showing at `ms`, or -1 between cues. */
export function activeCueIndex(cues: readonly CaptionCue[], ms: number): number {
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i]!;
    if (ms >= cue.startMs && ms < cue.endMs) return i;
    if (ms < cue.startMs) return -1;
  }
  return -1;
}

/** Index of the active word in `cue` at `ms` (the last word that has started; 0 before the first). */
export function activeWordIndex(cue: CaptionCue, ms: number): number {
  let index = 0;
  for (let i = 0; i < cue.words.length; i++) if (cue.words[i]!.startMs <= ms) index = i;
  return index;
}

export type LiveCaptionProps = {
  /** A cut's cue map from `page.tsx` (`cues.quitting`), or one cue list. */
  cues: CutCues | readonly CaptionCue[];
  /** A Classic preset (`classicStyles`). Changing it restyles at once; time keeps going. */
  style: CaptionStyle;
  /**
   * Media time: the demo's clock (`demo.time`, re-renders only on word
   * changes) or a fixed number of ms (static frame, e.g. Studio's scrubbed playhead).
   */
  time: MediaTime | number;
  /**
   * Default: an overlay centred on the bottom caption line of its frame
   * (`--lp-caption-y`, from CAPTION_POSITION_Y_DEFAULTS.bottom), 6% side
   * margins. `inline` renders just the caption block in flow.
   */
  inline?: boolean;
  className?: string;
};

/**
 * Word-by-word caption in a Classic preset's look (spec 4). Cues are the
 * export's own (`deriveCaptionCues`, derived on the server); the active cue
 * and word come from `time`. Sized in canvas px against a 1080-wide frame:
 * `calc(var(--canvas-font-px) / 10.8 * 1cqi)`, so it needs an inline-size
 * container ancestor (`MediaWell` is one). Nothing shows between cues.
 * Dynamic and Motion presets are never imitated here: use their rendered clips.
 */
export function LiveCaption({ cues, style, time, inline = false, className }: LiveCaptionProps) {
  const list = cuesForStyle(cues, style);
  // One number encodes cue and word, so the caption re-renders only when either changes.
  const key = useDemoTime(typeof time === "number" ? FIXED : time, (ms) => frameKey(list, typeof time === "number" ? time : ms));
  const cueIndex = key < 0 ? -1 : Math.floor(key / 100);
  const wordIndex = key < 0 ? 0 : key % 100;
  const cue = cueIndex >= 0 ? list[cueIndex] : undefined;

  const caption = (
    <div
      className={inline && className ? `lp-cap ${className}` : "lp-cap"}
      style={captionVars(style)}
      data-anim={style.animation}
      data-box={style.box ? "" : undefined}
      data-plate={style.plate ? "" : undefined}
      data-glow={style.highlightGlow ? "" : undefined}
      aria-hidden="true"
    >
      {cue ? (
        <span className="lp-cap__cue" key={cueIndex}>
          {cue.words.map((word, i) => (
            <span
              key={i}
              className={i === wordIndex ? "lp-cap__w is-on" : i < wordIndex ? "lp-cap__w is-past" : "lp-cap__w"}
            >
              {word.text}
            </span>
          ))}
        </span>
      ) : null}
    </div>
  );

  if (inline) return caption;
  return <div className={className ? `lp-cap-line ${className}` : "lp-cap-line"}>{caption}</div>;
}

function frameKey(cues: readonly CaptionCue[], ms: number): number {
  const index = activeCueIndex(cues, ms);
  return index < 0 ? -1 : index * 100 + activeWordIndex(cues[index]!, ms);
}

/** A clock that never moves, for a fixed `time`. */
const FIXED: MediaTime = {
  now: () => 0,
  durationMs: 0,
  running: () => false,
  wanted: () => false,
  subscribe: () => () => {},
  subscribeState: () => () => {},
};
