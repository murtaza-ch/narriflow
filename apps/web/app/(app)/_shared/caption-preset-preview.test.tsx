import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { getCaptionPresetById } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { ClassicSample, sceneSampleFitTimes, sceneStageFit } from "./caption-preset-preview";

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

describe("the Customize preview's scene fit", () => {
  /** Where a canvas point lands in the stage. */
  const place = (fit: { x: number; y: number; k: number }, scale: number, px: number, py: number) => ({ x: fit.x + fit.k * px * scale, y: fit.y + fit.k * py * scale });

  test("centres an off-anchor box without growing it", () => {
    const fit = sceneStageFit({ x1: 40, y1: 400, x2: 140, y2: 440 }, 0.5, 320, 120);
    expect(fit.k).toBe(1);
    expect(place(fit, 0.5, 90, 420)).toEqual({ x: 160, y: 60 });
  });

  test("shrinks a tall or wide box to the stage less its inset, centred", () => {
    const tall = sceneStageFit({ x1: 200, y1: 100, x2: 300, y2: 500 }, 0.5, 320, 120);
    expect(tall.k).toBeCloseTo(104 / 200, 9);
    expect(place(tall, 0.5, 200, 100).y).toBeCloseTo(8, 9);
    expect(place(tall, 0.5, 300, 500).y).toBeCloseTo(112, 9);
    const wide = sceneStageFit({ x1: 0, y1: 0, x2: 1000, y2: 10 }, 0.5, 320, 120);
    expect(place(wide, 0.5, 0, 0).x).toBeCloseTo(8, 9);
    expect(place(wide, 0.5, 1000, 0).x).toBeCloseTo(312, 9);
  });

  test("samples each cue once all its words are spoken", () => {
    const word = (startMs: number, endMs: number) => ({ text: "a", startMs, endMs, role: "body" as const, key: null });
    const cue = (index: number, startMs: number, endMs: number, words: ReturnType<typeof word>[]) => ({ index, startMs, endMs, speaker: null, language: "en", words });
    expect(sceneSampleFitTimes([cue(0, 0, 900, [word(0, 300), word(300, 800)]), cue(1, 900, 1500, [word(900, 900)])])).toEqual([799, 900]);
  });
});
