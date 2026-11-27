import { describe, expect, test } from "bun:test";
import { PLAN_CATALOG, PRICING_TIER_ORDER, planComparison } from "@narriflow/validators";
import { mdxToMarkdown } from "./mdx-to-markdown";
import { planTable, planTableMarkdown } from "./plan-table";

describe("plan tables in docs", () => {
  test("a group reads the plan catalog: one column per plan, one row per comparison row", () => {
    const table = planTable("Brand");
    expect(table.headers).toEqual(["", ...PRICING_TIER_ORDER.map((tier) => PLAN_CATALOG[tier].name)]);
    const brand = planComparison().find((group) => group.title === "Brand");
    expect(table.rows.map((row) => row[0])).toEqual(brand?.rows.map((row) => row.label) ?? []);
    const profiles = table.rows.find((row) => row[0] === "Brand Profiles");
    expect(profiles?.slice(1)).toEqual(PRICING_TIER_ORDER.map((tier) => (PLAN_CATALOG[tier].limits.brandProfiles > 0 ? String(PLAN_CATALOG[tier].limits.brandProfiles) : "No")));
  });

  test("an unknown group fails the page instead of rendering an empty table", () => {
    expect(() => planTable("Nope")).toThrow('No plan comparison group named "Nope"');
  });

  test("the Markdown export renders the same table", () => {
    expect(mdxToMarkdown('Limits:\n\n<PlanComparison group="Brand" />\n')).toBe(`Limits:\n\n${planTableMarkdown("Brand")}`);
  });
});
