import { Box, Flex, NativeSelect, Stack, Text, VisuallyHidden } from "@chakra-ui/react";
import { keyframes } from "@emotion/react";
import { isApiErrorCode } from "@narriflow/api-client";
import { Button } from "@narriflow/ui/components/button";
import { type AdminPage, type AdminSort, type AdminSortDirection, parseAdminSort } from "@narriflow/validators/admin/list";
import { API_PLATFORM_ERROR_CODES } from "@narriflow/validators/api/errors";
import type { LinkProps } from "@tanstack/react-router";
import { type RowData, useTable } from "@tanstack/react-table";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { toggleSort } from "../../lib/sort";
import { useStoredState } from "../../lib/storage";
import type { ListState } from "../../lib/use-list-query";
import { ErrorState } from "../error-state";
import { FilterChip } from "../filters/filter-chip";
import { ListToolbar } from "../filters/list-toolbar";
import { type FilterDefinition, SEARCHABLE_FROM } from "../filters/types";
import type { PresetView } from "../filters/views-menu";
import { ColumnMenu } from "./column-menu";
import { ACTIONS_COLUMN, type ResourceColumn, resourceFeatures } from "./columns";
import { columnVisibility, shownRange } from "./layout";
import { ListTable } from "./list-table";
import { useScrollEdges } from "./use-scroll-edges";

/** The part of a `useQuery` result the list reads. */
export interface PageResult<Row> {
  data: AdminPage<Row> | undefined;
  error: unknown;
  isPending: boolean;
  isFetching: boolean;
  /** The rows answer the last filter or page while the new ones load. */
  isPlaceholderData: boolean;
  refetch(): unknown;
}

export interface ResourceListProps<Row extends RowData> {
  /** Stable name of this list; column choices and saved views are kept under it. */
  id: string;
  /** What the rows are, for screen readers: "Workspaces". */
  label: string;
  /** Shows `label` as a heading: a list that is one part of a page. */
  titled?: boolean;
  /** The rows inside a sentence, when lowercasing `label` does not read well. */
  noun?: string;
  /** From `createResourceColumns`. Keep the array stable between renders. */
  columns: ResourceColumn<Row>[];
  list: ListState;
  result: PageResult<Row>;
  getRowId(row: Row): string;
  /** Where a row leads. Without it rows are not links. */
  rowLink?(row: Row): LinkProps;
  /** When there is nothing at all, filters aside. */
  empty: { title: string; description?: string; action?: ReactNode };
  /** Short: "Name, email or ID". No placeholder, no search, filters or views. */
  searchPlaceholder?: string;
  /** Everything the search reads, when the placeholder leaves some out. */
  searchHint?: string;
  filters?: readonly FilterDefinition[];
  views?: readonly PresetView[];
  /** A narrowing the filters do not cover, shown beside their chips. */
  chips?: ReactNode;
  /** Instead of "No … match these filters", when the list can say something better. */
  unmatched?: { title: string; action?: ReactNode };
}

const hiddenSchema = z.record(z.string(), z.boolean());
const NO_HIDDEN: Record<string, boolean> = {};
const NO_ROWS: never[] = [];
const NO_FILTERS: readonly FilterDefinition[] = [];
const NO_VIEWS: readonly PresetView[] = [];
const PAGE_SIZES = [10, 25, 50, 100];

