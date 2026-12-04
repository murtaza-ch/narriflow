import { describe, expect, test } from "bun:test";
import { buildClipCutPlan } from "./cut-plan";
import { remapMultiFaceSamplesForCutPlan, type MultiFaceSample } from "./two-up";

function face(cx: number, cy = 0.3, w = 0.1, h = 0.2, score = 0.9) {
  return { cx, cy, w, h, score };
}

describe("remapMultiFaceSamplesForCutPlan", () => {
  // 30s clip window [0,30), one mid-clip deletion [10,15) -> kept segments
  // [0,10) and [15,30), 25s edited duration.
  const window = { startSec: 0, endSec: 30 };
  const cutPlan = buildClipCutPlan([{ startSec: 10, endSec: 15 }], window);
  const clipStartSec = 0;

  test("is a passthrough (same array) when the clip is uncut", () => {
    const uncutPlan = buildClipCutPlan([], window);
    const samples: MultiFaceSample[] = [{ t: 0, faces: [face(0.5)] }, { t: 12, faces: [] }];
    expect(remapMultiFaceSamplesForCutPlan(samples, uncutPlan, clipStartSec)).toEqual(samples);
  });

  test("drops a sample inside the cut and remaps a kept sample onto the edited timeline", () => {
    // t=4 (before the cut) stays at edited 4; t=20 (after the cut, source 20)
    // -> edited 10 + (20-15) = 15; t=12 falls inside the deleted [10,15) and
    // is dropped entirely.
    const out = remapMultiFaceSamplesForCutPlan(
      [
        { t: 4, faces: [face(0.3)] },
        { t: 12, faces: [face(0.9)] },
        { t: 20, faces: [face(0.6)], content: { edge: 0.4, text: 0.1 } },
      ],
      cutPlan,
      clipStartSec,
    );
    expect(out).toEqual([
      { t: 4, faces: [face(0.3)] },
      { t: 15, faces: [face(0.6)], content: { edge: 0.4, text: 0.1 } },
    ]);
  });

  test("returns samples sorted by edited-timeline t even if the raw list wasn't", () => {
    const out = remapMultiFaceSamplesForCutPlan(
      [
        { t: 20, faces: [face(0.6)] }, // -> edited 15
        { t: 4, faces: [face(0.3)] }, // -> edited 4
      ],
      cutPlan,
      clipStartSec,
    );
    expect(out.map((s) => s.t)).toEqual([4, 15]);
  });
});

