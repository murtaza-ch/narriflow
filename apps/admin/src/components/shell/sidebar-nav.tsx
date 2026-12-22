import { Box, Stack, Text } from "@chakra-ui/react";
import { NavItem } from "@narriflow/ui/components/nav-item";
import { Link, useLocation } from "@tanstack/react-router";
import { NAVIGATION, navItemFor } from "../../lib/navigation";

export function SidebarNav({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?(): void }) {
  const { pathname } = useLocation();
  const current = navItemFor(pathname);

  return (
    <Stack as="nav" aria-label="Pages" gap="3" px="3" py="2">
      {NAVIGATION.map((group) => (
        <Stack key={group.label ?? "top"} gap="0.5">
          {group.label && !collapsed ? (
            <Text fontSize="11px" fontWeight="500" color="fg.subtle" px="3" pt="1" pb="0.5">
              {group.label}
            </Text>
          ) : null}
          {group.label && collapsed ? <Box h="1px" mx="2" bg="border.subtle" aria-hidden /> : null}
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
                icon={<item.icon size={16} aria-hidden />}
                active={item === current}
                collapsed={collapsed}
                py="1.5"
                fontSize="13px"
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
