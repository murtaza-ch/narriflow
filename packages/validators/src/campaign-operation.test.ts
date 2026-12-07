import { describe, expect, test } from "bun:test";

import {
  campaignOperationActionSchema,
  previewCampaignEditorActionSchema,
} from "./campaign-operation";

const clipId = "10000000-0000-4000-8000-000000000001";

describe("selection-scoped campaign operation schemas", () => {
  test("registers style in the durable action vocabulary and no longer motion", () => {
    expect(campaignOperationActionSchema.parse("apply_style")).toBe(
      "apply_style",
    );
    expect(campaignOperationActionSchema.safeParse("apply_motion").success).toBe(false);
  });

  test("rejects motion through the shared editor-action preflight contract", () => {
    expect(
      previewCampaignEditorActionSchema.safeParse({
        action: "apply_motion",
        input: {
          change: {
            scope: "clip_transition",
            transition: { type: "fade", durationSec: 0.35 },
          },
          clips: [{ clipId, expectedEditorRevision: 7 }],
        },
      }).success,
    ).toBe(false);
  });
});
