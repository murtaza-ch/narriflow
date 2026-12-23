/** Made-up records for the component screen. Nothing here reaches a server. */
import {
  type AdminPage,
  adminBoolean,
  adminDateBounds,
  adminDateRange,
  adminListQuery,
  adminMultiSelect,
  parseAdminSort,
} from "@narriflow/validators/admin/list";
import type { z } from "zod";

export const PLANS = ["free", "creator", "pro"] as const;
export type Plan = (typeof PLANS)[number];

export interface Account {
  id: string;
  name: string;
  email: string;
  plan: Plan;
  status: "active" | "suspended" | "past_due";
  credits: number;
  spendMinor: number;
  createdAt: string;
}

export const accountListSchema = adminListQuery({
  filters: {
    plan: adminMultiSelect(PLANS),
    created: adminDateRange(),
    overLimit: adminBoolean(),
  },
  sorts: ["name", "credits", "spend", "created"],
  defaultSort: "created:desc",
});

const DAY = 86_400_000;
const NAMES = ["Harbour Studio", "Northline Media", "Quiet Hours", "Tallgrass", "Paper Kite", "Second Take", "Low Tide Audio", "Field Notes"];

export const ACCOUNTS: Account[] = Array.from({ length: 64 }, (_, index) => {
  const name = `${NAMES[index % NAMES.length]} ${index + 1}`;
  return {
    id: `ws_fixture_${String(index + 1).padStart(4, "0")}`,
    name,
    email: `owner${index + 1}@example.test`,
    plan: PLANS[index % PLANS.length]!,
    status: index % 11 === 0 ? "suspended" : index % 7 === 0 ? "past_due" : "active",
    credits: (index * 373) % 4200,
    spendMinor: ((index * 977) % 90) * 100,
    createdAt: new Date(Date.now() - index * 3 * DAY).toISOString(),
  };
});

/** What the API would do, so every list control has something real to change. */
export function fixturePage(query: z.output<typeof accountListSchema>): AdminPage<Account> {
  const needle = query.q?.toLowerCase();
  const created = query.created ? adminDateBounds(query.created, new Date()) : null;
  const rows = ACCOUNTS.filter((account) => {
    const at = new Date(account.createdAt);
    return (
      (!needle || `${account.name} ${account.email} ${account.id}`.toLowerCase().includes(needle)) &&
      (!query.plan || query.plan.includes(account.plan)) &&
      (query.overLimit === undefined || account.credits > 3000 === query.overLimit) &&
      (!created?.gte || at >= created.gte) &&
      (!created?.lt || at < created.lt)
    );
  });
  const { field, direction } = parseAdminSort(query.sort);
  const value = {
    name: (account: Account) => account.name,
    credits: (account: Account) => account.credits,
    spend: (account: Account) => account.spendMinor,
    created: (account: Account) => account.createdAt,
  }[field];
  rows.sort((a, b) => {
    const [left, right] = [value(a), value(b)];
    const order = left < right ? -1 : left > right ? 1 : 0;
    return direction === "asc" ? order : -order;
  });
  const start = Number(query.cursor ?? 0) || 0;
  const end = start + query.limit;
  return { items: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null };
}

export const CREDIT_DAYS = Array.from({ length: 14 }, (_, index) => ({
  day: new Date(Date.now() - (13 - index) * DAY).toISOString().slice(5, 10),
  credits: 180 + ((index * 137) % 260),
}));
