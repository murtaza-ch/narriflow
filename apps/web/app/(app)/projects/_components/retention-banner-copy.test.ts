import { describe, expect, test } from "bun:test";
import { retentionBannerCopy } from "./retention-banner-copy";

describe("retention banner copy", () => {
  test("a Free Workspace that never paid gets the Free wording", () => {
    expect(retentionBannerCopy(null)).toEqual({
      title: "Projects on the Free plan are kept for 3 days",
      body: "Each project shows when it expires. Upgrade before then to keep it. An expired project can't be opened or recovered.",
    });
    expect(retentionBannerCopy(undefined).title).toContain("Free plan");
  });

  test("a Workspace whose paid plan ended names the plan and both dates", () => {
    expect(
      retentionBannerCopy({ plan: "Pro", endedAt: "2026-11-08T10:00:00.000Z", deadline: "2026-12-06T10:00:00.000Z" }),
    ).toEqual({
      title: "Your Pro plan ended on Nov 8, 2026 UTC",
      body: "Projects from that plan stay until Dec 6, 2026 UTC. New projects expire after 3 days. Upgrade before a project expires to keep it.",
    });
  });
});
