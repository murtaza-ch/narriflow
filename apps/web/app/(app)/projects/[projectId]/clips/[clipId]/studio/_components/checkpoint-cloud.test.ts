import { describe, expect, test } from "bun:test";
import {
  CHECKPOINT_TIMEOUT_MS,
  UNSAVED_IN_ANOTHER_TAB_COPY,
  checkpointCloudWithin,
  saveFailureCopy,
} from "./checkpoint-cloud";
import type { StudioOperationResult } from "./studio-editing-session";

const current: StudioOperationResult = { kind: "cloud-current", revision: 4 };

describe("checkpointCloudWithin", () => {
  test("a save that finishes in time is ok", async () => {
    expect(await checkpointCloudWithin(async () => current)).toEqual({ ok: true });
  });

  test("a save that never finishes stops waiting after the timeout, with no message of its own", async () => {
    const started = Date.now();
    const outcome = await checkpointCloudWithin(() => new Promise<StudioOperationResult>(() => undefined), 30);
    expect(outcome).toEqual({ ok: false });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("the shared timeout is the six seconds the emoji path used", () => {
    expect(CHECKPOINT_TIMEOUT_MS).toBe(6_000);
  });

  test("a blocked save is not ok; unsaved edits in another tab say so", async () => {
    expect(
      await checkpointCloudWithin(async () => ({ kind: "cloud-blocked", reason: "semantic-rejection" })),
    ).toEqual({ ok: false });
    expect(
      await checkpointCloudWithin(async () => ({ kind: "cloud-blocked", reason: "unsaved-in-another-tab" })),
    ).toEqual({ ok: false, message: UNSAVED_IN_ANOTHER_TAB_COPY });
    expect(UNSAVED_IN_ANOTHER_TAB_COPY).toBe("Unsaved changes in another tab. Take over here or save there.");
  });
});

describe("saveFailureCopy", () => {
  test("a healthy Device Draft is safe", () => {
    expect(saveFailureCopy({ kind: "cloud-blocked", reason: "transient" }, false)).toBe(
      "Narriflow could not make this revision current yet. Your device draft is safe.",
    );
    expect(saveFailureCopy({ kind: "cloud-blocked", reason: "semantic-rejection" }, false)).toBe(
      "Correct the rejected edit and save again. Your device draft is safe.",
    );
  });

  test("without a Device Draft it never claims one is safe", () => {
    for (const result of [
      { kind: "cloud-blocked", reason: "transient" },
      { kind: "cloud-blocked", reason: "semantic-rejection" },
    ] as const) {
      expect(saveFailureCopy(result, true)).not.toContain("device draft is safe");
      expect(saveFailureCopy(result, true)).toContain("Keep this tab open");
    }
  });

  test("unsaved edits in another tab are named", () => {
    expect(saveFailureCopy({ kind: "cloud-blocked", reason: "unsaved-in-another-tab" }, true)).toBe(
      UNSAVED_IN_ANOTHER_TAB_COPY,
    );
  });
});
