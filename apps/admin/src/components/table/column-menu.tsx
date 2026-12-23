import { Menu, Portal } from "@chakra-ui/react";
import { IconButton } from "@narriflow/ui/components/button";
import { Columns3 } from "lucide-react";

export interface ToggleColumn {
  id: string;
  label: string;
  visible: boolean;
}

export function ColumnMenu({ columns, onToggle }: { columns: readonly ToggleColumn[]; onToggle(id: string, visible: boolean): void }) {
  return (
    <Menu.Root closeOnSelect={false} positioning={{ placement: "bottom-end" }}>
      <Menu.Trigger asChild>
        <IconButton size="sm" variant="ghost" aria-label="Columns" title="Columns">
          <Columns3 size={16} aria-hidden />
        </IconButton>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content maxH="80" overflowY="auto">
            <Menu.ItemGroup>
              <Menu.ItemGroupLabel>Columns</Menu.ItemGroupLabel>
              {columns.map((column) => (
                <Menu.CheckboxItem
                  key={column.id}
                  value={column.id}
                  checked={column.visible}
                  onCheckedChange={(checked) => onToggle(column.id, checked)}
                >
                  <Menu.ItemText flex="1">{column.label}</Menu.ItemText>
                  <Menu.ItemIndicator />
                </Menu.CheckboxItem>
              ))}
            </Menu.ItemGroup>
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}
