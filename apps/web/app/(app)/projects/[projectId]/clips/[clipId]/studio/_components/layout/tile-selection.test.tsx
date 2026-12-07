import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import type { CompositionLayer } from "@narriflow/composition-plan";
import { system } from "@narriflow/ui/theme";
import { defaultStudioLayout } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import type { LayoutTrack } from "./layout-menu-model";

const noop = () => undefined;
mock.module("../studio-shell", () => ({
  useStudio: () => ({
    studioEdits: { layout: defaultStudioLayout() },
    setStudioEdits: () => ({ accepted: true }),
    isPlaying: false,
    togglePlay: noop,
  }),
}));

const { TileSelection } = await import("./tile-selection");

type SourceLayer = Extract<CompositionLayer, { kind: "source-video" }>;
const tile = (index: number, y: number): SourceLayer =>
  ({
    id: `layer:source:9:16:0:${index}`,
    kind: "source-video",
    sourceCrop: { x: 0, y: 0, width: 1080, height: 960 },
    destination: { x: 0, y, width: 1080, height: 960 },
    fit: "cover",
    opacity: 1,
    zIndex: 1 + index,
    tile: { index, subjectId: null, manualCrop: false },
  }) as SourceLayer;

const track: LayoutTrack = {
  aspect: "9:16",
  evidenceStatus: "available",
  seams: [],
  scenes: [{ id: "a", startSec: 0, endSec: 9, layout: { kind: "split", source: "ai", editId: null }, editRange: { startSec: 0, endSec: 9 } }],
};

const render = (props: Partial<Parameters<typeof TileSelection>[0]> = {}) =>
  renderToStaticMarkup(
    <ChakraProvider value={system}>
      <TileSelection
        layers={[tile(0, 0), tile(1, 960)]}
        canvas={{ width: 1080, height: 1920 }}
        track={track}
        timeSec={1}
        sourceDims={{ width: 1920, height: 1080 }}
        sourceTimeSec={1}
        videoUrl="https://example.com/v.mp4"
        enabled
        {...props}
      />
    </ChakraProvider>,
  );

describe("TileSelection", () => {
  test("draws one hit box per tile on the plan's destination, with no chrome until a tile is picked", () => {
    const markup = render();
    expect([...markup.matchAll(/data-layout-tile="(\d)"/g)].map((match) => match[1])).toEqual(["0", "1"]);
    expect(markup).toContain("top:50%");
    expect(markup).not.toContain("Crop this tile");
  });

  test("renders nothing while B-roll or an inserted scene covers the tiles, or before a track exists", () => {
    expect(render({ enabled: false })).not.toContain("data-layout-tile");
    expect(render({ track: null })).not.toContain("data-layout-tile");
    expect(render({ layers: [] })).not.toContain("data-layout-tile");
  });
});
