import { expect, test } from "bun:test";
import { isYoutubeStandInFrame } from "./youtube";

test("only YouTube's own 120-pixel answer is a stand-in frame", () => {
  expect(isYoutubeStandInFrame({ currentSrc: "https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg", naturalWidth: 120 })).toBe(true);
  expect(isYoutubeStandInFrame({ currentSrc: "https://i.ytimg.com/vi/aaaaaaaaaaa/hqdefault.jpg", naturalWidth: 480 })).toBe(false);
  // An optimised candidate reports a density-corrected width: a real 480 px frame chosen at 1080w on a 4x screen reads 114.
  expect(
    isYoutubeStandInFrame({
      currentSrc: "http://localhost:3000/_next/image?url=https%3A%2F%2Fi.ytimg.com%2Fvi%2Faaaaaaaaaaa%2Fhqdefault.jpg&w=1080&q=75",
      naturalWidth: 114,
    }),
  ).toBe(false);
  expect(isYoutubeStandInFrame({ currentSrc: "", naturalWidth: 0 })).toBe(false);
});
