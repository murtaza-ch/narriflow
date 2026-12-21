import type { CSSProperties, ReactNode } from "react";
import { ArtStage } from "./art-stage";
import { PointerLight } from "../../pointer-light";
import type { FrameTone } from "../../section-kit";
import { BrollScene, CensorScene, EmojisScene, MusicScene, ReviewScene, TitlesScene } from "./scenes";
import "./more-art.css";

type Extra = {
  key: string;
  title: string;
  line: string;
  tone: FrameTone;
  scene: ReactNode;
};

const EXTRAS: Extra[] = [
  { key: "broll", title: "AI B-roll", line: "Shot ideas from what is said.", tone: "amber", scene: <BrollScene /> },
  { key: "emojis", title: "Emojis", line: "Placed on the words they match.", tone: "plum", scene: <EmojisScene /> },
  { key: "censor", title: "Auto-censor", line: "Bleeps the words you choose.", tone: "teal", scene: <CensorScene /> },
  { key: "music", title: "Music and sound effects", line: "Drop tracks onto the timeline.", tone: "indigo", scene: <MusicScene /> },
  { key: "titles", title: "Titles and text", line: "Headlines that stay in the safe zone.", tone: "amber", scene: <TitlesScene /> },
  { key: "review", title: "Review links", line: "Clients approve clips in one place.", tone: "slate", scene: <ReviewScene /> },
];

/**
 * The six smaller capabilities of "Also in the box" as cards: one large fragment of the interface in neutral
 * greys and the page's accent, cropped by the card, then the title and one line. Follows the approved sketch
 * `.scratch/landing-v6/mocks/extras-concept3.html`. Each card has its tone's corner light and grain (`lk-frame--lit`); the dots
 * and light appear around a moving mouse (`pointer-light.tsx`).
 */
export function ExtraCards() {
  return (
    <PointerLight as="ul" className="xa">
      {EXTRAS.map((extra, index) => (
        <li
          key={extra.key}
          className="xa__card lk-frame lk-frame--lit sx-rise"
          data-tone={extra.tone}
          data-reveal=""
          data-pointer-card=""
          data-key={extra.key}
          style={{ "--i": index % 3 } as CSSProperties}
        >
          <ArtStage>{extra.scene}</ArtStage>
          <div className="xa__text">
            <h3 className="xa__title">{extra.title}</h3>
            <p className="xa__line">{extra.line}</p>
          </div>
        </li>
      ))}
    </PointerLight>
  );
}
