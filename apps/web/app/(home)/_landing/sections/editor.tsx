import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { CAPTION_PRESETS } from "@narriflow/validators";
import { PointerLight } from "../pointer-light";
import { Frame, type FrameTone, Section, SectionHeader } from "../section-kit";
import type { StudioPreset } from "../studio/model";
import { Studio, type StudioFootageSource } from "../studio/studio";
import type { CaptionStyle, ExportFacts, PlanTags, Sample, SampleCues } from "../types";
import { CaptionWordsArt, CutawayArt, SoundLanesArt, TimelineFilesArt } from "./editor-art/editor-art";
import { ArtStage } from "./more-art/art-stage";
import { planBadgeFor } from "./plan-badge";
import "./section-reveal.css";
import "./editor.css";

export type EditorProps = {
  sample: Sample;
  cues: SampleCues;
  classicStyles: CaptionStyle[];
  exportFacts: ExportFacts;
  planTags: PlanTags;
};

/** The Captions panel's presets, in the product's groups: the first is the clip's look. Each has a rendered card still in `public/caption-cards`. */
const PANEL_PRESETS = ["headline", "editorial", "marker", "stack", "lyrics", "dossier", "punchline", "pills", "track", "combo"] as const;

/** The red-mic host from the hero's booth: 20 s of real speech under the 42 s sample clip. */
const FOOTAGE: StudioFootageSource = {
  src: "/landing/v6/studio-conversation-left.mp4",
  poster: "/landing/v6/studio-conversation-left.webp",
  alt: "A podcast host at a red microphone, framed vertically",
  loopMs: 20000,
};

function studioPresets(): StudioPreset[] {
  return PANEL_PRESETS.flatMap((id) => {
    const preset = CAPTION_PRESETS.find((entry) => entry.id === id);
    return preset ? [{ id, name: preset.name, group: preset.group, poster: `/caption-cards/${id}.webp` }] : [];
  });
}

type Card = { key: string; title: string; line: string; tone: FrameTone; art: ReactNode; href?: string; gated?: boolean };

/** The four cards under the window, after the approved sketch (`.scratch/landing-v6/mocks/studio-options.html`, Cards A). */
const CARDS: readonly Card[] = [
  { key: "captions", title: "Edit captions as text", line: "Type over a word and the caption follows.", tone: "indigo", art: <CaptionWordsArt /> },
  { key: "sound", title: "Music and sound effects", line: "Drop a track or an effect onto its own lane.", tone: "plum", art: <SoundLanesArt /> },
  { key: "broll", title: "B-roll and motion", line: "Cutaways and motion graphics on the timeline.", tone: "amber", art: <CutawayArt /> },
  {
    key: "export",
    title: "Export to Premiere and DaVinci",
    line: "Open the same cut in your own editor.",
    tone: "teal",
    art: <TimelineFilesArt />,
    href: "/docs/editor-timelines",
    gated: true,
  },
];

/**
 * Editor (`#editor`, PAGE-V4 section 6): the Studio window in one wide frame, a working
 * editor the script drives through four edits and the visitor can take over, then four cards
 * under it, each with a small piece of the interface. The export card links to the timeline
 * docs and carries the plan tag for `export.timelines`, which the shared `planTags` prop does
 * not include, so it is read from the catalog here. The tag is plain text inside the card's
 * link (a link may not hold another link).
 */
export function Editor({ sample, cues, classicStyles, exportFacts }: EditorProps) {
  const timelines = planBadgeFor("export.timelines");
  return (
    <Section id="editor" wide className="ed">
      <div className="sx-head" data-reveal="fade">
        <SectionHeader
          eyebrow="Studio"
          title="Change anything on a real timeline."
          sub="Trim a clip, fix a caption, add a title, drop in music or B-roll. The preview shows what the export will."
        />
      </div>
      <div className="sx-rise" data-reveal="">
        <Frame tone="indigo" className="ed__frame" label="Studio demo">
          <div className="ed__pad">
            <Studio
              sample={sample}
              cues={cues}
              classicStyles={classicStyles}
              exportFacts={exportFacts}
              presets={studioPresets()}
              footage={FOOTAGE}
            />
          </div>
        </Frame>
      </div>
      <PointerLight as="ul" className="ed-cards">
        {CARDS.map((card, index) => {
          const body = (
            <>
              <ArtStage>{card.art}</ArtStage>
              <div className="xa__text">
                <h3 className="xa__title ed-card__title">
                  {card.href ? (
                    <span>
                      {card.title}
                      <svg className="ed-card__arrow" viewBox="0 0 16 16" aria-hidden="true">
                        <path d="M3 8h10M9 4l4 4-4 4" />
                      </svg>
                    </span>
                  ) : (
                    card.title
                  )}
                  {card.gated && timelines ? (
                    <span className="sx-plan">
                      <span className="lp-sr">Included from the </span>
                      {timelines.name}
                      <span className="lp-sr"> plan</span>
                    </span>
                  ) : null}
                </h3>
                <p className="xa__line">{card.line}</p>
              </div>
            </>
          );
          return (
            <li
              key={card.key}
              className="ed-card lk-frame lk-frame--quiet sx-rise"
              data-tone={card.tone}
              data-reveal=""
              data-pointer-card=""
              style={{ "--i": index } as CSSProperties}
            >
              {card.href ? (
                <Link href={card.href} className="ed-card__link">
                  {body}
                </Link>
              ) : (
                body
              )}
            </li>
          );
        })}
      </PointerLight>
    </Section>
  );
}
