/**
 * The Studio Layout panel's scene layouts used by the Reframe feature, copied from `SCENE_LAYOUT_PRESET_CATALOG`
 * (`packages/composition-plan/src/scene-layout-presets.ts`, client code may not import it): same ids, labels, groups,
 * order and templates. "Clip default" is the panel's own first card. Frames are fractions of the 9:16 canvas.
 */

export type Frame = { x: number; y: number; width: number; height: number };
export type TemplateLayer = { kind: "source" | "speaker"; subject?: 0 | 1; frame: Frame; fit: "cover" | "contain" };
export type LayoutChoice = {
  id: string;
  label: string;
  group: "Automatic" | "Speaker + source" | "Speakers";
  /** Empty for Clip default and Auto: one speaker, full frame, following whoever talks. */
  layers: readonly TemplateLayer[];
};

const frame = (x: number, y: number, width: number, height: number): Frame => ({ x, y, width, height });
const FULL = frame(0, 0, 1, 1);

/** `splitTemplate` from the catalog (no padding variants here). */
function split(sourcePosition: "top" | "bottom", sourceShare: number, speakers: 1 | 2, gap = 0): TemplateLayer[] {
  const usable = 1 - gap;
  const sourceHeight = usable * sourceShare;
  const speakerHeight = usable - sourceHeight;
  const sourceY = sourcePosition === "top" ? 0 : speakerHeight + gap;
  const speakerY = sourcePosition === "top" ? sourceHeight + gap : 0;
  const speakerGap = speakers === 2 ? gap : 0;
  const speakerWidth = (1 - speakerGap * (speakers - 1)) / speakers;
  const layers: TemplateLayer[] = [{ kind: "source", frame: frame(0, sourceY, 1, sourceHeight), fit: "contain" }];
  for (let index = 0; index < speakers; index += 1) {
    layers.push({ kind: "speaker", subject: index as 0 | 1, frame: frame(index * (speakerWidth + speakerGap), speakerY, speakerWidth, speakerHeight), fit: "cover" });
  }
  return layers;
}

const speaker = (subject: 0 | 1, f: Frame): TemplateLayer => ({ kind: "speaker", subject, frame: f, fit: "cover" });

export const LAYOUTS: readonly LayoutChoice[] = [
  { id: "clip-default", label: "Clip default", group: "Automatic", layers: [] },
  { id: "auto", label: "Auto", group: "Automatic", layers: [] },
  { id: "screen-bottom", label: "Source bottom", group: "Speaker + source", layers: split("bottom", 0.64, 1) },
  { id: "screen-top", label: "Source top", group: "Speaker + source", layers: split("top", 0.64, 1) },
  { id: "speaker-top", label: "Speaker top", group: "Speaker + source", layers: split("bottom", 0.4, 1) },
  { id: "speaker-bottom", label: "Speaker bottom", group: "Speaker + source", layers: split("top", 0.4, 1) },
  { id: "screen-bottom-two", label: "Source bottom, two speakers", group: "Speaker + source", layers: split("bottom", 0.64, 2, 0.02) },
  { id: "screen-top-two", label: "Source top, two speakers", group: "Speaker + source", layers: split("top", 0.64, 2, 0.02) },
  { id: "speakers-top", label: "Two speakers top", group: "Speaker + source", layers: split("bottom", 0.4, 2, 0.02) },
  { id: "speakers-bottom", label: "Two speakers bottom", group: "Speaker + source", layers: split("top", 0.4, 2, 0.02) },
  { id: "side-by-side", label: "Side by side", group: "Speakers", layers: [speaker(0, frame(0, 0, 0.5, 1)), speaker(1, frame(0.5, 0, 0.5, 1))] },
  { id: "full", label: "Full speaker", group: "Speakers", layers: [speaker(0, FULL)] },
  { id: "speaker-fit-large", label: "Fit speaker large", group: "Speakers", layers: [speaker(0, frame(0.06, 0.06, 0.88, 0.88))] },
  { id: "speaker-fit-small", label: "Fit speaker small", group: "Speakers", layers: [speaker(0, frame(0.14, 0.14, 0.72, 0.72))] },
  { id: "stacked", label: "Stacked", group: "Speakers", layers: [speaker(0, frame(0, 0, 1, 0.5)), speaker(1, frame(0, 0.5, 1, 0.5))] },
];

export const LAYOUT_GROUPS = ["Automatic", "Speaker + source", "Speakers"] as const;

/** The layers a choice draws: Clip default and Auto are one speaker filling the frame. */
export function layersOf(choice: LayoutChoice): readonly TemplateLayer[] {
  return choice.layers.length > 0 ? choice.layers : [speaker(0, FULL)];
}

export function speakerCount(choice: LayoutChoice): number {
  return layersOf(choice).filter((layer) => layer.kind === "speaker").length;
}

/* ---------- The sample: the 20 s wide two-host shot and its two 9:16 host crops ---------- */

export type Host = "left" | "right";

export const WIDE = { video: "/landing/v6/studio-conversation.mp4", poster: "/landing/v6/studio-conversation.webp" } as const;
export const CROPS: Record<Host, { video: string; poster: string }> = {
  left: { video: "/landing/v6/studio-conversation-left.mp4", poster: "/landing/v6/studio-conversation-left.webp" },
  right: { video: "/landing/v6/studio-conversation-right.mp4", poster: "/landing/v6/studio-conversation-right.webp" },
};

/**
 * Where each crop sits in the wide frame (fractions), measured by matching the crop files against the wide one: both
 * are the same 0.284 × 0.9 window, so the drawn 9:16 frame covers exactly what the result shows.
 */
export const FRAME_W = 0.284;
export const FRAME_TOP = 0.044;
export const FRAME_H = 0.9;
export const HOME_X: Record<Host, number> = { left: 0.15, right: 0.556 };

/** Who is talking, seconds into the 20 s loop. */
export const TURNS: readonly { at: number; host: Host }[] = [
  { at: 0, host: "left" },
  { at: 3.4, host: "right" },
  { at: 7, host: "left" },
  { at: 10.6, host: "right" },
  { at: 14.2, host: "left" },
  { at: 17.4, host: "right" },
];

export function speakerAt(seconds: number): Host {
  let host: Host = "left";
  for (const turn of TURNS) if (seconds >= turn.at) host = turn.host;
  return host;
}
