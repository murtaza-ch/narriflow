import { describe, expect, test } from "bun:test";
import { reelAt } from "./mode-cards";

describe("the AI clips reel", () => {
  test("starts and ends whole, without a caption, so the loop has no seam", () => {
    expect(reelAt(0)).toEqual({ cut: 0, caption: 0 });
    expect(reelAt(0.999).cut).toBeCloseTo(0, 5);
    expect(reelAt(0.999).caption).toBeCloseTo(0, 5);
  });

  test("holds three clips with their caption in the middle of the loop", () => {
    expect(reelAt(0.7)).toEqual({ cut: 1, caption: 1 });
  });

  test("moves without jumps", () => {
    let previous = reelAt(0);
    for (let i = 1; i <= 1000; i += 1) {
      const now = reelAt(i / 1000);
      expect(Math.abs(now.cut - previous.cut)).toBeLessThan(0.05);
      expect(Math.abs(now.caption - previous.caption)).toBeLessThan(0.1);
      previous = now;
    }
  });
});
