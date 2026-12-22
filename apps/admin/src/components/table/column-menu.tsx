import { Menu, Portal } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { Columns3 } from "lucide-react";

export interface ToggleColumn {
  id: string;
  label: string;
  visible: boolean;
}

export function ColumnMenu({ columns, onToggle }: { columns: readonly ToggleColumn[]; onToggle(id: string, visible: boolean): void }) {
  if (columns.length === 0) return null;
  return (
    <Menu.Root closeOnSelect={false}>
      <Menu.Trigger asChild>
        <Button size="xs" variant="ghost">
          <Columns3 size={14} aria-hidden />
          Columns
        </Button>
      </Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content>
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
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}
