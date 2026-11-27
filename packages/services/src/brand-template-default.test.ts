import { describe, expect, test } from "bun:test";
import { effectiveDefaultTemplateId } from "./brand-template.service";

const karaoke = { id: "t-karaoke", isBuiltIn: true, builtInKey: "karaoke" };
const boldPop = { id: "t-bold", isBuiltIn: true, builtInKey: "bold_pop" };
const mine = { id: "t-mine", isBuiltIn: false, builtInKey: null };

describe("the template clips with no brand start in", () => {
  test("a fresh Workspace with no default gets the seeded fallback, as intake applies it", () => {
    expect(effectiveDefaultTemplateId(null, [boldPop, karaoke, mine])).toBe("t-karaoke");
  });

  test("a set default wins", () => {
    expect(effectiveDefaultTemplateId("t-mine", [boldPop, karaoke, mine])).toBe("t-mine");
    expect(effectiveDefaultTemplateId("t-bold", [boldPop, karaoke, mine])).toBe("t-bold");
  });

  test("a set default that is gone resolves to no template, and no fallback means none", () => {
    expect(effectiveDefaultTemplateId("t-deleted", [boldPop, karaoke])).toBeNull();
    expect(effectiveDefaultTemplateId(null, [boldPop])).toBeNull();
  });
});
