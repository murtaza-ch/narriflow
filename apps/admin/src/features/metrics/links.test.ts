import { describe, expect, test } from "bun:test";
import { adminJobListQueries } from "@narriflow/validators/admin/jobs";
import { adminSearchParams } from "@narriflow/validators/admin/list";
import { adminWorkspacesListQuery } from "@narriflow/validators/admin/workspaces";
import { attentionLink, failureLink, type ListLink } from "./links";
import { isPartial, partialFigures } from "./retention";

/** The list behind the link accepts every filter the link sets. */
function parses(link: ListLink) {
  const schema = link.to === "/workspaces" ? adminWorkspacesListQuery : adminJobListQueries[link.params.kind];
  schema.parse(adminSearchParams(link.search));
}

const now = new Date("2026-12-22T00:30:00.000Z");

describe("overview links", () => {
  test("every attention link is a filter its list understands", () => {
    const keys = [
      "render_queue_stuck",
      "render_failures",
      "publish_failures",
      "publish_delay",
      "posts_need_attention",
      "source_refunds_open",
      "billing_attention",
    ];
    for (const key of keys) parses(attentionLink(key, now)!);
  });

  test("a count of something no list holds has no link", () => {
    for (const key of [
      "dispatch_dead_lettered",
      "dispatch_undelivered",
      "attempts_expired",
      "generation_failures",
      "media_outcome_unknown",
    ]) {
      expect(attentionLink(key, now)).toBeNull();
    }
  });

  test("the list's days cover the window that was counted", () => {
    // Just after midnight, the last hour started yesterday.
    expect(attentionLink("publish_failures", now)?.search).toMatchObject({ updated: "2026-12-21.." });
    expect(failureLink("publish", "x", "1h", now)?.search).toMatchObject({ updated: "2026-12-21.." });
    expect(failureLink("publish", "x", "7d", now)?.search).toMatchObject({ updated: "2026-12-15.." });
    expect(failureLink("publish", "x", "30d", now)?.search).toMatchObject({ updated: "2026-11-22.." });
  });

  test("counts without a window are not cut to the list's 7 days", () => {
    expect(attentionLink("posts_need_attention", now)?.search).toMatchObject({ updated: "2000-01-01.." });
    // An open refund need already lifts the window.
    expect(attentionLink("source_refunds_open", now)?.search).toEqual({ needsRefund: true });
  });

  test("a failure opens its kind of job, searched by error code", () => {
    for (const kind of ["workflow:stt", "render", "publish"]) {
      const link = failureLink(kind, "render_timeout", "30d", now) as ListLink;
      parses(link);
      expect(link.search).toMatchObject({ q: "render_timeout" });
    }
    for (const kind of ["execution:render_group", "dub"]) expect(failureLink(kind, "x", "30d", now)).toBeNull();
    expect(failureLink("render", "unknown", "7d", now)?.search).toEqual({
      status: ["failed", "partial"],
      updated: "2026-12-15..",
    });
  });
});

describe("retention", () => {
  const periods = { current: { incomplete: ["cost", "downloads"] }, previous: { incomplete: ["generations"] } };

  test("either window being partial hides a change, and only shown figures are named", () => {
    expect(isPartial(periods, "generations")).toBe(true);
    expect(isPartial(periods, "renders")).toBe(false);
    expect(partialFigures(periods)).toEqual(["provider cost", "generation success"]);
  });
});
