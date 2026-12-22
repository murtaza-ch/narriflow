import { describe, expect, test } from "bun:test";
import { MAX_4K_CLIP_SECONDS } from "@narriflow/validators";
import { deliveredResolutionNotice } from "./export-4k";

const output = (requested: "720p" | "1080p" | "4k", granted: "720p" | "1080p" | "4k", reason: "plan_limit" | "source_resolution" | "clip_length" | null) =>
  ({ requested: { resolution: requested }, granted: { resolution: granted }, reason });

test("the quickstart names the current 4K length limit", async () => {
  const page = await Bun.file(new URL("../content/docs/quickstart.mdx", import.meta.url)).text();
  expect(page).toContain(`the clip ${MAX_4K_CLIP_SECONDS / 60} minutes or shorter`);
});

describe("a lowered export is announced", () => {
  test("nothing to say when the resolution is what was asked for, even with a watermark", () => {
    expect(deliveredResolutionNotice(output("4k", "4k", null))).toBeNull();
    expect(deliveredResolutionNotice(output("720p", "720p", "plan_limit"))).toBeNull();
  });

  test("each reason is named", () => {
    expect(deliveredResolutionNotice(output("4k", "1080p", "source_resolution"))).toEqual({ title: "Exporting in 1080p", description: "4K needs a source video in 4K." });
    expect(deliveredResolutionNotice(output("4k", "1080p", "clip_length"))?.description).toBe(`4K works for clips up to ${MAX_4K_CLIP_SECONDS / 60} minutes.`);
    expect(deliveredResolutionNotice(output("4k", "720p", "plan_limit"))?.description).toBe("Your plan exports up to 720p.");
  });
});
