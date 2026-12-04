import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { LAYOUT_KINDS as KINDS } from "@narriflow/validators";
import { FitCropThumb, LayoutArt, layoutArtTiles, LayoutThumb } from "./layout-art";

const render = (node: React.ReactNode) => renderToStaticMarkup(<ChakraProvider value={system}>{node}</ChakraProvider>);

describe("layout art", () => {
  test("each layout draws its tiles in tile order, inside the canvas", () => {
    const counts = Object.fromEntries(KINDS.map((kind) => [kind, layoutArtTiles(kind).length]));
    expect(counts).toEqual({ fill: 1, fit: 1, split: 2, three: 3, four: 4, screenshare: 2, gameplay: 2 });
    for (const kind of KINDS) {
      for (const tile of layoutArtTiles(kind)) {
        expect(tile.x).toBeGreaterThanOrEqual(0);
        expect(tile.y).toBeGreaterThanOrEqual(0);
        expect(tile.x + tile.width).toBeLessThanOrEqual(1 + 1e-9);
        expect(tile.y + tile.height).toBeLessThanOrEqual(1 + 1e-9);
      }
    }
  });

  test("tiles follow the layout geometry: speaker over screen, a 30% facecam over the game", () => {
    expect(layoutArtTiles("screenshare").map((tile) => [tile.y, tile.height, tile.content.kind])).toEqual([
      [0, 0.5, "person"],
      [0.5, 0.5, "screen"],
    ]);
    expect(layoutArtTiles("gameplay").map((tile) => [tile.y, tile.height, tile.content.kind])).toEqual([
      [0, 0.3, "person"],
      [0.3, 0.7, "game"],
    ]);
  });

  test("Fit is a full-width 16:9 band on a portrait canvas and leaves backdrop around it on a wide one", () => {
    const [portrait] = layoutArtTiles("fit", "9:16");
    expect(portrait!.width).toBe(1);
    expect(portrait!.height).toBeCloseTo((90 * 9) / 16 / 160);
    expect(portrait!.y).toBeCloseTo((1 - portrait!.height) / 2);
    const [wide] = layoutArtTiles("fit", "16:9");
    expect(wide!.width).toBeLessThan(1);
    expect(wide!.height).toBeLessThan(1);
  });

  test("Fit's crop ratio cuts its footage: taller bands at full width, then a centred square", () => {
    const heights = (["original", "4:3", "1:1"] as const).map((crop) => layoutArtTiles("fit", "9:16", crop)[0]!);
    expect(heights.map((tile) => tile.width)).toEqual([1, 1, 1]);
    expect(heights[1]!.height).toBeCloseTo(((90 * 3) / 4) / 160);
    expect(heights[2]!.height).toBeCloseTo(90 / 160);
    // On a wide canvas a 4:3 cut keeps its shape inside the backdrop.
    const [wide] = layoutArtTiles("fit", "16:9", "4:3");
    expect((wide!.width * 160) / (wide!.height * 90)).toBeCloseTo(4 / 3);
  });

  test("the art renders one tile group per tile", () => {
    for (const kind of KINDS) {
      const markup = render(<LayoutArt kind={kind} />);
      expect(markup.match(/data-tile=/g)).toHaveLength(layoutArtTiles(kind).length);
    }
  });

  test("a selected thumbnail shows the check and says it is pressed", () => {
    const on = render(<LayoutThumb kind="split" label="Split" selected onToggle={() => undefined} />);
    expect(on).toContain('aria-pressed="true"');
    expect(on).toContain("data-selected-check");
    expect(on).toContain(">Split<");
    const off = render(<LayoutThumb kind="split" label="Split" selected={false} onToggle={() => undefined} />);
    expect(off).toContain('aria-pressed="false"');
    expect(off).not.toContain("data-selected-check");
  });

  test("a crop ratio thumbnail is a radio that shows its check when chosen", () => {
    const on = render(<FitCropThumb crop="4:3" label="4:3" selected onSelect={() => undefined} />);
    expect(on).toContain('role="radio"');
    expect(on).toContain('aria-checked="true"');
    expect(on).toContain("data-selected-check");
    const off = render(<FitCropThumb crop="1:1" label="1:1" selected={false} onSelect={() => undefined} />);
    expect(off).toContain('aria-checked="false"');
    expect(off).not.toContain("data-selected-check");
  });
});
