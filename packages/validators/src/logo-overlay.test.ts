import { describe, expect, test } from "bun:test";

import { resolveEffectiveLogoSettings } from "./logo-overlay";

const snapshot = { position: "bot-right", opacity: 80, scalePct: 15, center: null } as const;
const freeSnapshot = { ...snapshot, center: { xPct: 30, yPct: 70 } };

describe("resolveEffectiveLogoSettings", () => {
  test("no overrides (undefined/null) inherits the snapshot fully and stays enabled", () => {
    expect(resolveEffectiveLogoSettings(snapshot, undefined)).toEqual({
      enabled: true,
      position: "bot-right",
      opacity: 80,
      scalePct: 15,
      center: null,
    });
    expect(resolveEffectiveLogoSettings(snapshot, null)).toEqual({
      enabled: true,
      position: "bot-right",
      opacity: 80,
      scalePct: 15,
      center: null,
    });
  });

  test("all-null override fields (the schema default) inherit the snapshot", () => {
    expect(
      resolveEffectiveLogoSettings(snapshot, {
        enabled: true,
        position: null,
        opacity: null,
        scalePct: null,
        center: null,
      }),
    ).toEqual({ enabled: true, position: "bot-right", opacity: 80, scalePct: 15, center: null });
  });

  test("non-null override fields win over the snapshot", () => {
    expect(
      resolveEffectiveLogoSettings(snapshot, {
        enabled: true,
        position: "top-left",
        opacity: 50,
        scalePct: 25,
        center: null,
      }),
    ).toEqual({ enabled: true, position: "top-left", opacity: 50, scalePct: 25, center: null });
  });

  test("enabled: false wins regardless of other override/snapshot values", () => {
    expect(
      resolveEffectiveLogoSettings(snapshot, {
        enabled: false,
        position: "top-left",
        opacity: 50,
        scalePct: 25,
        center: null,
      }),
    ).toEqual({ enabled: false, position: "top-left", opacity: 50, scalePct: 25, center: null });
  });

  test("partial override (only position set) inherits opacity/scalePct from the snapshot", () => {
    expect(
      resolveEffectiveLogoSettings(snapshot, {
        enabled: true,
        position: "mid-left",
        opacity: null,
        scalePct: null,
        center: null,
      }),
    ).toEqual({ enabled: true, position: "mid-left", opacity: 80, scalePct: 15, center: null });
  });

  test("an override centre wins over any position", () => {
    expect(
      resolveEffectiveLogoSettings(freeSnapshot, {
        enabled: true,
        position: "top-left",
        opacity: null,
        scalePct: null,
        center: { xPct: 12.5, yPct: 40 },
      }),
    ).toEqual({ enabled: true, position: "top-left", opacity: 80, scalePct: 15, center: { xPct: 12.5, yPct: 40 } });
  });

  test("an override grid cell clears the snapshot's free centre", () => {
    expect(
      resolveEffectiveLogoSettings(freeSnapshot, {
        enabled: true,
        position: "top-center",
        opacity: null,
        scalePct: null,
        center: null,
      }),
    ).toEqual({ enabled: true, position: "top-center", opacity: 80, scalePct: 15, center: null });
  });

  test("no placement override inherits the snapshot's free centre", () => {
    expect(resolveEffectiveLogoSettings(freeSnapshot, null)).toEqual({
      enabled: true,
      position: "bot-right",
      opacity: 80,
      scalePct: 15,
      center: { xPct: 30, yPct: 70 },
    });
  });
});
