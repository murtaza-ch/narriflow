import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { getCaptionPresetById } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { ClassicSample } from "./caption-preset-preview";

const words = [{ word: "make", durationMs: 300, isActive: true }];
const render = (preset: Parameters<typeof ClassicSample>[0]["preset"]) =>
  renderToStaticMarkup(
    <ChakraProvider value={system}>
      <ClassicSample preset={preset} captionTopPct={70} words={words} scale={0.3} frameWidth={320} cueIndex={0} reducedMotion />
    </ChakraProvider>,
  );

describe("a classic caption sample", () => {
  test("sits on the look's horizontal anchor, as export places it", () => {
    const preset = { ...getCaptionPresetById("bold-pop")!.preset, positionX: 80 };
    const html = render(preset);
    expect(html).toMatch(/left:80%/);
    expect(html).toMatch(/top:70%/);
  });

  test("is centred when the look has no anchor", () => {
    expect(render(getCaptionPresetById("bold-pop")!.preset)).toMatch(/left:50%/);
  });
});
