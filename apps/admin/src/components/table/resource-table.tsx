import { Box, Card, Flex, Table, Text } from "@chakra-ui/react";
import { isApiErrorCode } from "@narriflow/api-client";
import { type AdminPage, type AdminSort, parseAdminSort } from "@narriflow/validators/admin/list";
import { API_PLATFORM_ERROR_CODES } from "@narriflow/validators/api/errors";
import { Button } from "@narriflow/ui/components/button";
import { EmptyState } from "@narriflow/ui/components/empty-state";
import { Bone } from "@narriflow/ui/components/page-loading";
import { Link, type LinkProps, useNavigate, useRouter } from "@tanstack/react-router";
import { type RowData, useTable } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Inbox, SearchX } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { z } from "zod";
import { toggleSort } from "../../lib/sort";
import { useStoredState } from "../../lib/storage";
import type { ListState } from "../../lib/use-list-query";
import { ErrorState } from "../error-state";
import { ColumnMenu } from "./column-menu";
import { type ResourceColumn, resourceFeatures } from "./columns";
import { moveRowFocus } from "./row-focus";

/** The part of a `useQuery` result the table reads. */
export interface PageResult<Row> {
  data: AdminPage<Row> | undefined;
  error: unknown;
  isPending: boolean;
  isFetching: boolean;
  /** The rows answer the last filter or page while the new ones load. */
  isPlaceholderData: boolean;
  refetch(): unknown;
}

export interface ResourceTableProps<Row extends RowData> {
  /** Stable name of this table; column choices are remembered under it. */
  id: string;
  /** What the rows are, for screen readers: "Workspaces". */
  label: string;
  /** From `createResourceColumns`. Keep the array stable between renders. */
  columns: ResourceColumn<Row>[];
  list: Pick<ListState, "query" | "filtered" | "update" | "clearFilters" | "hasPreviousPage" | "nextPage" | "previousPage">;
  result: PageResult<Row>;
  getRowId(row: Row): string;
  /** Where a row leads. Without it rows are not links. */
  rowLink?(row: Row): LinkProps;
  empty: { title: string; description?: string; action?: ReactNode };
}

const hiddenSchema = z.record(z.string(), z.boolean());
const NO_HIDDEN: Record<string, boolean> = {};
const NO_ROWS: never[] = [];
const INTERACTIVE = "a, button, input, label, select, textarea, [role='menuitem']";
const PINNED = { base: "sticky", md: "static" } as const;

