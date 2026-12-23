import { Box, chakra, Flex, Kbd, Text } from "@chakra-ui/react";
import { IconButton } from "@narriflow/ui/components/button";
import { PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { useStaffSession } from "../../lib/staff";
import { AdminLogo } from "../admin-logo";
import { AccountMenu } from "./account-menu";
import { EnvironmentLabel } from "./environment-label";
import { SidebarNav } from "./sidebar-nav";
import { ThemeToggle } from "./theme-toggle";

/** Everything beside the content: the desktop rail and the phone's drawer alike. */
export function Sidebar({
  collapsed = false,
  onToggle,
  onNavigate,
  onSearch,
  onShortcuts,
  onManageAccount,
  onSignOut,
}: {
  collapsed?: boolean;
  /** Without it there is nothing to collapse, as in the drawer. */
  onToggle?(): void;
  onNavigate?(): void;
  onSearch(): void;
  onShortcuts(): void;
  onManageAccount?(): void;
  onSignOut?(): void;
}) {
  const { environment } = useStaffSession();
  return (
    <Flex direction="column" h="full" minH="0">
      <Flex align="center" justify={collapsed ? "center" : "space-between"} h="14" px={collapsed ? "2" : "4"} flexShrink={0}>
        {collapsed ? null : <AdminLogo />}
        {onToggle ? (
          <IconButton
            size="xs"
            variant="ghost"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            // The button says what it will do; it is not a held-down toggle.
            _expanded={{ bg: "transparent", _hover: { bg: "bg.soft" } }}
            onClick={onToggle}
          >
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </IconButton>
        ) : null}
      </Flex>

      <Box px="3" flexShrink={0}>
        <chakra.button
          type="button"
          aria-label="Search and go to"
          onClick={onSearch}
          display="flex"
          alignItems="center"
          justifyContent={collapsed ? "center" : "flex-start"}
          gap="2.5"
          w="full"
          h={{ base: "11", lg: "8" }}
          px={collapsed ? "0" : "3"}
          borderRadius="8px"
          borderWidth="1px"
          borderColor="border"
          bg="bg.panel"
          fontSize="13px"
          color="fg.muted"
          cursor="pointer"
          _hover={{ color: "fg" }}
        >
          <Search size={16} aria-hidden />
          {collapsed ? null : (
            <>
              <Text as="span" flex="1" textAlign="start">
                Search
              </Text>
              <Kbd size="sm" display={{ base: "none", lg: "inline-flex" }}>
                ⌘K
              </Kbd>
            </>
          )}
        </chakra.button>
      </Box>

      <Box flex="1" minH="0" overflowY="auto">
        <SidebarNav collapsed={collapsed} onNavigate={onNavigate} />
      </Box>

      <Box flexShrink={0} mx={collapsed ? "2" : "3"} pb="3" pt="2.5" borderTopWidth="1px" borderColor="border">
        {collapsed ? null : (
          <Box px="1.5" pb="2">
            <EnvironmentLabel environment={environment} />
          </Box>
        )}
        <Flex align="center" direction={collapsed ? "column" : "row"} gap="1">
          <AccountMenu
            collapsed={collapsed}
            onShortcuts={onShortcuts}
            onManageAccount={onManageAccount}
            onSignOut={onSignOut}
          />
          <ThemeToggle />
        </Flex>
      </Box>
    </Flex>
  );
}
