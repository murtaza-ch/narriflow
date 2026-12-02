import type { ReactNode } from "react";
import { PLATFORMS } from "../../_components/landing-data";
import { Frame, type FrameTone, Section, SectionHeader } from "../section-kit";
import { CaptionStep, LinkStep, RankStep, type StepPlatform } from "./how-visuals";
import { Lift, Rise } from "../rise";
import "./how.css";

/** The three platforms step 3 schedules to (names from `PLATFORMS`, the product's list). */
const STEP_PLATFORM_IDS = ["tiktok", "youtube", "instagram"] as const;

/**
 * How it works: three steps, each a large numeral, its title and line, and a
 * small framed visual built from real product pieces that plays once as it
 * scrolls into view.
 */
export function How() {
  const platforms: StepPlatform[] = STEP_PLATFORM_IDS.flatMap((id) => {
    const platform = PLATFORMS.find((entry) => entry.id === id);
    return platform ? [{ id: platform.id, name: platform.name }] : [];
  });
  const steps: { title: string; line: string; tone: FrameTone; label: string; visual: ReactNode }[] = [
    {
      title: "Paste a link or upload",
      line: "A YouTube link, a file, Dropbox, Google Drive or a podcast feed. Videos up to three hours on Pro.",
      tone: "slate",
      label: "A video link pasted into Narriflow",
      visual: <LinkStep />,
    },
    {
      title: "Pick the clips you like",
      line: "You get a ranked list with scores and titles. Keep the ones worth posting.",
      tone: "indigo",
      label: "Clips ranked by virality score",
      visual: <RankStep />,
    },
    {
      title: "Edit, caption and post",
      line: "Change a word, swap the style, move the frame. Then schedule it or download it.",
      tone: "plum",
      label: "A captioned clip scheduled to social platforms",
      visual: <CaptionStep platforms={platforms} />,
    },
  ];

  return (
    <Section wide className="lx-how">
      <SectionHeader eyebrow="How it works" title={<Rise>Paste, pick, post.</Rise>} />
      <ol className="lx-how__steps">
        {steps.map((step, index) => (
          <li key={step.title} className="lx-how__step">
            <div className="lx-how__text">
              <span className="lx-how__num" aria-hidden="true">
                <Rise step={index}>{String(index + 1).padStart(2, "0")}</Rise>
              </span>
              <h3 className="lx-how__title">
                <span className="lp-sr">Step {index + 1}: </span>
                {step.title}
              </h3>
              <p className="lx-how__line">{step.line}</p>
            </div>
            <Lift step={index}>
              <Frame tone={step.tone} ratio="1 / 1" className="lx-how__frame" label={step.label}>
                {step.visual}
              </Frame>
            </Lift>
          </li>
        ))}
      </ol>
    </Section>
  );
}
