import { Box, Flex, Heading, Menu, Portal } from "@chakra-ui/react";
import { IconButton } from "@narriflow/ui/components/button";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { type AdminSort, type AdminSortDirection, parseAdminSort } from "@narriflow/validators/admin/list";
import { ArrowDown, ArrowDownUp, ArrowUp } from "lucide-react";
import { type ReactNode, useState } from "react";
import { matchesView } from "../../lib/saved-views";
import { useScrollEdges } from "../table/use-scroll-edges";
import type { ListState } from "../../lib/use-list-query";
import { FilterMenu } from "./filter-menu";
import { SearchField } from "./search-field";
import type { FilterDefinition } from "./types";
import { type PresetView, ViewsMenu } from "./views-menu";

/** More presets than this and the rest move into the Views menu. */
const MAX_TABS = 5;

export interface SortOption {
  field: string;
  first?: AdminSortDirection;
  label: string;
}

export function ListToolbar({
  id,
  title,
  list,
  search,
  filters,
  searchableFilters,
  views,
  sorts,
  sort,
  onSort,
  onPickFilter,
  columns,
}: {
  id: string;
  /** Names the list where the page does not. */
  title?: string;
  list: Pick<ListState, "search" | "update" | "set">;
  /** Saved views need a search, and a page of their own. */
  search?: { placeholder: string; hint?: string };
  /** Filters not yet set. `undefined` when the list has none at all. */
  filters?: readonly FilterDefinition[];
  searchableFilters: boolean;
  views: readonly PresetView[];
  sorts: readonly SortOption[];
  sort: AdminSort | undefined;
  onSort(option: SortOption): void;
  onPickFilter(key: string): void;
  columns: ReactNode;
}) {
  const current = list.search as Record<string, unknown>;
  const tabs = views.slice(0, MAX_TABS);
  const rest = views.slice(MAX_TABS);
  const tab = tabs.find((view) => matchesView(current, view.search));
  // A view replaces the search, with whatever was still being typed.
  const [applied, setApplied] = useState(0);
  const apply = (next: Record<string, unknown>) => {
    setApplied((count) => count + 1);
    list.set(next);
  };
  const savedViews = search && !title ? <ViewsMenu id={id} presets={rest} search={current} onApply={apply} /> : null;
  const active = sort ? parseAdminSort(sort) : null;
  // A strip cut off on a phone fades where more views are.
  const [stripRef, strip] = useScrollEdges();
  const mask = strip.end ? "linear-gradient(to right, black calc(100% - 32px), transparent)" : undefined;
  // The column menu is not worth a band of its own; a phone sorts from here too.
  const needed = Boolean(title || search || filters) || tabs.length > 0;
  const onPhone = needed || sorts.length > 0;

  return (
    <Box
      display={{ base: onPhone ? "block" : "none", md: needed ? "block" : "none" }}
      css={{ containerType: "inline-size" }}
      borderBottomWidth="1px"
      borderColor="border.subtle"
    >
      <Flex wrap="wrap" align="center" gap="2" px="4" py="3">
        {title ? (
          <Heading as="h2" flex={{ base: search ? "1 0 100%" : "1 0 auto", md: "1 0 auto" }} fontSize="14px" lineHeight="20px" fontWeight="600" letterSpacing="0">
            {title}
          </Heading>
        ) : null}
        {tabs.length > 0 ? (
          <>
            <Box
              ref={stripRef}
              flex={{ base: "1 1 0", md: "0 1 auto" }}
              minW="0"
              overflowX="auto"
              maskImage={mask}
              css={{ scrollbarWidth: "none", "&::-webkit-scrollbar": { display: "none" } }}
            >
              <SegmentedControl
                aria-label="Views"
                value={tab?.name ?? null}
                items={tabs.map((view) => ({ value: view.name, label: view.name }))}
                css={{ "& [data-part=item]": { whiteSpace: "nowrap" } }}
                onValueChange={(name) => {
                  const next = tabs.find((view) => view.name === name);
                  if (next) apply(next.search);
                }}
              />
            </Box>
            {savedViews}
          </>
        ) : null}
        <Flex
          align="center"
          gap="2"
          flex={title ? { base: search ? "1 1 100%" : "0 1 auto", md: "0 1 auto" } : "1 1 auto"}
          minW="0"
          justify={tabs.length > 0 ? "flex-end" : "flex-start"}
          css={tabs.length > 0 ? { "@container (max-width: 1039px)": { flexBasis: "100%", justifyContent: "flex-start" } } : undefined}
        >
          {search ? (
            <SearchField
              key={applied}
              value={(current.q as string | undefined) ?? ""}
              placeholder={search.placeholder}
              hint={search.hint}
              onChange={(q) => list.update({ q: q || undefined }, { replace: true })}
            />
          ) : null}
          {filters ? <FilterMenu filters={filters} searchable={searchableFilters} onPick={onPickFilter} /> : null}
          {tabs.length === 0 ? savedViews : null}
          {sorts.length > 0 ? (
            <Menu.Root positioning={{ placement: "bottom-end" }}>
              <Menu.Trigger asChild>
                <IconButton size="sm" variant="outline" aria-label="Sort" display={{ base: "inline-flex", md: "none" }}>
                  <ArrowDownUp size={14} aria-hidden />
                </IconButton>
              </Menu.Trigger>
              <Portal>
                <Menu.Positioner>
                  <Menu.Content>
                    <Menu.ItemGroup>
                      <Menu.ItemGroupLabel>Sort by</Menu.ItemGroupLabel>
                      {sorts.map((option) => {
                        const direction = active?.field === option.field ? active.direction : null;
                        const Arrow = direction === "asc" ? ArrowUp : ArrowDown;
                        return (
                          <Menu.Item key={option.field} value={option.field} onSelect={() => onSort(option)}>
                            <Menu.ItemText flex="1">{option.label}</Menu.ItemText>
                            {direction ? <Arrow size={14} aria-label={direction === "asc" ? "Ascending" : "Descending"} /> : null}
                          </Menu.Item>
                        );
                      })}
                    </Menu.ItemGroup>
                  </Menu.Content>
                </Menu.Positioner>
              </Portal>
            </Menu.Root>
          ) : null}
          {columns ? (
            <Box display={{ base: "none", md: "block" }} marginStart="auto" css={tabs.length > 0 ? { "@container (min-width: 1040px)": { marginInlineStart: "0" } } : undefined}>
              {columns}
            </Box>
          ) : null}
        </Flex>
      </Flex>
    </Box>
  );
}