/** One panel: views, search and filters, the table, and paging. */
export function ResourceList<Row extends RowData>({
  id,
  label,
  titled = false,
  noun = label.toLowerCase(),
  columns,
  list,
  result,
  getRowId,
  rowLink,
  empty,
  searchPlaceholder,
  searchHint,
  filters = NO_FILTERS,
  views = NO_VIEWS,
  chips,
  unmatched,
}: ResourceListProps<Row>) {
  const [chosen, setChosen] = useStoredState(`columns:${id}`, hiddenSchema, NO_HIDDEN);
  const visibility = useMemo(() => columnVisibility(columns, chosen), [columns, chosen]);
  const rows = result.data?.items ?? (NO_ROWS as Row[]);
  const table = useTable({
    features: resourceFeatures,
    columns,
    data: rows,
    getRowId: (row: Row) => getRowId(row),
    state: { columnVisibility: visibility },
  });
  const [boxRef, edges] = useScrollEdges();
  const panel = useRef<HTMLDivElement>(null);
  // The filter whose editor is open. It shows as a chip even before it has a value.
  const [editing, setEditing] = useState<string | null>(null);

  const search = list.search as Record<string, unknown>;
  const sort = (list.query as { sort?: AdminSort }).sort;
  const sortedBy = sort ? parseAdminSort(sort) : null;
  const shown = filters.filter((filter) => search[filter.key] !== undefined || editing === filter.key);
  const leaf = table.getAllLeafColumns();
  const nameOf = (column: (typeof leaf)[number]) => {
    const { header, meta } = column.columnDef;
    return meta?.label ?? (typeof header === "string" ? header : column.id);
  };
  // The identity and the row menu are always there.
  const toggleable = leaf.slice(1).filter((column) => column.id !== ACTIONS_COLUMN);
  const sorts = leaf.flatMap((column) => {
    const meta = column.columnDef.meta;
    return meta?.sortField ? [{ field: meta.sortField, first: meta.sortFirst, label: nameOf(column) }] : [];
  });
  const sortBy = (field: string, first?: AdminSortDirection) => list.update({ sort: toggleSort(sort, field, first) });

  const failed = Boolean(result.error) && !result.data;
  const none = !failed && !result.isPending && rows.length === 0;
  const paged = list.hasPreviousPage || Boolean(result.data?.nextCursor);
  const { limit } = list.query as { limit: number };
  // Below the smallest page, no size would show anything else.
  const sized = rows.length > PAGE_SIZES[0]!;
  const stale = result.isPlaceholderData;

  /** A new page starts at its first row, even when the last one was scrolled past. */
  function turn(go: () => void) {
    go();
    requestAnimationFrame(() => {
      if (panel.current && panel.current.getBoundingClientRect().top < 0) panel.current.scrollIntoView({ block: "start" });
    });
  }

  /** Closing a filter that was never set removes its chip; the focus goes back to Filter. */
  function edit(filter: FilterDefinition, open: boolean) {
    setEditing(open ? filter.key : null);
    if (open || search[filter.key] !== undefined) return;
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) panel.current?.querySelector<HTMLElement>("[data-filter-trigger]")?.focus();
    });
  }

  return (
    <Box
      ref={panel}
      position="relative"
      minW="0"
      bg="bg.panel"
      borderWidth="1px"
      borderColor="border.card"
      borderRadius="l2"
      // `clip`, not `hidden`: a hidden box would keep the header from sticking.
      overflow="clip"
    >
      {result.isFetching && !result.isPending ? <Progress /> : null}
      <ListToolbar
        id={id}
        title={titled ? label : undefined}
        list={list}
        search={searchPlaceholder ? { placeholder: searchPlaceholder, hint: searchHint } : undefined}
        filters={filters.length > 0 ? filters.filter((filter) => !shown.includes(filter)) : undefined}
        searchableFilters={filters.length > SEARCHABLE_FROM}
        views={views}
        sorts={sorts}
        sort={sort}
        onSort={(option) => sortBy(option.field, option.first)}
        onPickFilter={setEditing}
        columns={
          toggleable.length > 0 ? (
            <ColumnMenu
              columns={toggleable.map((column) => ({
                id: column.id,
                label: nameOf(column),
                visible: visibility[column.id] !== false,
              }))}
              onToggle={(columnId, visible) => setChosen({ ...chosen, [columnId]: visible })}
            />
          ) : null
        }
      />
      {shown.length > 0 || chips ? (
        <Flex wrap="wrap" align="center" gap="2" px="4" py="2" borderBottomWidth="1px" borderColor="border.subtle">
          {chips}
          {shown.map((filter) => (
            <FilterChip
              key={filter.key}
              filter={filter}
              value={search[filter.key]}
              open={editing === filter.key}
              onOpenChange={(open) => edit(filter, open)}
              onChange={(value) => {
                if (value === undefined) setEditing(null);
                list.update({ [filter.key]: value });
              }}
            />
          ))}
          {/* With no rows the body offers the same, so it is not offered twice. */}
          {shown.length > 0 && list.filtered && !none ? (
            <Button size="xs" variant="ghost" onClick={() => list.clearFilters()}>
              Clear
            </Button>
          ) : null}
        </Flex>
      ) : null}
      {result.error && result.data ? <StaleNotice onRetry={() => void result.refetch()} /> : null}

      {failed ? (
        isApiErrorCode(result.error, API_PLATFORM_ERROR_CODES.invalidCursor) ? (
          <Message title="This page link is no longer valid">
            {/* An update with no change drops the cursor and keeps the filters. */}
            <Button size="xs" variant="outline" onClick={() => list.update({})}>
              Go to the first page
            </Button>
          </Message>
        ) : (
          <ErrorState error={result.error} onRetry={() => void result.refetch()} />
        )
      ) : none && !list.filtered && !list.hasPreviousPage ? (
        <Message title={empty.title} description={empty.description}>
          {empty.action}
        </Message>
      ) : (
        <ListTable
          table={table}
          label={label}
          pending={result.isPending}
          stale={stale}
          busy={result.isFetching}
          edges={edges}
          boxRef={boxRef}
          sortedBy={sortedBy}
          onSort={sortBy}
          rowLink={rowLink}
        >
          {none ? <NoMatch noun={noun} list={list} unmatched={unmatched} /> : null}
        </ListTable>
      )}

      {!failed && !result.isPending && (paged || sized) ? (
        <Flex align="center" justify="space-between" gap="3" minH="11" px="4" borderTopWidth="1px" borderColor="border.subtle">
          <Flex align="center" gap="3" minW="0">
            <Text fontSize="12px" color="fg.muted" fontVariantNumeric="tabular-nums" whiteSpace="nowrap" aria-live="polite">
              {shownRange(list.offset, rows.length)}
            </Text>
            <PageSize value={limit} onChange={(next) => list.update({ limit: next })} />
          </Flex>
          {paged ? (
            <Flex gap="2">
              <Button size="xs" variant="outline" disabled={stale || !list.hasPreviousPage} onClick={() => turn(list.previousPage)}>
                <ChevronLeft size={14} aria-hidden />
                <Text as="span" srOnly={{ base: true, sm: false }}>
                  Previous
                </Text>
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={stale || !result.data?.nextCursor}
                onClick={() => {
                  const cursor = result.data?.nextCursor;
                  if (cursor) turn(() => list.nextPage(cursor, rows.length));
                }}
              >
                <Text as="span" srOnly={{ base: true, sm: false }}>
                  Next
                </Text>
                <ChevronRight size={14} aria-hidden />
              </Button>
            </Flex>
          ) : null}
        </Flex>
      ) : (
        <VisuallyHidden aria-live="polite">{result.isPending || failed ? "" : `${rows.length} shown`}</VisuallyHidden>
      )}
    </Box>
  );
}

