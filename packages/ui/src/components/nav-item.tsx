"use client"

import { HStack, type StackProps, Text } from "@chakra-ui/react"
import type { ReactNode } from "react"

export interface NavItemProps extends StackProps {
  icon?: ReactNode
  collapsed?: boolean
  /** Trailing marker, e.g. the gem on a feature the plan doesn't include. */
  badge?: ReactNode
  active?: boolean
  children: ReactNode
}

/**
 * One sidebar row, without a router: wrap it in the app's own link. The current
 * page is a raised row with a short marker at the sidebar's outer edge (the
 * nav's 12px inset), not a tinted fill.
 */
export function NavItem({ icon, children, badge, active = false, collapsed = false, ...rest }: NavItemProps) {
  return (
    <HStack
      position="relative"
      gap="2.5"
      px="3"
      py="2"
      justify={collapsed ? "center" : "flex-start"}
      borderRadius="8px"
      bg={active ? "bg.panel" : "transparent"}
      color={active ? "fg" : "fg.muted"}
      fontWeight={active ? "500" : "400"}
      fontSize="14px"
      transition="background 120ms ease, color 120ms ease"
      _hover={{
        bg: active ? "bg.panel" : "bg.soft",
        color: "fg",
      }}
      _before={
        active
          ? {
              content: '""',
              position: "absolute",
              left: "-12px",
              top: "50%",
              transform: "translateY(-50%)",
              w: "3px",
              h: "16px",
              borderEndRadius: "3px",
              bg: "fg",
            }
          : undefined
      }
      {...rest}
    >
      {icon}
      {!collapsed && <Text>{children}</Text>}
      {!collapsed && badge}
    </HStack>
  )
}
