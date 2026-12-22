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

describe("overview links", () => {
  test("every attention link is a filter its list understands", () => {
    const keys = [
      "dispatch_dead_lettered",
      "dispatch_undelivered",
      "render_queue_stuck",
      "render_failures",
      "attempts_expired",
      "generation_failures",
      "publish_failures",
      "publish_delay",
      "posts_need_attention",
      "source_refunds_open",
      "billing_attention",
    ];
    for (const key of keys) parses(attentionLink(key)!);
    expect(attentionLink("media_outcome_unknown")).toBeNull();
  });

  test("a failure opens its kind of job, searched by error code", () => {
    for (const kind of ["workflow:stt", "execution:render_group", "render", "publish", "dub"]) {
      const link = failureLink(kind, "render_timeout", "30d");
      parses(link);
      expect(link.search).toMatchObject({ q: "render_timeout", updated: "30d" });
    }
    expect(failureLink("render", "unknown", "7d").search).toEqual({ status: ["failed"] });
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
