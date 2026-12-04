import { describe, expect, test } from "bun:test";
import { clipLayoutInFlight, clipLayoutInFlightWhere, type ClipLayoutInFlightReader } from "./clip-layout-in-flight";

const CLIP = "11111111-1111-4111-8111-111111111111";

describe("clipLayoutInFlightWhere", () => {
  test("is one clipId-led filter on queued or running work, with no time in it", () => {
    const where = clipLayoutInFlightWhere(CLIP);
    expect(where).toEqual({
      clipId: CLIP,
      status: { in: ["pending", "rendering"] },
      OR: [{ workflowRunId: null }, { workflowRun: { status: { in: ["queued", "running", "waiting"] } } }],
    });
    expect(JSON.stringify(where)).not.toMatch(/Date|At"|lt|gt/);
  });
});

describe("clipLayoutInFlight", () => {
  const reader = (row: { id: string } | null) => {
    const calls: unknown[] = [];
    const db: ClipLayoutInFlightReader = {
      clipRender: {
        findFirst: async (args) => {
          calls.push(args);
          return row;
        },
      },
    };
    return { db, calls };
  };

  test("true when a render of the clip is queued or running", async () => {
    const { db, calls } = reader({ id: "render" });
    expect(await clipLayoutInFlight(db, CLIP)).toBe(true);
    expect(calls).toEqual([{ where: clipLayoutInFlightWhere(CLIP), select: { id: true } }]);
  });

  test("false when nothing is queued or running", async () => {
    expect(await clipLayoutInFlight(reader(null).db, CLIP)).toBe(false);
  });
});
