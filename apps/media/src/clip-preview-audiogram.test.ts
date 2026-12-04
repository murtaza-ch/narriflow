import { expect, test } from "bun:test";
import { DEFAULT_CAPTION_PRESET } from "@narriflow/validators";
import { buildAudiogramPreviewArgs } from "./tasks/clip-preview";

const params = { sourcePath: "https://source.example/original", outputPath: "/work/preview.mp4", windowStartSec: 6, windowDurationSec: 18 };
const filter = (highlightColor?: string | null) => buildAudiogramPreviewArgs({ ...params, ...(highlightColor === undefined ? {} : { highlightColor }) }).find(arg => arg.includes("showwaves"))!;

test("the audiogram proxy bakes in the colour it is given, and the default preset's when it is given none", () => {
  expect(filter("#ff0000")).toContain("colors=0xff0000");
  expect(filter("#ff0000")).not.toBe(filter("#0000ff"));
  expect(filter(null)).toBe(filter(undefined));
  expect(filter(null)).toBe(filter(DEFAULT_CAPTION_PRESET.highlightColor));
});
