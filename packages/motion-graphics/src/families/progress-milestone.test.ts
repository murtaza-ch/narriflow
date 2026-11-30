import { describe, expect, test } from "bun:test";
import { parseGraphicNumber } from "@narriflow/validators";
import { activeStage } from "./milestone-path";
import { litMarks } from "./progress-track";

describe("progress-track marks light by threshold", () => {
  test("a mark lights once the percent reaches its share", () => {
    expect(litMarks(0.7, 10)).toBe(7);
    expect(litMarks(0.69, 10)).toBe(6);
    expect(litMarks(0.7, 12)).toBe(8);
    expect(litMarks(0.7, 6)).toBe(4);
    expect(litMarks(1, 12)).toBe(12);
    expect(litMarks(0, 6)).toBe(0);
  });
});

describe("milestone-path current stage", () => {
  const stage = (text: string) => activeStage({ fields: { activeStep: { kind: "number", text, number: parseGraphicNumber(text) } } });
  test("rounds and clamps to 1..4; blank is no current stage", () => {
    expect(stage("3")).toBe(3);
    expect(stage("2.6")).toBe(3);
    expect(stage("0")).toBe(1);
    expect(stage("99")).toBe(4);
    expect(stage("-2")).toBe(1);
    expect(stage("")).toBe(0);
  });
});
