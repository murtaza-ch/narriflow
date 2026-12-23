import type { CSSProperties, ReactNode } from "react";
import { CAPTION_SCENES, DUB_LANGUAGES } from "@narriflow/validators";
import { ArrowLink, Frame, type FrameTone, Section, SectionHeader } from "../section-kit";
import { type BrandTemplateLook, BrandDemo } from "./more-brand";
import { DubDemo } from "./more-dub";
import { PostsDemo } from "./more-posts";
import { ExtraCards } from "./more-art/extra-cards";
import "./section-reveal.css";
import "./more-grid.css";
import "./more-demos.css";

/*
 * The demo cards' icons: one 32-unit line style (1.6 stroke, round joins). Each has parts the
 * card's hover moves (`more-grid.css`): swatches fan, bars rise, lines write.
 */
const ICONS = {
  brand: (
    <svg viewBox="0 0 32 32" className="mg-ico mg-ico--brand" aria-hidden="true">
      <rect x="9" y="5" width="14" height="22" rx="3" className="mg-ico__card mg-ico__card--a mg-ico__fill" />
      <rect x="9" y="5" width="14" height="22" rx="3" className="mg-ico__card mg-ico__card--b mg-ico__fill" />
      <g className="mg-ico__card mg-ico__card--c">
        <rect x="9" y="5" width="14" height="22" rx="3" className="mg-ico__fill" />
        <path d="M12.5 20.5h7M13.5 23.5h5" />
        <circle cx="16" cy="12" r="3" />
      </g>
    </svg>
  ),
  dub: (
    <svg viewBox="0 0 32 32" className="mg-ico mg-ico--dub" aria-hidden="true">
      <path d="M4 7.5A2.5 2.5 0 0 1 6.5 5h10A2.5 2.5 0 0 1 19 7.5v6a2.5 2.5 0 0 1-2.5 2.5H11l-4 3.5V16h-.5A2.5 2.5 0 0 1 4 13.5z" />
      <path d="m8.5 13 3-6 3 6M9.6 11h3.8" />
      <g className="mg-ico__bars">
        <path d="M17 24v-2" style={{ "--d": 0 } as CSSProperties} />
        <path d="M20 26v-6" style={{ "--d": 1 } as CSSProperties} />
        <path d="M23 27v-8" style={{ "--d": 2 } as CSSProperties} />
        <path d="M26 25v-4" style={{ "--d": 3 } as CSSProperties} />
        <path d="M29 24v-2" style={{ "--d": 4 } as CSSProperties} />
      </g>
    </svg>
  ),
  posts: (
    <svg viewBox="0 0 32 32" className="mg-ico mg-ico--posts" aria-hidden="true">
      <path d="M8 3.5h11l6 6V26a2.5 2.5 0 0 1-2.5 2.5h-14A2.5 2.5 0 0 1 6 26V6a2.5 2.5 0 0 1 2-2.5" />
      <path d="M19 3.5V9a.5.5 0 0 0 .5.5H25" />
      <path className="mg-ico__line" d="M10.5 15h11" style={{ "--d": 0 } as CSSProperties} pathLength={1} />
      <path className="mg-ico__line" d="M10.5 19.5h11" style={{ "--d": 1 } as CSSProperties} pathLength={1} />
      <path className="mg-ico__line" d="M10.5 24h6.5" style={{ "--d": 2 } as CSSProperties} pathLength={1} />
    </svg>
  ),
} as const;

/** The saved templates in the brand demo: names are the demo's own; style, colours and face come from the catalog. */
const TEMPLATES = [
  { name: "Weekly show", presetId: "tape" },
  { name: "Launch week", presetId: "combo" },
  { name: "Client cut", presetId: "velocity" },
] as const;

function templateLooks(): BrandTemplateLook[] {
  return TEMPLATES.flatMap(({ name, presetId }) => {
    const meta = CAPTION_SCENES[presetId];
    if (!meta) return [];
    const swatches = [...new Set([meta.colours.highlight, meta.colours.accent, meta.colours.primary])];
    return [{ name, presetId, presetName: meta.name, font: meta.fontName, swatches }];
  });
}

type Card = {
  key: string;
  title: string;
  line: string;
  tone: FrameTone;
  docs?: { href: string; label: string };
  demo: ReactNode;
};

/**
 * Also in the box (PAGE-V4 section 7): three capabilities large enough to show working (dubbing, written posts,
 * brand templates), then six smaller capabilities as cards (`more-art/`). Each is checked against the product
 * (Studio tools, docs); docs links only where a page exists.
 */
export function MoreGrid() {
  const cards: Card[] = [
    {
      key: "dub",
      title: "Voice-over dubbing",
      line: "A new voice track in another language, timed to the clip.",
      tone: "amber",
      demo: <DubDemo languageCount={DUB_LANGUAGES.length} />,
    },
    {
      key: "posts",
      title: "Written posts",
      line: "A blog post, X thread, LinkedIn post, newsletter and show notes from one video.",
      tone: "indigo",
      demo: <PostsDemo />,
    },
    {
      key: "brand",
      title: "Brand templates",
      line: "Save your caption look once and apply it to any clip.",
      tone: "plum",
      docs: { href: "/docs/brand-kit", label: "Brand kit docs" },
      demo: <BrandDemo templates={templateLooks()} />,
    },
  ];

  return (
    <Section wide className="mg">
      <div className="sx-head" data-reveal="fade">
        <SectionHeader eyebrow="Also in the box" title="Everything else a clip needs." />
      </div>
      <div className="mg__cards">
        {cards.map((card, index) => (
          <div key={card.key} className={`mg__card mg__card--${card.key} sx-rise`} data-reveal="" style={{ "--i": index } as CSSProperties}>
            <Frame tone={card.tone} label={card.title} className="lk-frame--lit mg__frame">
              <div className="mg__card-in">
                <div className="mg__card-text">
                  <span className="mg__card-icon">{ICONS[card.key as keyof typeof ICONS]}</span>
                  <h3 className="mg__card-title">{card.title}</h3>
                  <p className="mg__card-line">{card.line}</p>
                  {card.docs ? (
                    <span className="mg__docs">
                      <ArrowLink href={card.docs.href}>{card.docs.label}</ArrowLink>
                    </span>
                  ) : null}
                </div>
                <div className="mg__demo">{card.demo}</div>
              </div>
            </Frame>
          </div>
        ))}
      </div>
      <ExtraCards />
    </Section>
  );
}
