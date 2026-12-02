import type { CSSProperties } from "react";
import { Poster } from "../more-art/poster";
import "../more-art/more-art.css";
import "./editor-art.css";

/*
 * The art of the four cards under the Studio (`../editor.tsx`), after the approved sketch
 * (`.scratch/landing-v6/mocks/studio-options.html`, Cards A): one small fragment of the interface per card in
 * neutral greys and the page's one accent, drawn in design units (`--u`, `editor-art.css`). Markup is the finished
 * state; each card's one move is CSS only and runs inside `ArtStage` (`../more-art/art-stage.tsx`).
 */

/** Edit captions as text: three word chips; the middle one is being typed over. */
export function CaptionWordsArt() {
  return (
    <div className="eda">
      <div className="eda-words">
        <span className="eda-words__chip">I almost</span>
        <span className="eda-words__chip eda-words__chip--edit">
          <span className="eda-words__word">quit</span>
          <i className="eda-words__caret" />
        </span>
        <span className="eda-words__chip">the show</span>
      </div>
    </div>
  );
}

/** Bars of the sketch's waveforms: [y, height] in a 16 px tall box, 5 apart. */
const BARS = [
  [0.9, 14.2],
  [4.3, 7.5],
  [0, 16],
  [3.3, 9.3],
  [1.5, 13],
  [0.7, 14.7],
  [4.7, 6.7],
  [0.1, 15.9],
  [3, 10.1],
  [1.8, 12.4],
  [0.5, 15],
] as const;

function Bars({ count }: { count: number }) {
  return (
    <svg className="eda-lane__wave" viewBox={`0 0 ${count * 5 - 2} 16`} aria-hidden="true">
      {BARS.slice(0, count).map(([y, h], n) => (
        <rect key={n} x={n * 5} y={y} width="3" height={h} rx="1.5" />
      ))}
    </svg>
  );
}

/** Music and sound effects: an accent music block, and under it, further along, a grey sound effect. */
export function SoundLanesArt() {
  return (
    <div className="eda">
      <div className="eda-lanes">
        <div className="eda-lane eda-lane--music">
          <span className="eda-lane__icon">♪</span>
          <span>Warm keys</span>
          <Bars count={11} />
        </div>
        <div className="eda-lane eda-lane--sfx">
          <span className="eda-lane__icon">✦</span>
          <span>Whoosh</span>
          <Bars count={5} />
        </div>
      </div>
    </div>
  );
}

/** B-roll and motion: a wide cutaway over the portrait clip, and a lower third chip. */
export function CutawayArt() {
  return (
    <div className="eda">
      <div className="eda-cut">
        <div className="eda-cut__box">
          <div className="eda-cut__clip eda-cut__main">
            <Poster name="gold-mic-p" />
          </div>
          <div className="eda-cut__clip eda-cut__shot">
            <Poster name="interview-w" focus="50% 50%" />
          </div>
          <span className="eda-cut__third">Lower third</span>
        </div>
      </div>
    </div>
  );
}

/** The timeline formats Narriflow exports (`content/docs/editor-timelines.mdx`). */
const FILES = [
  { ext: ".xml", app: "Premiere Pro" },
  { ext: ".fcpxml", app: "Resolve, Final Cut" },
  { ext: ".edl", app: "Any editor" },
] as const;

/** Export to Premiere and DaVinci: three file rows that tick in one after another. */
export function TimelineFilesArt() {
  return (
    <div className="eda">
      <div className="eda-files">
        {FILES.map((file, n) => (
          <span key={file.ext} className="eda-files__row" style={{ "--n": n } as CSSProperties}>
            <b>{file.ext}</b>
            {file.app}
          </span>
        ))}
      </div>
    </div>
  );
}
