import { describe, expect, test } from "bun:test";
import { estimateFlagAudience, type FeatureFlagSetting, flagBucket, isFeatureEnabled } from "./feature-flags";

const KEY = "web.announcements";
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const workspace = { id: ID, tier: "pro" as const };
const targeted: FeatureFlagSetting = { state: "targeted", tiers: [], workspaceIds: [], percentage: null };
const ids = Array.from({ length: 4000 }, (_, index) => `0f8fad5b-d9cb-469f-a165-${String(index).padStart(12, "0")}`);

describe("flagBucket", () => {
  // Pinned: a changed hash would move Workspaces in and out of running rollouts.
  test("never changes for a flag and a Workspace", () => {
    expect([flagBucket("a", "b"), flagBucket(KEY, ID), flagBucket("other.flag", ID)]).toEqual([44, 43, 51]);
  });

  test("spreads Workspaces evenly over 0 to 99", () => {
    const share = ids.filter((id) => flagBucket(KEY, id) < 25).length / ids.length;
    expect(share).toBeGreaterThan(0.22);
    expect(share).toBeLessThan(0.28);
    expect(ids.every((id) => flagBucket(KEY, id) >= 0 && flagBucket(KEY, id) < 100)).toBe(true);
  });
});

describe("isFeatureEnabled", () => {
  test("no stored row means the code default", () => {
    expect(isFeatureEnabled(KEY, null, workspace)).toBe(true);
  });

  test("off and on ignore the rules", () => {
    expect(isFeatureEnabled(KEY, { ...targeted, state: "off", tiers: ["pro"], percentage: 100 }, workspace)).toBe(false);
    expect(isFeatureEnabled(KEY, { ...targeted, state: "on" }, workspace)).toBe(true);
  });

  test("targeted is on when any one rule names the Workspace", () => {
    expect(isFeatureEnabled(KEY, targeted, workspace)).toBe(false);
    expect(isFeatureEnabled(KEY, { ...targeted, tiers: ["pro"] }, workspace)).toBe(true);
    expect(isFeatureEnabled(KEY, { ...targeted, tiers: ["business"] }, workspace)).toBe(false);
    expect(isFeatureEnabled(KEY, { ...targeted, workspaceIds: [ID] }, workspace)).toBe(true);
    expect(isFeatureEnabled(KEY, { ...targeted, percentage: 100 }, workspace)).toBe(true);
    expect(isFeatureEnabled(KEY, { ...targeted, percentage: 0 }, workspace)).toBe(false);
    const bucket = flagBucket(KEY, ID);
    expect(isFeatureEnabled(KEY, { ...targeted, percentage: bucket }, workspace)).toBe(false);
    expect(isFeatureEnabled(KEY, { ...targeted, percentage: bucket + 1 }, workspace)).toBe(true);
  });
});

describe("estimateFlagAudience", () => {
  const counts = { free: 70, creator: 10, pro: 15, business: 5 };

  test("counts each Workspace once across the rules", () => {
    expect(
      estimateFlagAudience(
        { state: "targeted", tiers: ["pro"], percentage: 50 },
        counts,
        [{ tier: "pro" }, { tier: "free" }],
      ),
    ).toEqual({ matched: 58, total: 100, estimated: true });
  });

  test("is exact without a partial percentage", () => {
    expect(estimateFlagAudience({ state: "on", tiers: [], percentage: null }, counts, [])).toEqual({
      matched: 100,
      total: 100,
      estimated: false,
    });
    expect(estimateFlagAudience({ state: "targeted", tiers: ["business"], percentage: null }, counts, [])).toMatchObject({
      matched: 5,
      estimated: false,
    });
  });
});
