import type { ReactNode } from "react";
import { PLATFORMS } from "../../_components/landing-data";
import { Frame, type FrameTone, Section, SectionHeader } from "../section-kit";
import { PasteStep, PickStep, PostStep, type StepPlatform } from "./how-visuals";
import { Lift, Rise } from "../rise";
import "./how.css";

/** The three platforms step 3 schedules to (names from `PLATFORMS`, the product's list). */
const STEP_PLATFORM_IDS = ["tiktok", "youtube", "instagram"] as const;

/**
 * How it works: three cards, each with a large numeral, its title and line, and
 * a small visual built from real product pieces that plays once as it scrolls
 * into view. A card carries its tone's light and grain (`lk-frame--lit`).
 */
export function How() {
  const platforms: StepPlatform[] = STEP_PLATFORM_IDS.flatMap((id) => {
    const platform = PLATFORMS.find((entry) => entry.id === id);
    return platform ? [{ id: platform.id, name: platform.name }] : [];
  });
  const steps: { title: string; line: string; tone: FrameTone; visual: ReactNode }[] = [
    {
      title: "Paste a link or upload",
      line: "Use YouTube, Google Drive, Dropbox, a podcast feed or your own file.",
      tone: "slate",
      visual: <PasteStep />,
    },
    {
      title: "Pick the clips you like",
      line: "Each clip has a score and a title. Keep the ones worth posting.",
      tone: "indigo",
      visual: <PickStep />,
    },
    {
      title: "Edit, caption and post",
      line: "Fix a word or change the style. Then schedule it or download it.",
      tone: "plum",
      visual: <PostStep platforms={platforms} />,
    },
  ];

  return (
    <Section wide className="lx-how">
      <SectionHeader eyebrow="How it works" title={<Rise>Paste, pick, post.</Rise>} />
      <ol className="lx-how__steps">
        {steps.map((step, index) => (
          <li key={step.title} className="lx-how__step">
            <Lift step={index} className="lx-how__lift">
              <Frame tone={step.tone} className="lk-frame--lit lx-how__frame">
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
                {step.visual}
              </Frame>
            </Lift>
          </li>
        ))}
      </ol>
    </Section>
  );
}
