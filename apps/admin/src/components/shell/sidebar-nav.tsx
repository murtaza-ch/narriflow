import { Box, Stack, Text } from "@chakra-ui/react";
import { NavItem } from "@narriflow/ui/components/nav-item";
import { Link, useLocation } from "@tanstack/react-router";
import { NAVIGATION, navItemFor } from "../../lib/navigation";
import { JobsCount } from "./jobs-count";

/** The current row's marker, inside the row. */
const MARKER = {
  content: '""',
  position: "absolute",
  left: "0",
  top: "7px",
  bottom: "7px",
  w: "3px",
  borderEndRadius: "3px",
  bg: "accent.solid",
} as const;

export function SidebarNav({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?(): void }) {
  const { pathname } = useLocation();
  const current = navItemFor(pathname);

  return (
    <Stack as="nav" aria-label="Pages" gap="4" px="3" py="3">
      {NAVIGATION.map((group) => (
        <Stack key={group.label ?? "top"} gap="0.5">
          {group.label && !collapsed ? (
            <Text fontSize="12px" lineHeight="16px" color="fg.muted" px="3" pb="1">
              {group.label}
            </Text>
          ) : null}
          {group.label && collapsed ? <Box h="1px" mx="2" mb="1" bg="border" aria-hidden /> : null}
          {group.items.map((item) => (
            <Link
              key={item.label}
              to={item.to}
              onClick={onNavigate}
              aria-current={item === current ? "page" : undefined}
              aria-label={collapsed ? item.label : undefined}
              title={collapsed ? item.label : undefined}
              style={{ textDecoration: "none" }}
            >
              <NavItem
                // It drops the badge when collapsed, so the dot travels with the icon.
                icon={
                  <>
                    <item.icon size={16} aria-hidden />
                    {collapsed && item.to === "/jobs" ? <JobsCount collapsed /> : null}
                  </>
                }
                active={item === current}
                collapsed={collapsed}
                badge={item.to === "/jobs" ? <JobsCount collapsed={false} /> : undefined}
                h={{ base: "11", lg: "8" }}
                py="0"
                fontSize="13px"
                fontWeight={item === current ? "600" : "400"}
                _before={item === current ? MARKER : undefined}
              >
                {item.label}
              </NavItem>
            </Link>
          ))}
        </Stack>
      ))}
    </Stack>
  );
}
