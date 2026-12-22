import { Listbox, Menu, Popover, Portal, Text, useFilter, useListCollection } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { Input } from "@narriflow/ui/components/input";
import { ListFilter } from "lucide-react";
import { useState } from "react";
import type { FilterDefinition } from "./types";

/** Opened after the menu has given focus back, or the editor closes at once. */
const later = (run: () => void) => setTimeout(run, 0);

/** The Filter button. `filters` are those not yet set. */
export function FilterMenu({
  filters,
  searchable,
  onPick,
}: {
  filters: readonly FilterDefinition[];
  /** The list has many filters. Set by the list, so the menu does not change shape as they are used. */
  searchable: boolean;
  onPick(key: string): void;
}) {
  const trigger = (
    <Button data-filter-trigger="" size="sm" variant="outline" flexShrink={0} disabled={filters.length === 0} px={{ base: "2.5", md: "3" }}>
      <ListFilter size={14} aria-hidden />
      <Text as="span" srOnly={{ base: true, md: false }}>
        Filter
      </Text>
    </Button>
  );
  if (searchable) return <SearchableFilters trigger={trigger} filters={filters} onPick={onPick} />;
  return (
    <Menu.Root positioning={{ placement: "bottom-start" }}>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Portal>
        <Menu.Positioner>
          <Menu.Content>
            {filters.map((filter) => (
              <Menu.Item key={filter.key} value={filter.key} onSelect={() => later(() => onPick(filter.key))}>
                {filter.label}
              </Menu.Item>
            ))}
          </Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}

function SearchableFilters({
  trigger,
  filters,
  onPick,
}: {
  trigger: React.ReactElement;
  filters: readonly FilterDefinition[];
  onPick(key: string): void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root
      open={open}
      onOpenChange={(details) => setOpen(details.open)}
      positioning={{ placement: "bottom-start" }}
      lazyMount
      unmountOnExit
    >
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Portal>
        <Popover.Positioner>
          <Popover.Content aria-label="Filter by" w="56" p="1.5">
            <FilterList
              filters={filters}
              onPick={(key) => {
                setOpen(false);
                later(() => onPick(key));
              }}
            />
          </Popover.Content>
        </Popover.Positioner>
      </Portal>
    </Popover.Root>
  );
}

/** Mounted with the popover, so the search starts empty each time. */
function FilterList({ filters, onPick }: { filters: readonly FilterDefinition[]; onPick(key: string): void }) {
  const { contains } = useFilter({ sensitivity: "base" });
  const { collection, filter } = useListCollection({
    initialItems: filters.map((entry) => ({ value: entry.key, label: entry.label })),
    filter: contains,
  });
  return (
    <Listbox.Root collection={collection} onValueChange={(details) => details.value[0] && onPick(details.value[0])} gap="1">
      <Listbox.Input asChild autoHighlight onChange={(event) => filter(event.target.value)}>
        <Input size="xs" aria-label="Filter by" placeholder="Filter by" />
      </Listbox.Input>
      <Listbox.Content borderWidth="0" p="0" maxH="64" gap="0">
        {collection.items.map((item) => (
          <Listbox.Item key={item.value} item={item} minH="8" px="2" py="1" fontSize="13px" borderRadius="l1">
            <Listbox.ItemText>{item.label}</Listbox.ItemText>
          </Listbox.Item>
        ))}
        <Listbox.Empty px="2" py="2" fontSize="13px" color="fg.muted">
          No matches
        </Listbox.Empty>
      </Listbox.Content>
    </Listbox.Root>
  );
}
