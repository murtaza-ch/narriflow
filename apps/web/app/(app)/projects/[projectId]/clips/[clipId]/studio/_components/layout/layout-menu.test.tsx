import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultStudioLayout } from "@narriflow/validators";
import type { LayoutTrack } from "./layout-menu-model";

const noop = () => undefined;
let track: LayoutTrack | null = null;
mock.module("../studio-shell", () => ({
  useStudio: () => ({
    layoutTrack: track,
    studioEdits: { layout: defaultStudioLayout() },
    setStudioEdits: () => ({ accepted: true }),
    latestHistoryStep: () => ({}),
    undoHistoryStep: noop,
    handleUndo: noop,
    seekTo: noop,
    playbackClock: { getSnapshot: () => 5, getServerSnapshot: () => 5, subscribe: () => noop },
  }),
}));

const { LayoutMenu } = await import("./layout-menu");
const { LayoutLane, hasLayoutLane } = await import("./layout-lane");

const portrait = (evidenceStatus: LayoutTrack["evidenceStatus"]): LayoutTrack => ({
  aspect: "9:16",
  evidenceStatus,
  seams: [],
  scenes: [
    { id: "a", startSec: 0, endSec: 4, layout: { kind: "fill", source: "ai", editId: null, range: { startSec: 0, endSec: 4 } }, editRange: { startSec: 0, endSec: 4 } },
    { id: "ins", startSec: 4, endSec: 4.5, layout: null, editRange: null },
    { id: "b", startSec: 4.5, endSec: 9, layout: { kind: "split", source: "manual", editId: "e", range: { startSec: 4, endSec: 8.5 } }, editRange: { startSec: 4, endSec: 8.5 } },
  ],
});

const render = (node: React.ReactNode) => renderToStaticMarkup(<ChakraProvider value={system}>{node}</ChakraProvider>);

describe("LayoutMenu trigger", () => {
  test("names the layout of the scene at the playhead", () => {
    const markup = render(<LayoutMenu track={portrait("available")} timeSec={5} />);
    expect(markup).toContain("Layout: Split");
    expect(markup).toContain('title="Change the layout for the selected scene"');
  });

  test("reads Analyzing while evidence is pending", () => {
    expect(render(<LayoutMenu track={portrait("pending")} timeSec={1} />)).toContain("Layout: Analyzing…");
  });

  test("renders nothing before the first plan", () => {
    expect(render(<LayoutMenu track={null} timeSec={0} />)).not.toContain("data-layout-trigger");
  });
});

describe("LayoutLane", () => {
  test("labels each source scene, skips inserted scenes, and lifts the scene under the playhead", () => {
    track = portrait("available");
    const markup = render(<LayoutLane left={40} top={24} width={900} pxPerSec={100} />);
    const labels = [...markup.matchAll(/data-layout-kind="(\w+)"/g)].map((match) => match[1]);
    expect(labels).toEqual(["fill", "split"]);
    expect(markup).toContain(">Fill<");
    expect(markup).toContain(">Split<");
    const split = markup.match(/<button[^>]*data-layout-kind="split"[^>]*>/)?.[0] ?? "";
    expect(split).toContain('aria-current="true"');
    expect(split).toContain("left:450px");
  });

  test("shows Analyzing labels while pending and hides without layout scenes", () => {
    track = portrait("pending");
    expect(render(<LayoutLane left={40} top={24} width={900} pxPerSec={100} />)).toContain("Analyzing…");
    expect(hasLayoutLane({ aspect: "9:16", evidenceStatus: "available", seams: [], scenes: [{ id: "x", startSec: 0, endSec: 2, layout: null, editRange: null }] })).toBe(false);
    expect(hasLayoutLane(null)).toBe(false);
  });
});
