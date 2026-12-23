import { expect, test } from "bun:test";
import { everyLayer, plainClip } from "./editor-package.fixtures";
import { howToOpenText } from "./how-to-open";

const madeAt = new Date("2026-12-23T09:15:30Z");

test("the note opens in Notepad and names the timeline file", () => {
  const text = howToOpenText(everyLayer().manifest, { subtitles: true, madeAt });
  expect(text.startsWith("\ufeffEvery layer\r\n")).toBe(true);
  expect(text.replaceAll("\r\n", "")).not.toContain("\n");
  expect(text).toContain("2026-12-23 09:15 UTC");
  expect(text).toContain('"Open in Premiere.xml"');
  expect(text).toContain("The text is in captions.srt.");
  // Premiere's own default draws shadows lighter than the video.
  expect(text).toContain('turn off "Composite in Linear Color"');
  // Only what was tested is promised.
  expect(text).not.toMatch(/Resolve|Final Cut/);
});

test("the note speaks of captions only when the package has them", () => {
  const { manifest } = plainClip();
  expect(howToOpenText(manifest, { subtitles: false, madeAt })).not.toContain("captions.srt");
  expect(howToOpenText(manifest, { subtitles: true, madeAt })).toContain("The spoken words are in captions.srt.");
});
