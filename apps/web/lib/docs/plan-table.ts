import { PLAN_CATALOG, PRICING_TIER_ORDER, planComparison } from "@narriflow/validators";

/**
 * One group of the pricing page's plan comparison (`planComparison()` in the
 * plan catalog), as docs pages show it: `<PlanComparison group="Brand" />`.
 * The HTML table and the Markdown export both read it, so the docs never
 * hand-write a limit the catalog owns.
 */
export interface PlanTable {
  headers: string[];
  rows: string[][];
}

const cell = (value: string | boolean) => (value === true ? "Yes" : value === false ? "No" : value);

export function planTable(group: string): PlanTable {
  const found = planComparison().find((candidate) => candidate.title === group);
  if (!found) throw new Error(`No plan comparison group named "${group}"`);
  return {
    headers: ["", ...PRICING_TIER_ORDER.map((tier) => PLAN_CATALOG[tier].name)],
    rows: found.rows.map((row) => [row.label, ...PRICING_TIER_ORDER.map((tier) => cell(row.values[tier]))]),
  };
}

export function planTableMarkdown(group: string): string {
  const { headers, rows } = planTable(group);
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  return [line(headers), line(headers.map(() => "---")), ...rows.map(line)].join("\n");
}
