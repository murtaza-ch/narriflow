import { describe, expect, test } from "bun:test";
import { settlesLayoutEvidence } from "./layout-evidence-settle";

describe("settlesLayoutEvidence", () => {
  test.each(["completed", "partial", "failed"] as const)("a %s render settles the evidence", (status) => {
    expect(settlesLayoutEvidence({ stage: "clip_rendering", status })).toBe(true);
  });
  test.each(["queued", "running", "waiting"] as const)("a %s render does not", (status) => {
    expect(settlesLayoutEvidence({ stage: "clip_rendering", status })).toBe(false);
  });
  test("other stages do not, however they end", () => {
    for (const stage of ["stt", "moment_detection", "export_bundle", "dubbing", "ingest_ready"] as const) {
      expect(settlesLayoutEvidence({ stage, status: "completed" })).toBe(false);
    }
  });
});
