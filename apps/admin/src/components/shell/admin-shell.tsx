import { Box, chakra, Drawer, Flex, Kbd, Text } from "@chakra-ui/react";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { CloseButton, Portal } from "@narriflow/ui/components/dialog";
import { Logo } from "@narriflow/ui/components/logo";
import { ShellHeader, ShellPanel } from "@narriflow/ui/components/shell-panel";
import { useNavigate } from "@tanstack/react-router";
import { Menu as MenuIcon, PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { type ReactNode, useState } from "react";
import { z } from "zod";
import { NAV_ITEMS } from "../../lib/navigation";
import { useStaffSession } from "../../lib/staff";
import { useStoredState } from "../../lib/storage";
import { AccountMenu } from "./account-menu";
import { BreadcrumbProvider, Breadcrumbs } from "./breadcrumbs";
import { CommandPalette } from "./command-palette";
import { EnvironmentPill } from "./environment-pill";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { SidebarNav } from "./sidebar-nav";
import { ThemeToggle } from "./theme-toggle";
import { useShortcuts } from "./use-shortcuts";

const EXPANDED = "224px";
const COLLAPSED = "64px";

export function AdminShell({
  onSignOut,
  onManageAccount,
  children,
}: {
  onSignOut?(): void;
  onManageAccount?(): void;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const { environment } = useStaffSession();
  const [collapsed, setCollapsed] = useStoredState("sidebar-collapsed", z.boolean(), false);
  const [dialog, setDialog] = useState<"palette" | "shortcuts" | "menu" | null>(null);
  const close = () => setDialog(null);
  const width = collapsed ? COLLAPSED : EXPANDED;

  useShortcuts({
    palette: () =>
      setDialog((open) => {
        if (open === "palette") return null;
        // Another dialog is asking for an answer; leave it alone.
        if (open === null && document.querySelector("[role='alertdialog'], [role='dialog']:not([hidden])")) return open;
        return "palette";
      }),
    act: (action) => {
      if (action.type === "help") setDialog("shortcuts");
      else if (action.type === "search") {
        const field = document.querySelector<HTMLElement>("[data-page-search]");
        if (field) field.focus();
        else setDialog("palette");
      } else {
        const item = NAV_ITEMS.find((entry) => entry.key === action.key);
        if (item) void navigate({ to: item.to as never });
      }
    },
  });

  return (
    <BreadcrumbProvider>
      <chakra.a
        href="#main"
        position="absolute"
        top="2"
        left="2"
        zIndex="max"
        px="3"
        py="2"
        bg="bg.raised"
        borderRadius="l2"
        transform="translateY(-200%)"
        _focusVisible={{ transform: "none" }}
      >
        Skip to content
      </chakra.a>

      <Flex
        as="aside"
        display={{ base: "none", lg: "flex" }}
        direction="column"
        position="fixed"
        insetY="0"
        left="0"
        w={width}
      >
        <Flex align="center" justify={collapsed ? "center" : "space-between"} h="64px" px={collapsed ? "2" : "5"} flexShrink={0}>
          <Flex align="baseline" gap="2">
            <Logo size="md" showWordmark={!collapsed} />
            {collapsed ? null : (
              <Text fontSize="12px" color="fg.muted">
                Admin
              </Text>
            )}
          </Flex>
        </Flex>
        <Box flex="1" overflowY="auto">
          <SidebarNav collapsed={collapsed} />
        </Box>
        <Flex justify={collapsed ? "center" : "flex-end"} p="3">
          <IconButton
            size="sm"
            variant="ghost"
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          </IconButton>
        </Flex>
      </Flex>

      <Flex direction="column" ps={{ base: "0", lg: width }} pe={{ lg: "2" }} py={{ lg: "2" }} minH="100dvh">
        <ShellPanel>
          <ShellHeader
            h="56px"
            start={
              <>
                <IconButton size="sm" variant="ghost" display={{ base: "inline-flex", lg: "none" }} aria-label="Open navigation" onClick={() => setDialog("menu")}>
                  <MenuIcon size={16} />
                </IconButton>
                <Breadcrumbs />
              </>
            }
          >
            <Button size="sm" variant="subtle" aria-label="Search and go to" onClick={() => setDialog("palette")}>
              <Search size={14} aria-hidden />
              <Text as="span" display={{ base: "none", md: "inline" }} color="fg.muted">
                Search
              </Text>
              <Kbd size="sm" display={{ base: "none", md: "inline-flex" }}>
                ⌘K
              </Kbd>
            </Button>
            <EnvironmentPill environment={environment} />
            <ThemeToggle />
            <AccountMenu onShortcuts={() => setDialog("shortcuts")} onManageAccount={onManageAccount} onSignOut={onSignOut} />
          </ShellHeader>
          <Box as="main" id="main" tabIndex={-1} flex="1" w="full" minW="0" maxW="1600px" mx="auto" px={{ base: "4", md: "6" }} pt="2" pb="8">
            {children}
          </Box>
        </ShellPanel>
      </Flex>

      <Drawer.Root open={dialog === "menu"} onOpenChange={(details) => !details.open && close()} placement="start" lazyMount unmountOnExit>
        <Portal>
          <Drawer.Backdrop />
          <Drawer.Positioner>
            <Drawer.Content maxW="64">
              <Drawer.Header>
                <Drawer.Title>Narriflow admin</Drawer.Title>
              </Drawer.Header>
              <Drawer.Body px="1">
                <SidebarNav onNavigate={close} />
              </Drawer.Body>
              <Drawer.CloseTrigger asChild>
                <CloseButton size="sm" />
              </Drawer.CloseTrigger>
            </Drawer.Content>
          </Drawer.Positioner>
        </Portal>
      </Drawer.Root>
      <CommandPalette open={dialog === "palette"} onClose={close} />
      <ShortcutsDialog open={dialog === "shortcuts"} onClose={close} />
    </BreadcrumbProvider>
  );
}
