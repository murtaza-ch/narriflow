import type { CSSProperties, ReactNode } from "react";
import { socialLogoSrc } from "@/lib/social-logos";
import { LinkField } from "../link-field";
import { PointerLight } from "../pointer-light";
import { type FrameTone, Section } from "../section-kit";
import { CountUp } from "./facts-count";
import "../rise.css";
import "./facts.css";

/*
 * The ways a project starts, as `content/docs/quickstart.mdx` lists them: a
 * YouTube or Dropbox link, a file upload, a Google Drive file, a podcast RSS
 * feed. Brand marks keep their supplied colours; file and feed are drawn.
 */
const SOURCES: ReadonlyArray<{ label: string; icon: ReactNode }> = [
  { label: "YouTube", icon: <img src="/images/social/youtube.svg" alt="" width={26} height={18} /> },
  {
    label: "File upload",
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 15.5V4.5M7.5 9 12 4.5 16.5 9M4.5 14.5v2.5a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5v-2.5" />
      </svg>
    ),
  },
  { label: "Dropbox", icon: <img src="/images/sources/dropbox.svg" alt="" width={22} height={22} /> },
  { label: "Google Drive", icon: <img src="/images/sources/google-drive.svg" alt="" width={24} height={22} /> },
  {
    label: "Podcast feed",
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5.5 11a7.5 7.5 0 0 1 7.5 7.5M5.5 5.5a13 13 0 0 1 13 13" />
        <circle cx="6.5" cy="17.5" r="1.6" className="lx-facts__dot" />
      </svg>
    ),
  },
];

/** Real caption-style cards (`public/caption-cards/`), one per look, for the caption styles figure. */
const CAPTION_LOOKS = ["keycap", "boom", "hype", "tape"] as const;

/** A few of the languages transcription covers, written in their own scripts. */
const LANGUAGES = ["Hola", "Bonjour", "नमस्ते", "こんにちは"] as const;

/** The six platforms (`PLATFORMS` in `_components/landing-data.ts`), as their marks. */
const PLATFORM_MARKS = [
  { label: "TikTok", src: socialLogoSrc("tiktok", "dark") },
  { label: "YouTube Shorts", src: socialLogoSrc("youtube", "dark") },
  { label: "Instagram Reels", src: socialLogoSrc("instagram", "dark") },
  { label: "Facebook Reels", src: socialLogoSrc("facebook", "dark") },
  { label: "LinkedIn", src: socialLogoSrc("linkedin", "dark") },
  { label: "X", src: socialLogoSrc("x", "dark") },
] as const;

/**
 * Facts, directly under the hero, as cards on the same lit, grained frames as How it works (`lk-frame--lit`): one wide card for where a video can come from (with the real link field),
 * then three figure cards, each with a small strip of what the figure counts. `presetCount` is
 * `CAPTION_PRESETS.length`; 100+ languages and the sources are from `content/docs/quickstart.mdx`; the six platforms
 * are `PLATFORMS` in `_components/landing-data.ts`.
 */
export function Facts({ presetCount }: { presetCount: number }) {
  const figures: ReadonlyArray<{ value: number; suffix?: string; label: string; tone: FrameTone; strip: ReactNode }> = [
    {
      value: presetCount,
      label: "caption styles",
      tone: "indigo",
      strip: CAPTION_LOOKS.map((id) => (
        <img key={id} className="lx-facts__look" src={`/caption-cards/${id}.webp`} alt="" width={52} height={65} loading="lazy" />
      )),
    },
    {
      value: 100,
      suffix: "+",
      label: "languages transcribed",
      tone: "plum",
      strip: LANGUAGES.map((word) => (
        <span key={word} className="lx-facts__lang">
          {word}
        </span>
      )),
    },
    {
      value: 6,
      label: "platforms to post to",
      tone: "teal",
      strip: PLATFORM_MARKS.map((mark) => (
        <span key={mark.label} className="lx-facts__tile lx-facts__tile--small" title={mark.label}>
          <img src={mark.src} alt="" width={18} height={18} />
          <span className="lp-sr">{mark.label}</span>
        </span>
      )),
    },
  ];
  return (
    <Section wide className="lx-facts">
      <PointerLight className="lx-facts__grid">
        <div className="lk-frame lk-frame--lit lx-facts__card lx-facts__card--wide lr-lift" data-tone="slate" data-reveal="" data-pointer-card="">
          <div className="lx-facts__intro">
            <h2 className="lx-facts__title">Bring the video from wherever it lives.</h2>
            <p className="lx-facts__line">A YouTube link, a file, Dropbox, Google Drive or a podcast feed.</p>
          </div>
          <div className="lx-facts__start">
            <LinkField placeholder="Paste a YouTube link" />
            <ul className="lx-facts__sources" aria-label="Sources">
              {SOURCES.map((source) => (
                <li key={source.label} className="lx-facts__tile" title={source.label}>
                  {source.icon}
                  <span className="lp-sr">{source.label}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
        {figures.map((figure, index) => (
          <dl key={figure.label} className="lk-frame lk-frame--lit lx-facts__card lx-facts__figure lr-lift" data-tone={figure.tone} data-reveal="" data-pointer-card="" style={{ "--i": index + 1 } as CSSProperties}>
            <dt className="lx-facts__label">{figure.label}</dt>
            <dd className="lx-facts__value">
              <CountUp value={figure.value} />
              {figure.suffix ? <span className="lx-facts__suffix">{figure.suffix}</span> : null}
            </dd>
            <dd className="lx-facts__strip" aria-hidden="true">
              {figure.strip}
            </dd>
          </dl>
        ))}
      </PointerLight>
    </Section>
  );
}