export function ResourceTable<Row extends RowData>({
  id,
  label,
  columns,
  list,
  result,
  getRowId,
  rowLink,
  empty,
}: ResourceTableProps<Row>) {
  const navigate = useNavigate();
  const router = useRouter();
  const [visibility, setVisibility] = useStoredState(`columns:${id}`, hiddenSchema, NO_HIDDEN);
  const rows = result.data?.items ?? (NO_ROWS as Row[]);
  const table = useTable({
    features: resourceFeatures,
    columns,
    data: rows,
    getRowId: (row: Row) => getRowId(row),
    state: { columnVisibility: visibility },
    onColumnVisibilityChange: (updater) =>
      setVisibility(typeof updater === "function" ? updater(visibility) : updater),
  });
  const sort = (list.query as { sort?: AdminSort }).sort;
  const active = sort ? parseAdminSort(sort) : null;
  const toggleable = table.getAllLeafColumns().slice(1);
  const headers = table.getHeaderGroups().at(-1)?.headers ?? [];
  const tableRows = table.getRowModel().rows;

  function open(event: MouseEvent, row: Row) {
    if (!rowLink || (event.target as Element).closest(INTERACTIVE)) return;
    // Selecting text to copy it is not a click.
    if (window.getSelection()?.toString()) return;
    const link = rowLink(row);
    if (event.metaKey || event.ctrlKey) {
      window.open(router.buildLocation(link as never).href, "_blank", "noopener");
      return;
    }
    void navigate(link as never);
  }

  const stale = result.isPlaceholderData;

  if (result.error && !result.data) {
    return (
      <Card.Root>
        {isApiErrorCode(result.error, API_PLATFORM_ERROR_CODES.invalidCursor) ? (
          <EmptyState
            icon={<SearchX />}
            title="This page link is no longer valid"
            action={
              // An update with no change drops the cursor and keeps the filters.
              <Button size="sm" variant="outline" onClick={() => list.update({})}>
                Go to the first page
              </Button>
            }
          />
        ) : (
          <ErrorState error={result.error} onRetry={() => void result.refetch()} />
        )}
      </Card.Root>
    );
  }

  if (!result.isPending && rows.length === 0) {
    return list.filtered || list.hasPreviousPage ? (
      <EmptyState
        icon={<SearchX />}
        title="No results match these filters"
        action={
          <Button size="sm" variant="outline" onClick={() => list.clearFilters()}>
            Clear filters
          </Button>
        }
      />
    ) : (
      <EmptyState icon={<Inbox />} title={empty.title} description={empty.description} action={empty.action} />
    );
  }

  return (
    <Card.Root minW="0" overflow="hidden">
      {result.error ? <StaleNotice onRetry={() => void result.refetch()} /> : null}
      <Table.ScrollArea
        maxH="calc(100dvh - 260px)"
        minH="0"
        tabIndex={0}
        role="region"
        aria-label={label}
        aria-busy={result.isFetching}
      >
        <Table.Root size="sm" stickyHeader interactive={Boolean(rowLink)} fontSize="13px">
          <Table.Caption srOnly>{label}</Table.Caption>
          <Table.Header>
            <Table.Row bg="bg.panel">
              {headers.map((header, index) => {
                const meta = header.column.columnDef.meta;
                const sortField = meta?.sortField;
                const direction = sortField && active?.field === sortField ? active.direction : null;
                const Arrow = direction === "asc" ? ArrowUp : direction === "desc" ? ArrowDown : ArrowUpDown;
                return (
                  <Table.ColumnHeader
                    key={header.id}
                    textAlign={meta?.align ?? "start"}
                    whiteSpace="nowrap"
                    bg="bg.panel"
                    py="2"
                    position={index === 0 ? PINNED : undefined}
                    insetStart={index === 0 ? "0" : undefined}
                    zIndex={index === 0 ? 2 : undefined}
                    aria-sort={direction ? (direction === "asc" ? "ascending" : "descending") : undefined}
                  >
                    {sortField ? (
                      <Button
                        type="button"
                        variant="plain"
                        size="xs"
                        h="auto"
                        minW="0"
                        px="0"
                        fontSize="inherit"
                        color={direction ? "fg" : "fg.muted"}
                        onClick={() => list.update({ sort: toggleSort(sort, sortField, meta.sortFirst) })}
                      >
                        <table.FlexRender header={header} />
                        <Arrow size={12} aria-hidden />
                      </Button>
                    ) : (
                      <table.FlexRender header={header} />
                    )}
                  </Table.ColumnHeader>
                );
              })}
            </Table.Row>
          </Table.Header>
          <Table.Body onKeyDown={moveRowFocus} inert={stale} opacity={stale ? 0.5 : undefined}>
            {result.isPending
              ? Array.from({ length: 8 }, (_, row) => (
                  <Table.Row key={row} bg="transparent">
                    {headers.map((header) => (
                      <Table.Cell key={header.id} py="2.5">
                        <Bone h="4" w="full" maxW="32" />
                      </Table.Cell>
                    ))}
                  </Table.Row>
                ))
              : tableRows.map((row) => (
                  <Table.Row
                    key={row.id}
                    bg="transparent"
                    cursor={rowLink ? "pointer" : undefined}
                    onClick={(event) => open(event, row.original)}
                  >
                    {row.getVisibleCells().map((cell, index) => (
                      <Table.Cell
                        key={cell.id}
                        py="2"
                        textAlign={cell.column.columnDef.meta?.align ?? "start"}
                        fontVariantNumeric="tabular-nums"
                        position={index === 0 ? PINNED : undefined}
                        insetStart={index === 0 ? "0" : undefined}
                        zIndex={index === 0 ? 1 : undefined}
                        bg={index === 0 ? { base: "bg.panel", md: "transparent" } : undefined}
                        maxW="320px"
                        truncate
                      >
                        {index === 0 && rowLink ? (
                          <Box asChild fontWeight="500">
                            <Link {...rowLink(row.original)} data-row-link="">
                              <table.FlexRender cell={cell} />
                            </Link>
                          </Box>
                        ) : (
                          <table.FlexRender cell={cell} />
                        )}
                      </Table.Cell>
                    ))}
                  </Table.Row>
                ))}
          </Table.Body>
        </Table.Root>
      </Table.ScrollArea>
      <Flex justify="space-between" align="center" gap="3" wrap="wrap" px="3" py="2" borderTopWidth="1px" borderColor="border.subtle">
        <ColumnMenu
          columns={toggleable.map((column) => {
            const header = column.columnDef.header;
            return {
              id: column.id,
              label: column.columnDef.meta?.label ?? (typeof header === "string" ? header : column.id),
              visible: visibility[column.id] !== false,
            };
          })}
          onToggle={(columnId, visible) => setVisibility({ ...visibility, [columnId]: visible })}
        />
        <Flex align="center" gap="2" marginStart="auto">
          <Text fontSize="12px" color="fg.muted" aria-live="polite">
            {result.isFetching ? "Loading…" : `${rows.length} shown`}
          </Text>
          <Button size="xs" variant="outline" disabled={stale || !list.hasPreviousPage} onClick={() => list.previousPage()}>
            <ChevronLeft size={14} aria-hidden />
            Previous
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={stale || !result.data?.nextCursor}
            onClick={() => result.data?.nextCursor && list.nextPage(result.data.nextCursor)}
          >
            Next
            <ChevronRight size={14} aria-hidden />
          </Button>
        </Flex>
      </Flex>
    </Card.Root>
  );
}

function StaleNotice({ onRetry }: { onRetry(): void }) {
  return (
    <Flex role="alert" align="center" justify="space-between" gap="3" px="3" py="2" bg="warning.subtle" color="warning.fg" fontSize="13px">
      <Text>These rows could not be refreshed and may be out of date.</Text>
      <Button size="xs" variant="outline" onClick={onRetry}>
        Retry
      </Button>
    </Flex>
  );
}
