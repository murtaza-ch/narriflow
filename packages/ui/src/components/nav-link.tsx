"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import type { ComponentProps, ReactNode } from "react"
import { NavItem } from "./nav-item"

interface NavLinkProps {
  href: string
  icon?: ReactNode
  collapsed?: boolean
  /** Trailing marker, e.g. the gem on a feature the plan doesn't include. */
  badge?: ReactNode
  /** Focus and pointer handlers that start the destination's reads on intent. */
  intent?: Pick<ComponentProps<"a">, "onFocus" | "onPointerEnter" | "onPointerLeave">
  children: ReactNode
}

export function NavLink({ href, icon, children, badge, intent, collapsed = false }: NavLinkProps) {
  const pathname = usePathname()
  const isActive =
    pathname === href || (href !== "/settings" && pathname.startsWith(href + "/"))

  return (
    <Link
      {...intent}
      href={href}
      title={collapsed && typeof children === "string" ? children : undefined}
      aria-label={collapsed && typeof children === "string" ? children : undefined}
      aria-current={isActive ? "page" : undefined}
      style={{ textDecoration: "none" }}
    >
      <NavItem icon={icon} badge={badge} active={isActive} collapsed={collapsed}>
        {children}
      </NavItem>
    </Link>
  )
}
