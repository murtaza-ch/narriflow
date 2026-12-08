import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import type { CompositionSeam } from "@narriflow/composition-plan";
import { system } from "@narriflow/ui/theme";
import { defaultStudioTransitions, type StudioTransitions } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import type { LayoutTrack } from "../layout/layout-menu-model";

const noop = () => undefined;
let fields: Record<string, unknown> = {};
mock.module("../studio-shell", () => ({ useStudio: () => fields }));

const { TransitionsPanel } = await import("./transitions-panel");
const { showTransitionsPanelTab } = await import("../transitions-panel-tab");
const { studioUpgradePrompts } = await import("../studio-upgrade");

const render = (node: React.ReactNode) => renderToStaticMarkup(<ChakraProvider value={system}>{node}</ChakraProvider>);

function seam(sec: number, extra: Partial<CompositionSeam> = {}): CompositionSeam {
  return {
    sourceMs: sec * 1000,
    editedSec: sec,
    compositionSec: sec,
    kind: "cut",
    leftSec: 10,
    rightSec: 10,
    eligible: true,
    blockedBy: null,
    maxDurationSec: 5,
    record: null,
    transition: null,
    ...extra,
  };
}

const withBlur = seam(10, { record: { sourceMs: 10_000, type: "blur", durationSec: 0.5 }, transition: { type: "blur", durationSec: 0.5, source: "manual" } });

function panelFields(options: {
  can: boolean;
  seams?: CompositionSeam[];
  selected?: number | null;
  transitions?: StudioTransitions;
}) {
  const seams = options.seams ?? [withBlur, seam(30)];
  const track: LayoutTrack = { aspect: "9:16", evidenceStatus: "available", scenes: [], seams };
  return {
    layoutTrack: track,
    studioEdits: { transitions: options.transitions ?? defaultStudioTransitions() },
    setStudioEdits: () => ({ accepted: true }),
    getEditorDocument: () => ({ studioEdits: { transitions: options.transitions ?? defaultStudioTransitions() } }),
    playbackClock: { getSnapshot: () => 0, getServerSnapshot: () => 0, subscribe: () => noop },
    selectedSeamSourceMs: options.selected ?? null,
    selectSeam: noop,
    endCoalesce: noop,
    clipInfo: { canUseTransitions: options.can },
    upgradePrompts: studioUpgradePrompts(options.can ? "creator" : "free", null),
  };
}

describe("the Transitions tool's Transition tab", () => {
  test("lists None and the eleven shipped effects, and no deferred one", () => {
    showTransitionsPanelTab("transition");
    fields = panelFields({ can: true });
    const markup = render(<TransitionsPanel />);
    const tiles = [...markup.matchAll(/data-transition-tile="([\w-]+)"/g)].map((match) => match[1]);
    expect(tiles).toEqual(["none", "flash-black", "flash-white", "slide-left", "slide-right", "slide-up", "slide-down", "push-in", "stretch", "wink", "blur", "light"]);
    expect(markup).toContain(">Transition<");
    expect(markup).toContain(">Animation<");
  });

  test("a plan with transitions shows no upgrade affordance", () => {
    fields = panelFields({ can: true, selected: 10_000 });
    const markup = render(<TransitionsPanel />);
    expect(markup).not.toContain("(needs ");
    expect(markup).not.toContain('aria-haspopup="dialog"');
  });

  test("without the feature the tiles, Auto transitions, Apply to all and the duration show the gold gem", () => {
    fields = panelFields({ can: false, selected: 10_000 });
    const markup = render(<TransitionsPanel />);
    // 11 effect tiles (None is never gated), the Auto label, the Duration label and Apply to all.
    expect(markup.match(/\(needs Creator\)/g)).toHaveLength(11 + 3);
    expect(markup.match(/aria-haspopup="dialog"/g)).toHaveLength(11);
    expect(markup).not.toContain('data-transition-tile="none"' + ' aria-haspopup');
  });

  test("removal stays reachable without the feature", () => {
    fields = panelFields({ can: false, transitions: { auto: { enabled: true, type: "blur" }, seams: [{ sourceMs: 10_000, type: "blur", durationSec: 0.5 }] } });
    const markup = render(<TransitionsPanel />);
    expect(markup).toContain("Remove all transitions");
    // Auto on: the style menu and a checked switch are there to turn it off.
    expect(markup).toContain('aria-checked="true"');
  });

  test("Remove all shows only while something is stored", () => {
    fields = panelFields({ can: true });
    expect(render(<TransitionsPanel />)).not.toContain("Remove all transitions");
  });

  test("the readout says which cut is targeted, or why it can't take one", () => {
    const readout = (seams: CompositionSeam[], selected: number | null) => {
      fields = panelFields({ can: true, seams, selected });
      return render(<TransitionsPanel />).match(/data-seam-readout.*?<p class="[^"]*">([^<]*)</s)?.[1];
    };
    // Nothing selected: no readout at all (a pick still lands on the nearest cut, silently).
    expect(readout([seam(10), seam(30)], null)).toBeUndefined();
    expect(readout([seam(10)], 10_000)).toBe("Cut at 0:10");
    expect(readout([seam(10, { eligible: false })], 10_000)).toBe("Needs 1 s of video on each side");
    expect(readout([seam(10, { blockedBy: "broll" })], 10_000)).toBe("Covered by B-roll");
    expect(readout([seam(10, { blockedBy: "scene_block" })], 10_000)).toBe("Scene block here");
    expect(readout([], null)).toBe("No cuts to transition yet");
  });

  test("the duration slider shows for a seam with an effect, in seconds, and not for one without", () => {
    fields = panelFields({ can: true, selected: 10_000 });
    const withEffect = render(<TransitionsPanel />);
    expect(withEffect).toContain("Duration");
    expect(withEffect).toContain("0.5s");
    fields = panelFields({ can: true, selected: 30_000 });
    expect(render(<TransitionsPanel />)).not.toContain("Duration");
  });
});
