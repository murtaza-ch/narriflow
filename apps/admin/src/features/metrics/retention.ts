/** Sections of `platform-metrics.ts` that a figure on screen depends on. */
export const MARGIN_SECTIONS = ["cost", "costAttribution", "margin"] as const;

export const PARTIAL_WHY = "Old job records are deleted, and Free projects go after 72 hours, so this period is not complete.";

interface Periods {
  current: { incomplete: readonly string[] };
  previous: { incomplete: readonly string[] };
}

/** A change between two windows means nothing when either one is partly past retention. */
export function isPartial({ current, previous }: Periods, ...sections: string[]): boolean {
  return sections.some((section) => current.incomplete.includes(section) || previous.incomplete.includes(section));
}
