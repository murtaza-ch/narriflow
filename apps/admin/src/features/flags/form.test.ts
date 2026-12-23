import { describe, expect, test } from "bun:test";
import { type FlagForm, flagSetting, stateText } from "./form";

const workspace = { id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "Studio", tier: "pro" as const };
const targeted: FlagForm = { state: "targeted", tiers: [], workspaces: [], percentage: "" };

describe("flagSetting", () => {
  test("targeted needs a rule that reaches someone", () => {
    expect(flagSetting(targeted)).toBeNull();
    expect(flagSetting({ ...targeted, percentage: "0" })).toBeNull();
    expect(flagSetting({ ...targeted, workspaces: [workspace] })).toMatchObject({ workspaceIds: [workspace.id] });
  });

  test.each(["101", "-1", "2.5", "a lot"])("refuses the percentage %s", (percentage) => {
    expect(flagSetting({ ...targeted, tiers: ["pro"], percentage })).toBeNull();
  });

  test("on and off carry no rules", () => {
    expect(flagSetting({ state: "off", tiers: ["pro"], workspaces: [workspace], percentage: "50" })).toEqual({
      state: "off",
      tiers: [],
      workspaceIds: [],
      percentage: null,
    });
  });
});

describe("stateText", () => {
  const flag = { mode: "targeted" as const, defaultEnabled: false, tiers: [], workspaces: [], percentage: null };

  test("names every rule of a targeted flag", () => {
    expect(stateText({ ...flag, workspaces: [workspace] })).toBe("On for 1 workspace");
    expect(stateText({ ...flag, tiers: ["business", "pro"], workspaces: [workspace], percentage: 15 })).toBe(
      "On for Pro and Business plans, 1 workspace and 15% of workspaces",
    );
  });

  test("a flag left on its default reads as what the code says", () => {
    expect(stateText({ ...flag, mode: "default" })).toBe("Off");
    expect(stateText({ ...flag, mode: "default", defaultEnabled: true })).toBe("On for everyone");
  });
});
