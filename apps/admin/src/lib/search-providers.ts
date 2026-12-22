/**
 * What the command palette searches. A new kind of result is one provider here;
 * remote providers use `client` and return nothing while it is null.
 */
import type { BoundTransport } from "@narriflow/api-client";
import type { LinkProps } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import { NAV_ITEMS } from "./navigation";

export interface SearchResult {
  id: string;
  label: string;
  hint?: string;
  icon?: LucideIcon;
  link: LinkProps;
}

export interface SearchProvider {
  id: string;
  group: string;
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

export const searchProviders: readonly SearchProvider[] = [pageSearch];
