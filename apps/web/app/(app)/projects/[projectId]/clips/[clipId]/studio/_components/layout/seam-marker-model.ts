import type { CompositionSeam } from "@narriflow/composition-plan";
import { formatSeconds, SEAM_REFUSAL_COPY, TRANSITION_LABELS } from "../transition-commands";

/**
 * How the layout lane draws one seam (decisions.md D12, D14.7). A blocked seam outranks an ineligible one: it names what
 * blocks it. A seam whose record is `none`, or that Auto leaves empty, is `empty` like any other open cut.
 */
export type SeamMarkerState =
  /** A stored transition. */
  | "manual"
  /** A transition Auto transitions filled. */
  | "auto"
  /** Can take a transition and has none: nothing at rest, "+ Add transition" on hover. */
  | "empty"
  /** B-roll covers it or a Scene Block sits on it: a muted marker with the reason. */
  | "blocked"
  /** A side is under 1 s: a faint tick with no hover affordance. */
  | "ineligible";

export function seamMarkerState(seam: Pick<CompositionSeam, "eligible" | "blockedBy" | "transition">): SeamMarkerState {
  if (seam.blockedBy) return "blocked";
  if (!seam.eligible) return "ineligible";
  return seam.transition ? seam.transition.source : "empty";
}

/** The marker's tooltip and accessible name. */
export function seamMarkerLabel(seam: Pick<CompositionSeam, "eligible" | "blockedBy" | "transition">): string {
  const state = seamMarkerState(seam);
  switch (state) {
    case "manual":
    case "auto": {
      const { transition } = seam;
      return `${transition ? TRANSITION_LABELS[transition.type] : "Transition"}, ${formatSeconds(transition?.durationSec ?? 0)}${state === "auto" ? " (auto)" : ""}`;
    }
    case "empty":
      return "Add transition";
    case "blocked":
      return SEAM_REFUSAL_COPY[seam.blockedBy ?? "scene_block"];
    case "ineligible":
      return SEAM_REFUSAL_COPY.ineligible;
  }
}

/** Whether pointing at the marker offers "+ Add transition": only an open cut with nothing on it. */
export const seamMarkerOffersAdd = (state: SeamMarkerState): boolean => state === "empty";

/** Selected is the studio accent, never gold; a transition is bright, an Auto one lighter, a blocked seam muted. */
export function seamMarkerColor(state: SeamMarkerState, selected: boolean): string {
  if (selected) return "studio.accent";
  switch (state) {
    case "manual":
      return "studio.fg";
    case "auto":
      return "studio.fgMuted";
    case "empty":
    case "blocked":
      return "studio.fgSubtle";
    case "ineligible":
      return "studio.borderStrong";
  }
}
