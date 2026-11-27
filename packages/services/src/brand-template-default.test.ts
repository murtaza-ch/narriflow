import { describe, expect, test } from "bun:test";
import { templateDefaults } from "./brand-template.service";

const karaoke = { id: "t-karaoke", isBuiltIn: true, builtInKey: "karaoke" };
const boldPop = { id: "t-bold", isBuiltIn: true, builtInKey: "bold_pop" };
const mine = { id: "t-mine", isBuiltIn: false, builtInKey: null };
const ALL = [boldPop, karaoke, mine];

describe("the Workspace default look", () => {
  test("a fresh Workspace has no stored default; previews show the seeded fallback intake applies", () => {
    expect(templateDefaults(null, ALL, true)).toEqual({ defaultId: null, effectiveDefaultId: "t-karaoke" });
  });

  test("a set default is both the stored and the effective one", () => {
    expect(templateDefaults("t-mine", ALL, true)).toEqual({ defaultId: "t-mine", effectiveDefaultId: "t-mine" });
    expect(templateDefaults("t-bold", ALL, false)).toEqual({ defaultId: "t-bold", effectiveDefaultId: "t-bold" });
  });

  test("a custom default the plan no longer applies stays stored, but intake would not use it", () => {
    expect(templateDefaults("t-mine", ALL, false)).toEqual({ defaultId: "t-mine", effectiveDefaultId: null });
  });

  test("a set default that is gone resolves to nothing, and no fallback means none", () => {
    expect(templateDefaults("t-deleted", [boldPop, karaoke], true)).toEqual({ defaultId: null, effectiveDefaultId: null });
    expect(templateDefaults(null, [boldPop], true)).toEqual({ defaultId: null, effectiveDefaultId: null });
  });
});
