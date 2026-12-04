import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultStudioBackground } from "@narriflow/validators";
import type { LayoutTrack } from "./layout-menu-model";

const noop = () => undefined;
mock.module("../studio-shell", () => ({
  useStudio: () => ({
    studioEdits: { background: defaultStudioBackground() },
    setStudioEdits: () => ({ accepted: true }),
    endCoalesce: noop,
  }),
}));

const { BackgroundMenu } = await import("./background-menu");

const track: LayoutTrack = {
  aspect: "9:16",
  evidenceStatus: "available",
  scenes: [{ id: "a", startSec: 0, endSec: 4, layout: { kind: "split", source: "ai", editId: null }, editRange: { startSec: 0, endSec: 4 } }],
};
const render = (node: React.ReactNode) => renderToStaticMarkup(<ChakraProvider value={system}>{node}</ChakraProvider>);

describe("BackgroundMenu trigger", () => {
  test("renders the Background pill", () => {
    const markup = render(<BackgroundMenu track={track} timeSec={1} backgroundVisible />);
    expect(markup).toContain("data-background-trigger");
    expect(markup).toContain("Background");
  });

  test("renders before the first plan", () => {
    expect(render(<BackgroundMenu track={null} timeSec={0} backgroundVisible={false} />)).toContain("data-background-trigger");
  });
});
