import { Flex, Menu, Portal } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { ListFilter } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { ListState } from "../../lib/use-list-query";
import { FilterChip } from "./filter-chip";
import { SearchField } from "./search-field";
import type { FilterDefinition } from "./types";
import { type PresetView, ViewsMenu } from "./views-menu";

export interface FilterBarProps {
  /** Stable name of this list; saved views are kept under it. */
  id: string;
  list: Pick<ListState, "search" | "filtered" | "update" | "set" | "clearFilters">;
  /** Say what can be searched: "Search by name, email or ID". */
  searchPlaceholder: string;
  filters: readonly FilterDefinition[];
  views?: readonly PresetView[];
  /** Page actions, right-aligned. */
  children?: ReactNode;
}

const NO_VIEWS: readonly PresetView[] = [];

export function FilterBar({ id, list, searchPlaceholder, filters, views = NO_VIEWS, children }: FilterBarProps) {
  const search = list.search as Record<string, unknown>;
  // The filter whose editor is open. It shows as a chip even before it has a value.
  const [editing, setEditing] = useState<string | null>(null);
  const shown = filters.filter((filter) => search[filter.key] !== undefined || editing === filter.key);
  const available = filters.filter((filter) => !shown.includes(filter));

  return (
    <Flex gap="2" wrap="wrap" align="center">
      <SearchField
        value={(search.q as string | undefined) ?? ""}
        placeholder={searchPlaceholder}
        onChange={(q) => list.update({ q: q || undefined }, { replace: true })}
      />
      {shown.map((filter) => (
        <FilterChip
          key={filter.key}
          filter={filter}
          value={search[filter.key]}
          open={editing === filter.key}
          onOpenChange={(open) => setEditing(open ? filter.key : null)}
          onChange={(value) => {
            if (value === undefined) setEditing(null);
            list.update({ [filter.key]: value });
          }}
        />
      ))}
      {available.length > 0 ? (
        <Menu.Root positioning={{ placement: "bottom-start" }}>
          <Menu.Trigger asChild>
            <Button size="sm" variant="outline">
              <ListFilter size={14} aria-hidden />
              Add filter
            </Button>
          </Menu.Trigger>
          <Portal>
            <Menu.Positioner>
              <Menu.Content>
                {available.map((filter) => (
                  // Opened after the menu has given focus back, or it closes at once.
                  <Menu.Item key={filter.key} value={filter.key} onSelect={() => setTimeout(() => setEditing(filter.key), 0)}>
                    {filter.label}
                  </Menu.Item>
                ))}
              </Menu.Content>
            </Menu.Positioner>
          </Portal>
        </Menu.Root>
      ) : null}
      {list.filtered ? (
        <Button size="sm" variant="ghost" onClick={() => list.clearFilters()}>
          Clear all
        </Button>
      ) : null}
      <ViewsMenu id={id} presets={views} search={search} onApply={list.set} />
      {children ? (
        <Flex gap="2" marginStart="auto">
          {children}
        </Flex>
      ) : null}
    </Flex>
  );
}
