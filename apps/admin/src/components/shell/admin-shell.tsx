import { Box, chakra, Drawer, Flex, Text } from "@chakra-ui/react";
import { IconButton } from "@narriflow/ui/components/button";
import { CloseButton, Portal } from "@narriflow/ui/components/dialog";
import { ShellPanel } from "@narriflow/ui/components/shell-panel";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, Menu as MenuIcon, Search } from "lucide-react";
import { type ReactNode, useState } from "react";
import { z } from "zod";
import { NAV_ITEMS, navItemFor } from "../../lib/navigation";
import { useStoredState } from "../../lib/storage";
import { CommandPalette } from "./command-palette";
import { ShortcutsDialog } from "./shortcuts-dialog";
import { Sidebar } from "./sidebar";
import { useShortcuts } from "./use-shortcuts";

const EXPANDED = "232px";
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
  const [collapsed, setCollapsed] = useStoredState("sidebar-collapsed", z.boolean(), false);
  const [dialog, setDialog] = useState<"palette" | "shortcuts" | "menu" | null>(null);
  const close = () => setDialog(null);
  const width = collapsed ? COLLAPSED : EXPANDED;
  const sidebar = {
    onSearch: () => setDialog("palette"),
    onShortcuts: () => setDialog("shortcuts"),
    onManageAccount,
    onSignOut,
  };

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
    // The frame: the sidebar sits on it and the content sheet is inset in it.
    <Box bg="bg.sidebar" minH="100dvh">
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

      <Box as="aside" display={{ base: "none", lg: "block" }} position="fixed" insetY="0" left="0" w={width}>
        <Sidebar {...sidebar} collapsed={collapsed} onToggle={() => setCollapsed(!collapsed)} />
      </Box>

      <Flex direction="column" ps={{ base: "0", lg: width }} pe={{ lg: "2" }} py={{ lg: "2" }} minH="100dvh">
        <ShellPanel>
          <PhoneBar onMenu={() => setDialog("menu")} onSearch={() => setDialog("palette")} />
          <Box
            as="main"
            id="main"
            tabIndex={-1}
            flex="1"
            w="full"
            minW="0"
            px={{ base: "4", md: "6" }}
            pt={{ base: "4", lg: "5" }}
            pb="8"
            css={{ "@media (min-width: 1600px)": { paddingInline: "32px" } }}
          >
            {children}
          </Box>
        </ShellPanel>
      </Flex>

      <Drawer.Root open={dialog === "menu"} onOpenChange={(details) => !details.open && close()} placement="start" lazyMount unmountOnExit>
        <Portal>
          <Drawer.Backdrop />
          <Drawer.Positioner>
            <Drawer.Content maxW="272px" bg="bg.sidebar">
              <Drawer.Title srOnly>Navigation</Drawer.Title>
              <Sidebar {...sidebar} onNavigate={close} />
              <Drawer.CloseTrigger asChild>
                <CloseButton size="sm" top="2.5" />
              </Drawer.CloseTrigger>
            </Drawer.Content>
          </Drawer.Positioner>
        </Portal>
      </Drawer.Root>
      <CommandPalette open={dialog === "palette"} onClose={close} />
      <ShortcutsDialog open={dialog === "shortcuts"} onClose={close} />
    </Box>
  );
}

/** Below the sidebar's width: menu, where you are, search. */
function PhoneBar({ onMenu, onSearch }: { onMenu(): void; onSearch(): void }) {
  const pathname = useLocation({ select: (location) => location.pathname });
  const entry = navItemFor(pathname);
  // On a record the title is the way back to its list.
  const record = entry?.to === "/users" || entry?.to === "/workspaces" ? pathname.split("/")[2] : undefined;
  const label = entry?.label ?? "Admin";

  return (
    <Flex
      as="header"
      display={{ base: "flex", lg: "none" }}
      align="center"
      gap="2"
      h="52px"
      px="2"
      flexShrink={0}
      borderBottomWidth="1px"
      borderColor="border.subtle"
    >
      <IconButton size="md" variant="ghost" aria-label="Open navigation" onClick={onMenu}>
        <MenuIcon size={18} />
      </IconButton>
      <Box flex="1" minW="0" fontSize="14px" lineHeight="20px" fontWeight="600">
        {entry && record ? (
          <Flex asChild align="center" gap="1" minH="10" w="fit-content">
            <Link to={entry.to}>
              <ChevronLeft size={16} aria-hidden />
              {label}
            </Link>
          </Flex>
        ) : (
          <Text truncate aria-hidden={entry ? true : undefined}>
            {label}
          </Text>
        )}
      </Box>
      <IconButton size="md" variant="ghost" aria-label="Search and go to" onClick={onSearch}>
        <Search size={18} />
      </IconButton>
    </Flex>
  );
}
