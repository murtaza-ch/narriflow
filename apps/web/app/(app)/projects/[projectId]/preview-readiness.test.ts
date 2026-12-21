import { describe, expect, test } from "bun:test";
import type { ClipSnapshot } from "@narriflow/validators";
import { createPreviewReadinessWatcher } from "./preview-readiness";

type Variant = ClipSnapshot["renderVariants"][number];
const variant = (over: Partial<Variant> = {}): Variant =>
  ({ aspectRatio: "ratio_9_16", status: "rendering", hasAsset: false, completedAt: null, ...over }) as Variant;
const clip = (id: string, over: { hasPreview?: boolean; renderVariants?: Variant[] } = {}) =>
  ({ id, hasPreview: false, renderVariants: [variant()], ...over }) as ClipSnapshot;

function watcher() {
  let calls = 0;
  const watch = createPreviewReadinessWatcher(() => { calls++; });
  return { watch, calls: () => calls };
}

describe("the Project's preview readiness", () => {
  test("the first read and an unchanged re-read never refresh previews", () => {
    const { watch, calls } = watcher();
    watch([clip("a"), clip("b")]);
    watch([clip("a"), clip("b")]);
    expect(calls()).toBe(0);
  });

  test("many clips becoming ready in one read refresh previews once", () => {
    const { watch, calls } = watcher();
    const ids = ["a", "b", "c", "d", "e"];
    watch(ids.map((id) => clip(id)));
    watch(ids.map((id) => clip(id, { renderVariants: [variant({ status: "completed", hasAsset: true, completedAt: "2026-12-06T12:00:00.000Z" })] })));
    expect(calls()).toBe(1);
  });

  test("a preview proxy landing, a settled render or a new format each refresh previews", () => {
    const { watch, calls } = watcher();
    const failed = variant({ status: "failed", completedAt: "2026-12-06T12:00:00.000Z" });
    watch([clip("a")]);
    watch([clip("a", { hasPreview: true })]);
    watch([clip("a", { hasPreview: true, renderVariants: [failed] })]);
    watch([clip("a", { hasPreview: true, renderVariants: [failed, variant({ aspectRatio: "ratio_1_1" })] })]);
    expect(calls()).toBe(3);
  });

  test("a render queued or starting does not refresh: its grant changes only when it settles or is cleared", () => {
    const { watch, calls } = watcher();
    const settled = variant({ status: "completed", hasAsset: true, completedAt: "2026-12-06T12:00:00.000Z" });
    watch([clip("a", { renderVariants: [variant({ status: "pending" })] })]);
    watch([clip("a", { renderVariants: [variant({ status: "rendering" })] })]);
    expect(calls()).toBe(0);
    watch([clip("a", { renderVariants: [settled] })]);
    // A Studio save clears the render: its grant falls back to the proxy.
    watch([clip("a", { renderVariants: [variant({ status: "pending" })] })]);
    expect(calls()).toBe(2);
  });

  test("changes outside readiness (titles, order of other fields) do not refresh previews", () => {
    const { watch, calls } = watcher();
    watch([{ ...clip("a"), title: "One" } as ClipSnapshot]);
    watch([{ ...clip("a"), title: "Two" } as ClipSnapshot]);
    expect(calls()).toBe(0);
  });
});
