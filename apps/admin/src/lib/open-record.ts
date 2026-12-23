/**
 * A record opened beside its list, held in the URL as `?open=<id>` so it can be
 * linked to. The route keeps the key with `listSearchWithRecord`.
 */
import { type AdminListSearch, parseAdminListSearch } from "@narriflow/validators/admin/list";
import { type LinkProps, useLocation, useNavigate } from "@tanstack/react-router";
import type { z } from "zod";

export function listSearchWithRecord<Schema extends z.ZodObject>(schema: Schema) {
  return (search: Record<string, unknown>): AdminListSearch<Schema> & { open?: string } => ({
    ...parseAdminListSearch(schema, search),
    ...(typeof search.open === "string" && search.open ? { open: search.open } : {}),
  });
}

/** Opening and closing replace the history entry, so Back still pages the list. */
/** `.` is the current page, for a list shown at more than one address. */
export function recordLink(to: "/announcements" | "/flags" | "/audit" | "/coupons" | ".", id: string | undefined): LinkProps {
  return {
    to,
    search: ((previous: Record<string, unknown>) => ({ ...previous, open: id })) as never,
    state: true,
    replace: true,
    resetScroll: false,
  };
}

export function useOpenRecord(to: Parameters<typeof recordLink>[0]) {
  const openId = useLocation({ select: (location) => (location.search as { open?: string }).open });
  const navigate = useNavigate();
  return {
    openId: openId || undefined,
    link: (id: string) => recordLink(to, id),
    close: () => void navigate(recordLink(to, undefined) as never),
  };
}
