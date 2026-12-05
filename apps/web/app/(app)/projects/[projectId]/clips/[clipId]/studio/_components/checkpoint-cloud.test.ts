import { describe, expect, test } from "bun:test";
import {
  CHECKPOINT_TIMEOUT_MS,
  EDITING_IN_ANOTHER_TAB_COPY,
  UNSAVED_IN_ANOTHER_TAB_COPY,
  checkpointCloudWithin,
  NO_TAKEOVER_UNSAVED_IN_ANOTHER_TAB_COPY,
  NO_TAKEOVER_EDITING_IN_ANOTHER_TAB_COPY,
  saveFailureCopy,
  saveToastFor,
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

  test("a clip being edited in another tab says so", async () => {
    expect(
      await checkpointCloudWithin(async () => ({ kind: "cloud-blocked", reason: "editing-in-another-tab" })),
    ).toEqual({ ok: false, message: EDITING_IN_ANOTHER_TAB_COPY });
    expect(EDITING_IN_ANOTHER_TAB_COPY).toBe(
      "This clip is being edited in another tab. Take over here, or save there first.",
    );
    expect(saveFailureCopy({ kind: "cloud-blocked", reason: "editing-in-another-tab" }, true)).toBe(
      EDITING_IN_ANOTHER_TAB_COPY,
    );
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

describe("a degraded owner has no Take over control, so its copy never offers one", () => {
  const unsaved = { kind: "cloud-blocked", reason: "unsaved-in-another-tab" } as const;
  const editing = { kind: "cloud-blocked", reason: "editing-in-another-tab" } as const;

  test("the unsaved copy tells it to save in the other tab", () => {
    expect(NO_TAKEOVER_UNSAVED_IN_ANOTHER_TAB_COPY).toBe(
      "Another tab has unsaved changes to this clip. Save there first, then try again.",
    );
    expect(NO_TAKEOVER_UNSAVED_IN_ANOTHER_TAB_COPY).not.toContain("Take over");
    expect(NO_TAKEOVER_EDITING_IN_ANOTHER_TAB_COPY).not.toContain("Take over");
  });

  test("server-read guards and Save pick the copy by whether the tab can take over", async () => {
    expect(await checkpointCloudWithin(async () => unsaved, 1_000, false)).toEqual({
      ok: false,
      message: NO_TAKEOVER_UNSAVED_IN_ANOTHER_TAB_COPY,
    });
    expect(await checkpointCloudWithin(async () => editing, 1_000, false)).toEqual({
      ok: false,
      message: NO_TAKEOVER_EDITING_IN_ANOTHER_TAB_COPY,
    });
    expect(await checkpointCloudWithin(async () => unsaved, 1_000, true)).toEqual({
      ok: false,
      message: UNSAVED_IN_ANOTHER_TAB_COPY,
    });
    expect(saveFailureCopy(unsaved, false, false)).toBe(NO_TAKEOVER_UNSAVED_IN_ANOTHER_TAB_COPY);
    expect(saveFailureCopy(editing, false, false)).toBe(NO_TAKEOVER_EDITING_IN_ANOTHER_TAB_COPY);
    expect(saveFailureCopy(unsaved, false)).toBe(UNSAVED_IN_ANOTHER_TAB_COPY);
  });

  test("Save's toast is not 'Save paused' when this tab's save landed and another tab blocks it", () => {
    expect(saveToastFor(unsaved, false, false)).toEqual({
      title: "Changes in another tab",
      description: NO_TAKEOVER_UNSAVED_IN_ANOTHER_TAB_COPY,
    });
    expect(saveToastFor(unsaved, false, true).description).toBe(UNSAVED_IN_ANOTHER_TAB_COPY);
    expect(saveToastFor({ kind: "cloud-blocked", reason: "transient" }, false, true)).toEqual({
      title: "Save paused",
      description: "Narriflow could not make this revision current yet. Your device draft is safe.",
    });
  });
});
