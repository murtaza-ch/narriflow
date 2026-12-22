import { Avatar, Box, Menu, Portal, Text } from "@chakra-ui/react";
import { STAFF_ROLE_LABELS } from "@narriflow/validators/admin/permissions";
import { IconButton } from "@narriflow/ui/components/button";
import { ExternalLink, Keyboard, LogOut, Settings } from "lucide-react";
import { useApp } from "../../lib/app-context";
import { useStaffSession } from "../../lib/staff";

export function AccountMenu({
  onShortcuts,
  onManageAccount,
  onSignOut,
}: {
  onShortcuts(): void;
  onManageAccount?(): void;
  onSignOut?(): void;
}) {
  const { env } = useApp();
  const { staff } = useStaffSession();
  const name = staff.name || staff.email;

  return (
    <Menu.Root positioning={{ placement: "bottom-end" }}>
      <Menu.Trigger asChild>
        <IconButton size="sm" variant="ghost" borderRadius="full" aria-label={`Account: ${name}`}>
          <Avatar.Root size="2xs">
            <Avatar.Fallback name={name} />
            <Avatar.Image src={staff.imageUrl ?? undefined} alt="" />
          </Avatar.Root>
        </IconButton>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content>
            <Box px="2.5" py="2" fontSize="13px" maxW="72">
              <Text fontWeight="500" truncate>
                {name}
              </Text>
              <Text color="fg.muted" truncate>
                {staff.email}
              </Text>
              <Text color="fg.subtle">{STAFF_ROLE_LABELS[staff.role]}</Text>
            </Box>
            <Menu.Separator />
            {onManageAccount ? (
              <Menu.Item value="account" onSelect={onManageAccount}>
                <Settings size={14} aria-hidden />
                Manage account
              </Menu.Item>
            ) : null}
            <Menu.Item value="product" asChild>
              <a href={env.webUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={14} aria-hidden />
                Open Narriflow
              </a>
            </Menu.Item>
            <Menu.Item value="shortcuts" onSelect={onShortcuts}>
              <Keyboard size={14} aria-hidden />
              Keyboard shortcuts
            </Menu.Item>
            {onSignOut ? (
              <Menu.Item value="sign-out" onSelect={onSignOut}>
                <LogOut size={14} aria-hidden />
                Sign out
              </Menu.Item>
            ) : null}
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}
