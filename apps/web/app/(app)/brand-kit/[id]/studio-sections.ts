import { brandTitleOrDefault, type BrandTitle } from "@narriflow/validators";

/** The brand studio's sections, in page order. */
export const STUDIO_SECTIONS = [
  { id: "logo", label: "Logo" },
  { id: "colors", label: "Colors" },
  { id: "looks", label: "Looks" },
  { id: "title", label: "Title" },
  { id: "layout", label: "Layout" },
  { id: "intro-outro", label: "Intro & outro" },
  { id: "music", label: "Music" },
  { id: "fonts", label: "Fonts" },
  { id: "voice", label: "Voice" },
  { id: "publishing", label: "Publishing" },
] as const;

export type StudioSectionId = (typeof STUDIO_SECTIONS)[number]["id"];

/** `?section=` values of the tabbed page that came before, and where each now lives. */
const LEGACY_SECTIONS: Record<string, StudioSectionId> = {
  identity: "logo",
  styles: "looks",
  assets: "logo",
  scenes: "intro-outro",
  audio: "music",
};

/** The section a `?section=` value names, old or new; null for none or an unknown one. */
export function studioSectionFromParam(value: string | null): StudioSectionId | null {
  if (!value) return null;
  if (STUDIO_SECTIONS.some((section) => section.id === value)) return value as StudioSectionId;
  return LEGACY_SECTIONS[value] ?? null;
}

export function studioSectionElementId(id: StudioSectionId): string {
  return `brand-${id}`;
}

/** What a section's done mark reads from the profile. */
export interface StudioProgressInput {
  hasLogo: boolean;
  /** The default look, when the brand has one. */
  defaultLook: { title: BrandTitle | null } | null;
  defaultIntroSceneTemplateId: string | null;
  defaultOutroSceneTemplateId: string | null;
  audio: readonly { kind: string }[];
  fonts: readonly unknown[];
  voice: { audience?: string; tone?: readonly string[]; preferredTerms?: readonly string[]; blockedTerms?: readonly string[]; hashtagGuidance?: string };
}

/**
 * Which sections have real content. Colors, Layout and Publishing always hold
 * a choice (a palette, the layouts AI can use, a publishing rule), so they
 * always count as done.
 */
export function studioSectionsDone(input: StudioProgressInput): Record<StudioSectionId, boolean> {
  const { voice } = input;
  return {
    logo: input.hasLogo,
    colors: true,
    looks: input.defaultLook !== null,
    title: input.defaultLook !== null && brandTitleOrDefault(input.defaultLook.title).enabled,
    layout: true,
    "intro-outro": Boolean(input.defaultIntroSceneTemplateId || input.defaultOutroSceneTemplateId),
    music: input.audio.some((track) => track.kind === "music"),
    fonts: input.fonts.length > 0,
    voice: Boolean(voice.audience?.trim() || voice.tone?.length || voice.preferredTerms?.length || voice.blockedTerms?.length || voice.hashtagGuidance?.trim()),
    publishing: true,
  };
}

const counted = (count: number, word: string) => `${count} ${count === 1 ? word : `${word}s`}`;

/**
 * One line of what a brand has set, from the same rules as the studio rail:
 * "Logo · 2 looks · Intro · Music". Colors, Layout and Publishing always
 * hold a choice, so they are left out.
 */
export function studioSetSummary(input: StudioProgressInput & { lookCount: number }): string {
  const done = studioSectionsDone(input);
  const intro = Boolean(input.defaultIntroSceneTemplateId);
  const outro = Boolean(input.defaultOutroSceneTemplateId);
  const parts = [
    done.logo && "Logo",
    input.lookCount > 0 && counted(input.lookCount, "look"),
    done.title && "Title",
    intro && outro ? "Intro & outro" : intro ? "Intro" : outro && "Outro",
    done.music && "Music",
    done.fonts && counted(input.fonts.length, "font"),
    done.voice && "Voice",
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : "Colors only";
}
