/**
 * Everything that can be done to a record beyond its one primary button, for
 * record headers and table rows. Dangerous groups come last, behind a separator.
 * An action that cannot be used stays in the menu and says why.
 *
 * A dialog an action opens must outlive the menu: pair it with `useMenuDialogs`.
 */
import { Box, Menu, Portal, Text } from "@chakra-ui/react";
import { Button, IconButton } from "@narriflow/ui/components/button";
import type { StaffPermission } from "@narriflow/validators/admin/permissions";
import { staffCan } from "@narriflow/validators/admin/permissions";
import { ChevronDown, Ellipsis, type LucideIcon } from "lucide-react";
import { permissionRequirement } from "../lib/permission-copy";
import { useStaffSession } from "../lib/staff";

export interface MenuAction {
  key: string;
  label: string;
  icon?: LucideIcon;
  /** Who may do it; others see it with the role it needs. */
  permission?: StaffPermission;
  /** Why it cannot be used now. */
  blocked?: string;
  /** Opens a page outside the dashboard in a new tab, instead of `onSelect`. */
  href?: string;
  onSelect?(): void;
}

export interface MenuActionGroup {
  label?: string;
  danger?: boolean;
  actions: readonly MenuAction[];
}

export function ActionsMenu({
  groups,
  label = "Actions",
  iconOnly = false,
}: {
  groups: readonly MenuActionGroup[];
  /** The button's words, or its accessible name when `iconOnly`. */
  label?: string;
  /** A "⋯" button, for a table row. */
  iconOnly?: boolean;
}) {
  const { staff } = useStaffSession();
  const shown = groups
    .filter((group) => group.actions.length > 0)
    .sort((a, b) => Number(a.danger ?? false) - Number(b.danger ?? false));
  if (shown.length === 0) return null;

  return (
    <Menu.Root positioning={{ placement: "bottom-end" }}>
      <Menu.Trigger asChild>
        {iconOnly ? (
          <IconButton size="xs" variant="ghost" aria-label={label}>
            <Ellipsis size={16} />
          </IconButton>
        ) : (
          <Button size="sm" variant="outline">
            {label}
            <ChevronDown size={14} aria-hidden />
          </Button>
        )}
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content minW="56" maxW="72">
            {shown.map((group, index) => (
              <Box key={group.label ?? group.actions[0]?.key} display="contents">
                {index > 0 ? <Menu.Separator /> : null}
                <Menu.ItemGroup>
                  {group.label ? <Menu.ItemGroupLabel>{group.label}</Menu.ItemGroupLabel> : null}
                  {group.actions.map((action) => {
                    const reason =
                      action.permission && !staffCan(staff.role, action.permission)
                        ? permissionRequirement(action.permission)
                        : action.blocked;
                    return (
                      <Item key={action.key} action={action} reason={reason} danger={group.danger ?? false} />
                    );
                  })}
                </Menu.ItemGroup>
              </Box>
            ))}
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

function Item({ action, reason, danger }: { action: MenuAction; reason: string | undefined; danger: boolean }) {
  const Icon = action.icon;
  const content = (
    <>
      {Icon ? <Icon size={14} aria-hidden /> : null}
      <Box flex="1" minW="0" py="1.5">
        {action.label}
        {reason ? (
          <Text fontSize="12px" lineHeight="16px" color="fg.muted">
            {reason}
          </Text>
        ) : null}
      </Box>
    </>
  );

  // Not `disabled`: the keyboard must still reach it, and so the reason.
  if (reason !== undefined) {
    return (
      <Menu.Item value={action.key} aria-disabled closeOnSelect={false} color="fg.muted" cursor="default">
        {content}
      </Menu.Item>
    );
  }
  const color = danger ? "danger.fg" : undefined;
  return action.href ? (
    <Menu.Item value={action.key} color={color} asChild>
      <a href={action.href} target="_blank" rel="noreferrer">
        {content}
      </a>
    </Menu.Item>
  ) : (
    <Menu.Item value={action.key} color={color} onSelect={action.onSelect}>
      {content}
    </Menu.Item>
  );
}
