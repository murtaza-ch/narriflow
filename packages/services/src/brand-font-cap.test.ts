import { describe, expect, test } from "bun:test";
import { planLimits } from "@narriflow/validators";
import { decideFontPublication } from "./brand-font-cap";

const live = { deleted: false, hasFace: true };

describe("the font cap decision", () => {
  test("plans carry the cap: Free and Creator none, Pro 2, Business unlimited", () => {
    expect(["free", "creator", "pro", "business"].map((tier) => planLimits(tier).brandFonts)).toEqual([0, 0, 2, null]);
  });

  test("a new font takes a slot while the owner is under the cap, and is refused at it", () => {
    expect(decideFontPublication({ cap: 2, liveValidated: 1, existing: null })).toBe("publish");
    expect(decideFontPublication({ cap: 2, liveValidated: 2, existing: null })).toBe("refused");
    expect(decideFontPublication({ cap: 0, liveValidated: 0, existing: null })).toBe("refused");
  });

  test("a font already live keeps its slot, even at or over the cap", () => {
    expect(decideFontPublication({ cap: 2, liveValidated: 2, existing: live })).toBe("publish");
    expect(decideFontPublication({ cap: 2, liveValidated: 3, existing: live })).toBe("publish");
  });

  test("a deleted font that comes back needs a slot again", () => {
    expect(decideFontPublication({ cap: 2, liveValidated: 2, existing: { deleted: true, hasFace: true } })).toBe("refused");
    expect(decideFontPublication({ cap: 2, liveValidated: 1, existing: { deleted: true, hasFace: true } })).toBe("publish");
  });

  test("a live row that never had a validated face needs a slot to become one", () => {
    expect(decideFontPublication({ cap: 2, liveValidated: 2, existing: { deleted: false, hasFace: false } })).toBe("refused");
  });

  test("unlimited never refuses, and fonts over the cap after a downgrade only block new ones", () => {
    expect(decideFontPublication({ cap: null, liveValidated: 500, existing: null })).toBe("publish");
    expect(decideFontPublication({ cap: 2, liveValidated: 5, existing: null })).toBe("refused");
  });
});
