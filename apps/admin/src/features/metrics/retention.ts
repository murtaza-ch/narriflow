/** What each section of `platform-metrics.ts` that can be partial is called on screen. */
const SECTION_NAMES: Readonly<Record<string, string>> = {
  generations: "generation success",
  renders: "render success",
  activeWorkspaces: "active workspaces",
  cost: "provider cost",
  costAttribution: "cost per workspace",
  margin: "margin",
  failures: "failure counts",
};

export const MARGIN_SECTIONS = ["cost", "costAttribution", "margin"] as const;

interface Periods {
  current: { incomplete: readonly string[] };
  previous: { incomplete: readonly string[] };
}

/** A change between two windows means nothing when either one is partly past retention. */
export function isPartial({ current, previous }: Periods, ...sections: string[]): boolean {
  return sections.some((section) => current.incomplete.includes(section) || previous.incomplete.includes(section));
}

/** The shown figures the two windows cannot see completely, for the notice. */
export function partialFigures({ current, previous }: Periods): string[] {
  const sections = new Set([...current.incomplete, ...previous.incomplete]);
  return [...sections].flatMap((section) => SECTION_NAMES[section] ?? []);
}
