import { CAPTION_PRESETS } from "@narriflow/validators";
import { UploadLink } from "../link-field";
import { ROUTES } from "../routes";
import { ArrowLink, Frame, Section, SectionHeader } from "../section-kit";
import { Lift, Rise } from "../rise";
import { type StylePreset, StylesDemo } from "./styles-demo";
import "./styles.css";

/**
 * The presets this section deals from: Dynamic and Motion styles chosen for
 * how they read over the gold-mic footage (auditioned against all of
 * `CAPTION_PRESETS`). The first four are on screen at first paint.
 */
const STYLE_IDS = [
  "hollow",
  "editorial",
  "flap",
  "diecut",
  "headline",
  "ticker",
  "seventies",
  "verified",
  "manifesto",
  "premiere",
  "swipe",
  "hype",
  "stack",
  "snipsnap",
  "tilt",
  "horizon",
] as const;

function stylePresets(): StylePreset[] {
  return STYLE_IDS.flatMap((id) => {
    const preset = CAPTION_PRESETS.find((entry) => entry.id === id);
    return preset ? [{ id: preset.id, name: preset.name, group: preset.group }] : [];
  });
}

/**
 * Caption styles (`#styles`): the same clip four times in one wide frame, each
 * drawn live in a different preset by the product's own painter, on one clock.
 */
export function Styles({ presetCount }: { presetCount: number }) {
  return (
    <Section id="styles" wide className="lx-styles">
      <SectionHeader
        eyebrow="Captions"
        title={<Rise>Same clip. {presetCount} ways to say it.</Rise>}
        sub="Pick a style here. Your export looks exactly like it."
      />
      <Lift step={1}>
        <Frame tone="indigo" className="lx-styles__frame" label="Caption styles on the same clip">
          <StylesDemo presets={stylePresets()} />
        </Frame>
      </Lift>
      <div className="lx-styles__foot">
        <p className="lx-styles__note">
          Already have a finished video? <UploadLink className="lx-styles__upload">Upload it and choose Caption only.</UploadLink>
        </p>
        <ArrowLink href={ROUTES.docsCaptionStyles}>See every style</ArrowLink>
      </div>
    </Section>
  );
}
