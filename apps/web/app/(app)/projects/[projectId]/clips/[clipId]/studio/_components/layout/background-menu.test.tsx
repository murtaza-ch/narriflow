import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_BACKGROUND_LOOK, defaultStudioBackground } from "@narriflow/validators";
import type { LayoutTrack } from "./layout-menu-model";

const noop = () => undefined;
mock.module("../studio-shell", () => ({
  useStudio: () => ({
    studioEdits: { background: defaultStudioBackground() },
    setStudioEdits: () => ({ accepted: true }),
    endCoalesce: noop,
  }),
}));

const { BackgroundMenu, BackgroundPanel } = await import("./background-menu");

const track: LayoutTrack = {
  aspect: "9:16",
  evidenceStatus: "available",
  seams: [],
  scenes: [{ id: "a", startSec: 0, endSec: 4, layout: { kind: "split", source: "ai", editId: null, range: { startSec: 0, endSec: 4 } }, editRange: { startSec: 0, endSec: 4 } }],
};
/** The markup without the emotion style tags, so a text assertion reads the DOM only. */
const render = (node: React.ReactNode) =>
  renderToStaticMarkup(<ChakraProvider value={system}>{node}</ChakraProvider>).replace(/<style[\s\S]*?<\/style>/g, "");

describe("BackgroundMenu trigger", () => {
  test("renders the Background pill", () => {
    const markup = render(<BackgroundMenu track={track} timeSec={1} />);
    expect(markup).toContain("data-background-trigger");
    expect(markup).toContain("Background");
  });

  test("renders before the first plan", () => {
    expect(render(<BackgroundMenu track={null} timeSec={0} />)).toContain("data-background-trigger");
  });
});

describe("BackgroundPanel", () => {
  const panel = (props: Partial<React.ComponentProps<typeof BackgroundPanel>> = {}) =>
    render(
      <BackgroundPanel
        look={DEFAULT_BACKGROUND_LOOK}
        imageUrl={null}
        editable
        canApply={false}
        canReset={false}
        onLook={noop}
        onImageUrl={noop}
        onEnd={noop}
        onApply={noop}
        onReset={noop}
        {...props}
      />,
    );
  const button = (markup: string, attribute: string) => markup.match(new RegExp(`<button[^>]*${attribute}[^>]*>`))?.[0] ?? "";
  const isDisabled = (tag: string) => /\sdisabled(=|\s|>)/.test(tag);

  test("holds the OpusClip rows in order with both buttons, and no helper text or slider values", () => {
    const markup = panel();
    const order = ["Background style", "Blur", "Amount", "Adjust settings", "Corner", "Padding", "Apply to all same layout", "Reset all same layout"].map((text) =>
      markup.indexOf(text),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // The words the panel shows: no sentence, no small Reset, and no number beside a slider.
    const words = markup.replace(/<[^>]*>/g, "|").split("|").map((text) => text.trim()).filter(Boolean);
    expect(words).toEqual([
      "Background style",
      "Blur",
      "Amount",
      "Adjust settings",
      "Corner",
      "Padding",
      "Apply to all same layout",
      "Reset all same layout",
    ]);
  });

  test("both buttons are always present and follow canApply and canReset", () => {
    const off = panel();
    expect(isDisabled(button(off, "data-background-apply"))).toBe(true);
    expect(isDisabled(button(off, "data-background-reset"))).toBe(true);
    const on = panel({ canApply: true, canReset: true });
    expect(isDisabled(button(on, "data-background-apply"))).toBe(false);
    expect(isDisabled(button(on, "data-background-reset"))).toBe(false);
    const resetOnly = panel({ canReset: true });
    expect(isDisabled(button(resetOnly, "data-background-apply"))).toBe(true);
    expect(isDisabled(button(resetOnly, "data-background-reset"))).toBe(false);
  });

  test("shows the style's own row: Amount for Blur, Select color for Color, a URL for Image, nothing for None", () => {
    expect(panel()).toContain("Amount");
    const color = panel({ look: { ...DEFAULT_BACKGROUND_LOOK, style: "color", color: "#112233" } });
    expect(color).toContain(">Select color<");
    expect(color).not.toContain("Amount");
    expect(panel({ look: { ...DEFAULT_BACKGROUND_LOOK, style: "image" }, imageUrl: null })).toContain("Background image URL");
    const none = panel({ look: { ...DEFAULT_BACKGROUND_LOOK, style: "none" } });
    expect(none).not.toContain("Amount");
    expect(none).not.toContain("Background image URL");
  });

  test("controls are disabled with no editable scene, with no explanation text", () => {
    const markup = panel({ editable: false });
    expect(markup).toContain('aria-disabled="true"');
    expect(markup).toContain("data-disabled");
    expect(markup).not.toContain("Move the playhead");
  });
});
