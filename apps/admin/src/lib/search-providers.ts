/**
 * What the command palette searches. A new kind of result is one provider here;
 * remote providers use `client` and return nothing while it is null.
 */
import type { BoundTransport } from "@narriflow/api-client";
import { searchAdmin } from "@narriflow/api-client/admin/search";
import { PLAN_CATALOG, type PricingTier } from "@narriflow/validators";
import type { AdminSearchResult } from "@narriflow/validators/admin/search";
import type { LinkProps } from "@tanstack/react-router";
import { Layers, type LucideIcon, User } from "lucide-react";
import { NAV_ITEMS } from "./navigation";

/** Whether results on screen answer something other than what is typed now, so none may be picked. */
export function answersEarlierText(typed: string, asked: string, placeholder: boolean): boolean {
  return placeholder || typed.trim() !== asked;
}

export interface SearchResult {
  id: string;
  /** Heading it sits under, when it is not the provider's. */
  group?: string;
  label: string;
  /** Second line: what tells two of the same name apart. */
  hint?: string;
  icon?: LucideIcon;
  link: LinkProps;
}

export interface SearchProvider {
  id: string;
  group: string;
  /** Asks the API: it gets the query only after typing pauses. */
  remote?: boolean;
  search(
    query: string,
    context: { client: BoundTransport | null; signal: AbortSignal },
  ): SearchResult[] | Promise<SearchResult[]>;
}

export const pageSearch: SearchProvider = {
  id: "pages",
  group: "Go to",
  search: (query) => {
    const needle = query.trim().toLowerCase();
    return NAV_ITEMS.filter((item) =>
      `${item.label} ${item.description}`.toLowerCase().includes(needle),
    ).map((item) => ({
      id: String(item.to),
      label: item.label,
      icon: item.icon,
      link: { to: item.to },
    }));
  },
};

export function accountResult(result: AdminSearchResult): SearchResult {
  if (result.kind === "user") {
    return {
      id: `user-${result.id}`,
      group: "Users",
      label: result.name ?? result.email ?? result.id,
      hint: result.name ? (result.email ?? undefined) : "User",
      icon: User,
      link: { to: "/users/$id", params: { id: result.id } },
    };
  }
  return {
    id: `workspace-${result.id}`,
    group: "Workspaces",
    label: result.name,
    hint: [result.ownerEmail, PLAN_CATALOG[result.tier as PricingTier]?.name ?? result.tier].filter(Boolean).join(" · "),
    icon: Layers,
    link: { to: "/workspaces/$id", params: { id: result.id } },
  };
}

export const accountSearch: SearchProvider = {
  id: "accounts",
  group: "Users and Workspaces",
  remote: true,
  search: async (query, { client, signal }) =>
    client ? (await searchAdmin(client, query, signal)).results.map(accountResult) : [],
};

export const searchProviders: readonly SearchProvider[] = [pageSearch, accountSearch];
