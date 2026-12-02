import type { CSSProperties } from "react";
import { EmojiArt } from "./emoji-art";
import { Poster } from "./poster";

/*
 * The six scenes, drawn in design units (`--u`, `more-art.css`) to the approved sketch
 * (`.scratch/landing-v6/mocks/extras-concept3.html`): one large fragment of the interface per card, neutral greys
 * and the page's one accent. Markup is the finished state; the loops are CSS only.
 */

/** A per-bar delay step, so bars that breathe together do not move in lockstep. */
const lag = (n: number) => ({ "--d": n % 5 }) as CSSProperties;

/** AI B-roll: the wide cutaway slides in over the portrait clip and settles. */
export function BrollScene() {
  return (
    <div className="xa-broll">
      <div className="xa-clip xa-broll__main">
        <Poster name="gold-mic-p" />
      </div>
      <div className="xa-broll__cut">
        <div className="xa-clip xa-broll__shot">
          <Poster name="interview-w" focus="50% 50%" />
        </div>
        <span className="xa-broll__chip">B-roll</span>
      </div>
    </div>
  );
}

/** Emojis: the words land, FIRE turns to the accent, and the product's own flame pops in above it. */
export function EmojisScene() {
  return (
    <div className="xa-emo">
      <p className="xa-emo__line">
        <span>This</span> <span>is</span> <b>fire</b>
        <EmojiArt id="flame" className="xa-emo__flame" />
      </p>
    </div>
  );
}

/** Sketch bars either side of the bleep: [x, y, height] in the 250 × 46 waveform. */
const WAVE = [
  [0, 7.5, 31],
  [8, 5.7, 34.7],
  [16, 9.1, 27.7],
  [24, 15.2, 15.7],
  [32, 13.7, 18.5],
  [40, 13.8, 18.4],
  [48, 2, 42.1],
  [56, 16.1, 13.8],
  [64, 1.8, 42.4],
  [72, 15.2, 15.5],
  [80, 13.8, 18.4],
] as const;
const WAVE_SIDES = [...WAVE, ...WAVE.map(([x, y, h]) => [x + 162, y, h] as const)];
/** The bleeped word's own sound, which flattens as the bleep covers it. */
const WAVE_CUT = [
  [99, 13, 20],
  [107, 8, 30],
  [115, 15, 16],
  [123, 10, 26],
  [131, 6, 34],
  [139, 14, 18],
  [147, 12, 22],
] as const;

/** Auto-censor: the waveform plays, the sweep reaches the word, its stretch goes flat and BLEEP pops in. */
export function CensorScene() {
  return (
    <div className="xa-cen">
      <span className="xa-cen__pill">BLEEP</span>
      <svg className="xa-cen__wave" viewBox="0 0 250 46" aria-hidden="true">
        <g fill="rgb(255 255 255 / 0.4)">
          {WAVE_SIDES.map(([x, y, h], n) => (
            <rect key={x} className="xa-cen__bar" style={lag(n)} x={x} y={y} width="4" height={h} rx="2" />
          ))}
          {WAVE_CUT.map(([x, y, h], n) => (
            <rect key={x} className="xa-cen__cut" style={lag(n + 2)} x={x} y={y} width="4" height={h} rx="2" />
          ))}
        </g>
        <g className="xa-cen__flat">
          <rect x="94" y="0" width="62" height="46" rx="10" className="xa-cen__block" />
          <rect x="103" y="21" width="44" height="4" rx="2" className="xa-cen__line" />
        </g>
        <rect className="xa-cen__sweep" x="-3" y="-4" width="2" height="54" rx="1" />
      </svg>
    </div>
  );
}

/** Sketch bars of the music block: [y, height], 6 apart. */
const MUSIC = [
  [3.3, 13.5],
  [2.5, 15.1],
  [4, 12.1],
  [6.6, 6.8],
  [6, 8.1],
  [6, 8],
  [0.8, 18.3],
  [7, 6],
  [0.8, 18.4],
  [6.6, 6.8],
  [6, 8],
  [6.7, 6.5],
  [3.5, 13],
  [3.1, 13.9],
  [2.5, 15],
  [2, 16],
  [5.4, 9.2],
  [6.1, 7.9],
  [7.1, 5.8],
  [2.7, 14.6],
  [7.2, 5.6],
  [0.1, 19.8],
] as const;

/** Music and sound effects: three lanes; the music block slides onto its lane and the playhead moves on. */
export function MusicScene() {
  return (
    <div className="xa-mus">
      <div className="xa-mus__lane">
        <div className="xa-mus__frames">
          {[0, 1, 2, 3, 4, 5].map((n) => (
            <span key={n}>
              <Poster name="warm-podcast-p" focus="50% 25%" />
            </span>
          ))}
        </div>
      </div>
      <div className="xa-mus__lane">
        <div className="xa-mus__block">
          <span>♪ Warm keys</span>
          <svg viewBox="0 0 132 20" preserveAspectRatio="xMinYMid slice" aria-hidden="true">
            {MUSIC.map(([y, h], n) => (
              <rect key={n} x={n * 6} y={y} width="3" height={h} rx="1.5" />
            ))}
          </svg>
        </div>
      </div>
      <div className="xa-mus__lane" />
      <span className="xa-mus__head" />
    </div>
  );
}

/** Titles and text: the title block is dragged a short way into place, then its selection appears. */
export function TitlesScene() {
  return (
    <div className="xa-tit">
      <div className="xa-clip xa-tit__clip">
        <div className="xa-tit__frame">
          <Poster name="floral-story-p" focus="50% 20%" />
        </div>
      </div>
      <div className="xa-tit__block">
        <span>3 things I'd do again</span>
        <span className="xa-tit__sel">
          <i data-at="tl" />
          <i data-at="tr" />
          <i data-at="bl" />
          <i data-at="br" />
        </span>
      </div>
    </div>
  );
}

type ReviewRow = { poster: string; title: string; from?: string; to: string; ok?: boolean };

const REVIEWS: ReviewRow[] = [
  { poster: "terracotta-story-p", title: "The call that changed it", from: "Waiting", to: "Approved", ok: true },
  { poster: "teacher-p", title: "Ask the simple question", from: "Waiting", to: "Changes" },
  { poster: "street-vlog-p", title: "Come with me today", to: "Waiting" },
];

/** Review links: three clips on one link; the first is approved, then the second gets a change request. */
export function ReviewScene() {
  return (
    <div className="xa-rev">
      {REVIEWS.map((row) => (
        <div key={row.poster} className="xa-rev__row">
          <div className="xa-clip xa-rev__thumb">
            <Poster name={row.poster} />
          </div>
          <span className="xa-rev__title">{row.title}</span>
          <span className="xa-rev__status">
            {row.from ? <span className="xa-rev__pill xa-rev__pill--from">{row.from}</span> : null}
            <span className={`xa-rev__pill xa-rev__pill--to${row.ok ? " xa-rev__pill--ok" : ""}`}>{row.to}</span>
          </span>
        </div>
      ))}
    </div>
  );
}
