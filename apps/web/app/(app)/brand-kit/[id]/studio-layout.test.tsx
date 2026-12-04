import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { LAYOUT_KIND_LABELS, layoutKindsForAspect, type ClipAspectRatio } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { LAYOUT_LABEL_FONT_PX, LayoutThumb } from "@/app/_components/layout-art";
import { THUMB_WIDTH_PX } from "./studio-layout";

/** Geist Sans medium at 10px, measured in Chrome (widths scale linearly with the font size). */
const LABEL_WIDTH_AT_10PX: Record<string, number> = {
  Fill: 13.8,
  Fit: 12.1,
  Split: 21.6,
  Three: 26.1,
  Four: 21.3,
  ScreenShare: 60.3,
  Gameplay: 47,
};

describe("layout picker label fit", () => {
  test("every layout name fits its thumbnail's width in full", () => {
    for (const aspect of Object.keys(THUMB_WIDTH_PX) as ClipAspectRatio[]) {
      for (const kind of layoutKindsForAspect(aspect)) {
        const label = LAYOUT_KIND_LABELS[kind];
        const width = (LABEL_WIDTH_AT_10PX[label]! * LAYOUT_LABEL_FONT_PX) / 10;
        expect(width).toBeLessThanOrEqual(THUMB_WIDTH_PX[aspect]);
      }
    }
  });

  test("a thumbnail label never truncates", () => {
    const html = renderToStaticMarkup(
      <ChakraProvider value={system}>
        <LayoutThumb kind="screenshare" label="ScreenShare" selected={false} onToggle={() => undefined} />
      </ChakraProvider>,
    );
    expect(html).toContain(">ScreenShare<");
    expect(html).not.toContain("text-overflow");
  });
});
