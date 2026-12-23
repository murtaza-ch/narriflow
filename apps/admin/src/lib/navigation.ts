/**
 * The sidebar, the command palette, breadcrumbs and the `G` shortcuts all read
 * this list. A new resource is one entry here.
 */
import type { LinkProps } from "@tanstack/react-router";
import {
  Activity,
  CreditCard,
  Flag,
  Gauge,
  Layers,
  LineChart,
  type LucideIcon,
  Megaphone,
  ScrollText,
  ShieldCheck,
  Ticket,
  Users,
  Wallet,
} from "lucide-react";

export interface NavItemEntry {
  to: NonNullable<LinkProps["to"]>;
  label: string;
  description: string;
  icon: LucideIcon;
  /** Pressed after `G` to go there. */
  key: string;
}

export interface NavGroup {
  label: string | null;
  items: readonly NavItemEntry[];
}

export const NAVIGATION: readonly NavGroup[] = [
  {
    label: null,
    items: [
      { to: "/", label: "Overview", description: "How the product is doing and what needs attention.", icon: Gauge, key: "o" },
    ],
  },
  {
    label: "Customers",
    items: [
      { to: "/users", label: "Users", description: "People with a Narriflow account.", icon: Users, key: "u" },
      { to: "/workspaces", label: "Workspaces", description: "Accounts, their plans, credits and members.", icon: Layers, key: "w" },
    ],
  },
  {
    label: "Billing",
    items: [
      { to: "/subscriptions", label: "Subscriptions", description: "Stripe state per Workspace, renewals and failed payments.", icon: CreditCard, key: "s" },
      { to: "/revenue", label: "Revenue", description: "Recurring revenue, plan mix, provider costs and margin.", icon: LineChart, key: "r" },
      { to: "/coupons", label: "Coupons", description: "Stripe coupons and promotion codes.", icon: Ticket, key: "c" },
      { to: "/plans", label: "Plans", description: "The plan catalog, subscribers per plan and live overrides.", icon: Wallet, key: "p" },
    ],
  },
  {
    label: "Operations",
    items: [
      { to: "/jobs", label: "Jobs", description: "Failed and stuck imports, renders, exports and posts.", icon: Activity, key: "j" },
    ],
  },
  {
    label: "Product",
    items: [
      { to: "/announcements", label: "Announcements", description: "Banners shown in the customer app.", icon: Megaphone, key: "n" },
      { to: "/flags", label: "Flags", description: "Feature flags and who they are on for.", icon: Flag, key: "f" },
    ],
  },
  {
    label: "Team",
    items: [
      { to: "/staff", label: "Staff", description: "Who can use this dashboard and with what role.", icon: ShieldCheck, key: "t" },
      { to: "/audit", label: "Audit", description: "What staff did or tried to do.", icon: ScrollText, key: "a" },
    ],
  },
];

export const NAV_ITEMS: readonly NavItemEntry[] = NAVIGATION.flatMap(
  (group) => group.items,
);

/** The entry a path belongs to: `/users/abc` belongs to Users. */
export function navItemFor(pathname: string): NavItemEntry | undefined {
  const first = `/${pathname.split("/")[1] ?? ""}`;
  return NAV_ITEMS.find((item) => item.to === first);
}
