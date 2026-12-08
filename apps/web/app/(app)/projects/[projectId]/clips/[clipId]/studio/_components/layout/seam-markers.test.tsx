import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import type { CompositionSeam } from "@narriflow/composition-plan";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import type { LayoutTrack } from "./layout-menu-model";

const noop = () => undefined;
let track: LayoutTrack | null = null;
let selected: number | null = null;
mock.module("../studio-shell", () => ({
  useStudio: () => ({
    layoutTrack: track,
    seekTo: noop,
    selectSeam: noop,
    openTool: noop,
    selectedSeamSourceMs: selected,
    playbackClock: { getSnapshot: () => 0, getServerSnapshot: () => 0, subscribe: () => noop },
  }),
}));

const { LayoutLane, LAYOUT_LANE_HEIGHT, hasLayoutLane, layoutLaneLabel } = await import("./layout-lane");
const { seamMarkerColor, seamMarkerLabel, seamMarkerOffersAdd, seamMarkerState } = await import("./seam-marker-model");

const render = (node: React.ReactNode) => renderToStaticMarkup(<ChakraProvider value={system}>{node}</ChakraProvider>);

function seam(sec: number, extra: Partial<CompositionSeam> = {}): CompositionSeam {
  return {
    sourceMs: sec * 1000,
    editedSec: sec,
    compositionSec: sec,
    kind: "cut",
    leftSec: 5,
    rightSec: 5,
    eligible: true,
    blockedBy: null,
    maxDurationSec: 2.5,
    record: null,
    transition: null,
    ...extra,
  };
}

const manual = seam(10, { record: { sourceMs: 10_000, type: "flash-black", durationSec: 0.5 }, transition: { type: "flash-black", durationSec: 0.5, source: "manual" } });
const auto = seam(20, { transition: { type: "blur", durationSec: 0.5, source: "auto" } });
const empty = seam(30);
const blocked = seam(40, { blockedBy: "broll" });
const sceneBlock = seam(45, { blockedBy: "scene_block" });
const ineligible = seam(50, { eligible: false });

function trackOf(seams: CompositionSeam[], withLayout = true): LayoutTrack {
  return {
    aspect: "9:16",
    evidenceStatus: "available",
    seams,
    scenes: withLayout
      ? [{ id: "a", startSec: 0, endSec: 60, layout: { kind: "fill", source: "ai", editId: null, range: { startSec: 0, endSec: 60 } }, editRange: { startSec: 0, endSec: 60 } }]
      : [{ id: "a", startSec: 0, endSec: 60, layout: null, editRange: null }],
  };
}

/** The opening tag of the marker for the seam at `sec`. */
function markerTag(markup: string, sec: number): string {
  const tags = markup.match(/<button[^>]*data-seam-marker[^>]*>/g) ?? [];
  return tags.find((tag) => tag.includes(`left:${sec * 10 - (tag.includes('data-seam-state="ineligible"') ? 4 : 7)}px`)) ?? "";
}

describe("the seam marker's state", () => {
  test("follows the plan's seam: manual, auto, empty, blocked, ineligible", () => {
    expect(seamMarkerState(manual)).toBe("manual");
    expect(seamMarkerState(auto)).toBe("auto");
    expect(seamMarkerState(empty)).toBe("empty");
    expect(seamMarkerState(blocked)).toBe("blocked");
    expect(seamMarkerState(ineligible)).toBe("ineligible");
    // Blocked outranks ineligible: it says what blocks the seam.
    expect(seamMarkerState(seam(1, { eligible: false, blockedBy: "scene_block" }))).toBe("blocked");
    // A `none` record (an opt-out) is an open cut like any other.
    expect(seamMarkerState(seam(1, { record: { sourceMs: 1000, type: "none", durationSec: 0.5 } }))).toBe("empty");
  });

  test("only an empty seam offers + Add transition", () => {
    for (const candidate of [manual, auto, blocked, ineligible]) expect(seamMarkerOffersAdd(seamMarkerState(candidate))).toBe(false);
    expect(seamMarkerOffersAdd(seamMarkerState(empty))).toBe(true);
  });

  test("tooltips name the effect, or why the seam can't take one", () => {
    expect(seamMarkerLabel(manual)).toBe("Flash black, 0.5s");
    expect(seamMarkerLabel(auto)).toBe("Blur, 0.5s (auto)");
    expect(seamMarkerLabel(blocked)).toBe("Covered by B-roll");
    expect(seamMarkerLabel(sceneBlock)).toBe("Scene block here");
    expect(seamMarkerLabel(ineligible)).toBe("Needs 1 s of video on each side");
  });
});