function PageSize({ value, onChange }: { value: number; onChange(limit: number): void }) {
  // A link can ask for another size; the control still says what is in force.
  const sizes = PAGE_SIZES.includes(value) ? PAGE_SIZES : [...PAGE_SIZES, value].sort((a, b) => a - b);
  return (
    <Flex as="label" align="center" gap="1.5">
      <Text as="span" fontSize="12px" color="fg.muted" srOnly={{ base: true, sm: false }}>
        Rows
      </Text>
      <NativeSelect.Root size="xs" width="auto">
        <NativeSelect.Field aria-label="Rows per page" value={value} onChange={(event) => onChange(Number(event.target.value))}>
          {sizes.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </NativeSelect.Field>
        <NativeSelect.Indicator />
      </NativeSelect.Root>
    </Flex>
  );
}

/** The search or the filters left nothing. */
function NoMatch({ noun, list, unmatched }: { noun: string; list: ListState; unmatched: ResourceListProps<never>["unmatched"] }) {
  if (!list.filtered) {
    return (
      <Message title="Nothing on this page">
        <Button size="xs" variant="outline" onClick={() => list.update({})}>
          Go to the first page
        </Button>
      </Message>
    );
  }
  if (unmatched) return <Message title={unmatched.title}>{unmatched.action}</Message>;
  const search = list.search as Record<string, unknown>;
  const onlyText = Object.keys(search).every((key) => key === "q" || key === "sort" || key === "limit" || key === "cursor");
  const q = search.q as string | undefined;
  return (
    <Message title={q ? `No ${noun} match “${q}”` : `No ${noun} match these filters`}>
      <Button size="xs" variant="outline" onClick={() => list.clearFilters()}>
        {onlyText ? "Clear search" : "Clear filters"}
      </Button>
    </Message>
  );
}

/** A short block where rows would be. */
function Message({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return (
    <Stack align="center" justify="center" textAlign="center" gap="3" minH="36" px="4" py="6">
      <Stack gap="1" maxW="44ch">
        <Text fontSize="13px" fontWeight="500" overflowWrap="anywhere">
          {title}
        </Text>
        {description ? (
          <Text fontSize="13px" color="fg.muted">
            {description}
          </Text>
        ) : null}
      </Stack>
      {children}
    </Stack>
  );
}

const slide = keyframes({ from: { transform: "translateX(-100%)" }, to: { transform: "translateX(400%)" } });

/** A refresh leaves the rows readable and says so with a line at the top. */
function Progress() {
  return (
    <Box position="absolute" top="0" insetX="0" h="0.5" zIndex={4} overflow="hidden" aria-hidden>
      <Box
        h="full"
        w="1/4"
        bg="accent.solid"
        animation={`${slide} 1.1s ease-in-out infinite`}
        _motionReduce={{ animation: "none", w: "full" }}
      />
    </Box>
  );
}

function StaleNotice({ onRetry }: { onRetry(): void }) {
  return (
    <Flex role="alert" align="center" justify="space-between" gap="3" px="4" py="2" bg="warning.subtle" color="warning.fg" fontSize="13px">
      <Text>These rows could not be refreshed and may be out of date.</Text>
      <Button size="xs" variant="outline" onClick={onRetry}>
        Retry
      </Button>
    </Flex>
  );
}