describe("the layout lane's seam markers", () => {
  test("draws one marker per seam at its composition time, in each state", () => {
    track = trackOf([manual, auto, empty, blocked, ineligible]);
    selected = null;
    const markup = render(<LayoutLane left={40} top={24} width={900} pxPerSec={10} />);
    const states = [...markup.matchAll(/data-seam-state="(\w+)"/g)].map((match) => match[1]);
    expect(states).toEqual(["manual", "auto", "empty", "blocked", "ineligible"]);
    expect(markerTag(markup, 10)).toContain('data-seam-state="manual"');
    expect(markerTag(markup, 50)).toContain('data-seam-state="ineligible"');
  });

  test("the add button exists only on the empty marker: one affordance, no text chip, no native title, nothing drawn at rest", () => {
    track = trackOf([manual, auto, empty, blocked, ineligible]);
    selected = null;
    const markup = render(<LayoutLane left={40} top={24} width={900} pxPerSec={10} />);
    // One add button, whose accessible name is the only "Add transition" text; the old CSS chip's copy is gone.
    expect(markup.match(/data-seam-add=""/g)).toHaveLength(1);
    expect(markup).not.toContain("+ Add transition");
    expect(markup.match(/Add transition/g)).toHaveLength(1);
    expect(markup).not.toContain('title="Add transition');
    const emptyMarker = markup.slice(markup.indexOf('data-seam-state="empty"'), markup.indexOf('data-seam-state="blocked"'));
    expect(emptyMarker).toContain('data-seam-add=""');
    expect(emptyMarker).toContain("display:none");
    // The add button is the transition icon outlined (two unfilled triangles); a filled bow-tie means a transition is set.
    const addButton = emptyMarker.slice(emptyMarker.indexOf('data-seam-add=""'));
    expect(addButton).toContain('d="M3 5 L12 12 L3 19 Z" fill="none"');
    expect(emptyMarker).not.toContain("fill=\"currentColor\"");
    const otherMarkers = markup.replace(emptyMarker, "");
    expect(otherMarkers).not.toContain('data-seam-add=""');
  });

  test("the add button sits inside the lane's own height, centred on the cut", () => {
    track = trackOf([empty]);
    selected = null;
    const markup = render(<LayoutLane left={40} top={24} width={900} pxPerSec={10} />);
    expect(markerTag(markup, 30)).toContain("left:293px");
    expect(markup).toContain("translate(-50%, -50%)");
    expect(LAYOUT_LANE_HEIGHT).toBeGreaterThanOrEqual(14);
  });

  test("the bow-tie marks a transition: manual and auto seams have it; empty and ineligible ones do not", () => {
    const bowTies = (seams: CompositionSeam[]) => {
      track = trackOf(seams);
      selected = null;
      return (render(<LayoutLane left={40} top={24} width={900} pxPerSec={10} />).match(/fill="currentColor"/g) ?? []).length;
    };
    // The bow-tie is two filled triangles.
    expect(bowTies([manual])).toBe(2);
    expect(bowTies([auto])).toBe(2);
    expect(bowTies([empty])).toBe(0);
    expect(bowTies([ineligible])).toBe(0);
    track = trackOf([empty, ineligible, manual]);
    expect(render(<LayoutLane left={40} top={24} width={900} pxPerSec={10} />)).not.toContain("data-seam-line");
  });

  test("the blocked marker's tooltip is the reason; the ineligible tick has no hover affordance", () => {
    track = trackOf([blocked, sceneBlock, ineligible]);
    const markup = render(<LayoutLane left={40} top={24} width={900} pxPerSec={10} />);
    expect(markup).toContain('title="Covered by B-roll"');
    expect(markup).toContain('title="Scene block here"');
    expect(markup).not.toContain("Add transition");
  });

  test("the selected marker is marked and uses the accent, never the upgrade gold", () => {
    track = trackOf([manual, empty]);
    selected = 30_000;
    const markup = render(<LayoutLane left={40} top={24} width={900} pxPerSec={10} />);
    expect(markerTag(markup, 30)).toContain("data-seam-selected");
    expect(markerTag(markup, 10)).not.toContain("data-seam-selected");
    for (const state of ["manual", "auto", "empty", "blocked", "ineligible"] as const) expect(seamMarkerColor(state, true)).toBe("studio.accent");
    expect(seamMarkerColor("manual", false)).toBe("studio.fg");
    expect(seamMarkerColor("auto", false)).toBe("studio.fgMuted");
    selected = null;
  });

  test("a selected seam with no transition is a thin accent line, never a bow-tie", () => {
    track = trackOf([empty]);
    selected = 30_000;
    const markup = render(<LayoutLane left={40} top={24} width={900} pxPerSec={10} />);
    expect(markup).toContain("data-seam-selected");
    // The line is a box, not an icon: the only svg is the hidden hover add button (outlined), never the filled bow-tie.
    expect(markup.match(/data-seam-line=""/g)).toHaveLength(1);
    expect(markup).not.toContain('fill="currentColor"');
    expect(markup).not.toContain('fill="none" stroke="currentColor" stroke-width="1.75"');
    selected = null;
  });

  test("a selected seam found by its record key (a drifted record) is still the selected one", () => {
    const drifted = seam(10, { record: { sourceMs: 10_010, type: "wink", durationSec: 0.5 }, transition: { type: "wink", durationSec: 0.5, source: "manual" } });
    track = trackOf([drifted]);
    selected = 10_010;
    const markup = render(<LayoutLane left={40} top={24} width={900} pxPerSec={10} />);
    expect(markup).toContain("data-seam-selected");
    selected = null;
  });

  test("the lane shows for a clip with cuts and no layouts, and not for one with neither", () => {
    expect(hasLayoutLane(trackOf([empty], false))).toBe(true);
    expect(layoutLaneLabel(trackOf([empty], false))).toBe("Cuts");
    expect(layoutLaneLabel(trackOf([empty]))).toBe("Layout");
    expect(hasLayoutLane(trackOf([], false))).toBe(false);
    track = trackOf([empty], false);
    const markup = render(<LayoutLane left={40} top={24} width={900} pxPerSec={10} />);
    expect(markup).toContain('data-seam-state="empty"');
    expect(markup).not.toContain("data-layout-kind");
  });
});
