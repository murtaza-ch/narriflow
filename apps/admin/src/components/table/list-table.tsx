import { Box, chakra, Flex, Stack, Table, VisuallyHidden } from "@chakra-ui/react";
import { Bone } from "@narriflow/ui/components/page-loading";
import type { AdminSortDirection } from "@narriflow/validators/admin/list";
import { Link, type LinkProps, useNavigate, useRouter } from "@tanstack/react-router";
import type { ReactTable, RowData } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { ACTIONS_COLUMN, type ResourceColumnMeta, resourceFeatures } from "./columns";
import { type PhoneSlot, phoneSlots } from "./layout";
import { moveRowFocus } from "./row-focus";
import type { ScrollEdges } from "./use-scroll-edges";

const INTERACTIVE = "a, button, input, label, select, textarea, [role='menuitem']";
const SKELETON_ROWS = 8;
/** Room a column takes while loading when it names no width of its own. */
const LOADING_WIDTH = "120px";
/** Laid over a pinned cell's own fill, so scrolled content stays hidden under it. */
const HOVER_FILL = "linear-gradient(var(--chakra-colors-bg-soft), var(--chakra-colors-bg-soft))";
/** The header's rule. A collapsed table border stays behind when the cell sticks. */
const HEADER_RULE = "inset 0 -1px 0 var(--chakra-colors-border-subtle)";

/** How one cell sits in a phone row, which is a wrapping flex line. */
const PHONE: Record<PhoneSlot, Record<string, string>> = {
  // Actions too wide to leave the name this much room move to their own line.
  identity: { display: "block", order: "1", flex: "1 1 0", minWidth: "9.5rem" },
  status: { display: "block", order: "2", flex: "0 0 auto", textAlign: "end" },
  actions: { display: "block", order: "3", flex: "0 0 auto", marginInlineStart: "auto" },
  detail: { display: "block", order: "5", flex: "0 1 auto", minWidth: "0", textAlign: "start" },
};

/** The phone layout of a cell, undone from `md` up. */
function phoneCss(slot: PhoneSlot | undefined, label: string | undefined) {
  const phone = slot ? PHONE[slot] : { display: "none" };
  return {
    "@media (max-width: 47.99rem)": {
      ...phone,
      padding: "0",
      borderWidth: "0",
      height: "auto",
      maxWidth: slot === "identity" ? "none" : "100%",
      // The link inside cuts its own text; the cell would cut its focus ring.
      ...(slot === "identity" ? { overflow: "visible" } : {}),
      ...(slot === "detail"
        ? {
            marginTop: "4px",
            fontSize: "12px",
            lineHeight: "16px",
            color: "var(--chakra-colors-fg-muted)",
            "& *": { color: "inherit" },
            ...(label ? { "&::before": { content: `"${label} "` } } : {}),
          }
        : {}),
    },
  };
}

export function ListTable<Row extends RowData>({
  table,
  label,
  pending,
  stale,
  busy,
  edges,
  boxRef,
  sortedBy,
  onSort,
  rowLink,
  children,
}: {
  table: ReactTable<typeof resourceFeatures, Row>;
  label: string;
  pending: boolean;
  /** The rows answer the last filter or page: kept readable, not usable. */
  stale: boolean;
  busy: boolean;
  edges: ScrollEdges;
  boxRef: (node: HTMLDivElement | null) => void;
  sortedBy: { field: string; direction: AdminSortDirection } | null;
  onSort(field: string, first?: AdminSortDirection): void;
  rowLink?(row: Row): LinkProps;
  /** Under the header when there is nothing to list. */
  children?: ReactNode;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const headers = table.getHeaderGroups().at(-1)?.headers ?? [];
  const rows = table.getRowModel().rows;
  const overflow = edges.overflowing;
  // A pinned row menu already marks the right edge; without one the edge fades.
  const fadeEnd = edges.end && !headers.some((header) => header.column.id === ACTIONS_COLUMN);

  function open(event: MouseEvent<HTMLElement>, row: Row) {
    if (!rowLink) return;
    const target = event.target as Element;
    // A dialog's events bubble through the row that renders it.
    if (!event.currentTarget.contains(target) || target.closest(INTERACTIVE)) return;
    // Selecting text to copy it is not a click.
    if (window.getSelection()?.toString()) return;
    const link = rowLink(row);
    if (event.metaKey || event.ctrlKey) {
      window.open(router.buildLocation(link as never).href, "_blank", "noopener");
      return;
    }
    void navigate(link as never);
  }

  /** The identity is pinned left and the row menu right while the table scrolls sideways. */
  function pinned(id: string, index: number, layer: number) {
    if (!overflow) return {};
    if (id === ACTIONS_COLUMN) {
      return {
        position: { md: "sticky" as const },
        right: "0",
        zIndex: layer,
        boxShadow: edges.end ? "inset 1px 0 0 var(--chakra-colors-border-muted)" : undefined,
      };
    }
    if (index === 0) {
      return {
        position: { md: "sticky" as const },
        left: "0",
        zIndex: layer,
        boxShadow: edges.start ? "inset -1px 0 0 var(--chakra-colors-border-muted)" : undefined,
      };
    }
    return {};
  }

  function widths(meta: ResourceColumnMeta | undefined, id: string, index: number) {
    if (id === ACTIONS_COLUMN) return { w: { md: "1%" } };
    const width = meta?.width ?? (pending && index > 0 ? LOADING_WIDTH : undefined);
    return width ? { w: { md: width }, minW: { md: width } } : {};
  }

  return (
    <Box position="relative">
      {fadeEnd ? (
        <Box
          aria-hidden
          display={{ base: "none", md: "block" }}
          position="absolute"
          insetY="0"
          right="0"
          w="8"
          zIndex={3}
          pointerEvents="none"
          bgGradient="to-r"
          gradientFrom="transparent"
          gradientTo="bg.panel"
        />
      ) : null}
    <Box
      ref={boxRef}
      overflowX={overflow ? "auto" : "visible"}
      // Only a box that scrolls needs a tab stop.
      tabIndex={overflow ? 0 : undefined}
      role="region"
      aria-label={label}
      aria-busy={busy}
    >
      <Table.Root
        role="table"
        size="sm"
        display={{ base: "block", md: "table" }}
        w="full"
        fontSize="13px"
        lineHeight="20px"
      >
        <Table.Caption srOnly>{label}</Table.Caption>
        <Table.Header role="rowgroup" display={{ base: "none", md: "table-header-group" }}>
          <Table.Row role="row" bg="transparent">
            {headers.map((header, index) => {
              const meta = header.column.columnDef.meta;
              const id = header.column.id;
              const end = meta?.align === "end";
              const sortField = meta?.sortField;
              const direction = sortField && sortedBy?.field === sortField ? sortedBy.direction : null;
              const Arrow = direction === "asc" ? ArrowUp : direction === "desc" ? ArrowDown : ArrowUpDown;
              const pin = pinned(id, index, 3);
              return (
                <Table.ColumnHeader
                  key={header.id}
                  role="columnheader"
                  h="9"
                  py="0"
                  px="3"
                  _first={{ ps: "4" }}
                  _last={{ pe: "4" }}
                  fontSize="12px"
                  lineHeight="16px"
                  whiteSpace="nowrap"
                  textAlign={meta?.align ?? "start"}
                  bg="bg.panel"
                  borderBottomWidth="0"
                  // Sticks to the page while the table has no scroll box of its own.
                  position="sticky"
                  top="var(--admin-sticky-top, 0px)"
                  zIndex={2}
                  aria-sort={direction ? (direction === "asc" ? "ascending" : "descending") : undefined}
                  {...widths(meta, id, index)}
                  {...pin}
                  boxShadow={pin.boxShadow ? `${HEADER_RULE}, ${pin.boxShadow}` : HEADER_RULE}
                >
                  {id === ACTIONS_COLUMN ? (
                    <VisuallyHidden>Actions</VisuallyHidden>
                  ) : sortField ? (
                    <chakra.button
                      type="button"
                      display="inline-flex"
                      flexDirection={end ? "row-reverse" : "row"}
                      alignItems="center"
                      gap="1"
                      h="6"
                      font="inherit"
                      color={direction ? "fg" : "fg.muted"}
                      cursor="pointer"
                      _hover={{ color: "fg" }}
                      css={{ "& [data-sort-hint]": { opacity: 0 }, "&:hover [data-sort-hint], &:focus-visible [data-sort-hint]": { opacity: 0.7 } }}
                      onClick={() => onSort(sortField, meta.sortFirst)}
                    >
                      <table.FlexRender header={header} />
                      <Box as="span" display="inline-flex" data-sort-hint={direction ? undefined : ""} aria-hidden>
                        <Arrow size={12} />
                      </Box>
                    </chakra.button>
                  ) : (
                    <table.FlexRender header={header} />
                  )}
                </Table.ColumnHeader>
              );
            })}
          </Table.Row>
        </Table.Header>
        <Table.Body
          role="rowgroup"
          display={{ base: "block", md: "table-row-group" }}
          onKeyDown={moveRowFocus}
          inert={stale}
          css={{ "& tr:last-of-type, & tr:last-of-type td": { borderBottomWidth: "0" } }}
        >
          {pending
            ? Array.from({ length: SKELETON_ROWS }, (_, row) => {
                const slots = phoneSlots(headers.map((header) => ({ id: header.column.id, meta: header.column.columnDef.meta })));
                return (
                  <PhoneRow key={row} aria-hidden>
                    {headers.map((header, index) => {
                      const meta = header.column.columnDef.meta;
                      const id = header.column.id;
                      return (
                        <BodyCell
                          key={header.id}
                          meta={meta}
                          css={phoneCss(slots.get(id), undefined)}
                          {...widths(meta, id, index)}
                        >
                          {id === ACTIONS_COLUMN ? null : (
                            <Bones identity={index === 0} lines={meta?.lines} end={meta?.align === "end"} />
                          )}
                        </BodyCell>
                      );
                    })}
                  </PhoneRow>
                );
              })
            : rows.map((row) => {
                const cells = row.getVisibleCells();
                const slots = phoneSlots(
                  cells.map((cell) => {
                    const value = cell.getValue();
                    return {
                      id: cell.column.id,
                      meta: cell.column.columnDef.meta,
                      empty: value === null || value === undefined || (Array.isArray(value) && value.length === 0),
                    };
                  }),
                );
                return (
                  <PhoneRow
                    key={row.id}
                    cursor={rowLink ? "pointer" : undefined}
                    _hover={rowLink ? { bg: "bg.soft" } : undefined}
                    className="group"
                    onClick={(event) => open(event, row.original)}
                  >
                    {cells.map((cell, index) => {
                      const meta = cell.column.columnDef.meta;
                      const id = cell.column.id;
                      const slot = slots.get(id);
                      const actions = id === ACTIONS_COLUMN;
                      const pin = pinned(id, index, 1);
                      return (
                        <BodyCell
                          key={cell.id}
                          meta={meta}
                          css={phoneCss(slot, meta?.mobileLabel)}
                          {...widths(meta, id, index)}
                          {...pin}
                          {...(pin.position ? { bg: "bg.panel", _groupHover: { bgImage: HOVER_FILL } } : {})}
                          {...(actions ? { overflow: "visible", maxW: "none" } : {})}
                        >
                          {index === 0 && rowLink ? (
                            // Room for the sticky header when arrow keys move the focus up.
                            <Box asChild display="block" minW="0" overflow="hidden" textOverflow="ellipsis" scrollMarginTop="12">
                              <Link {...rowLink(row.original)} data-row-link="">
                                <table.FlexRender cell={cell} />
                              </Link>
                            </Box>
                          ) : actions ? (
                            // Keeps action buttons side by side in a shrink-to-fit column.
                            <Flex justify="flex-end" minW="max-content">
                              <table.FlexRender cell={cell} />
                            </Flex>
                          ) : (
                            <table.FlexRender cell={cell} />
                          )}
                        </BodyCell>
                      );
                    })}
                  </PhoneRow>
                );
              })}
        </Table.Body>
      </Table.Root>
      {children}
    </Box>
    </Box>
  );
}

/** A table row from `md` up; below it, identity and status with details under them. */
function PhoneRow({ children, ...rest }: Table.RowProps) {
  return (
    <Table.Row
      role="row"
      bg="transparent"
      display={{ base: "flex", md: "table-row" }}
      flexWrap="wrap"
      alignItems="center"
      columnGap="3"
      px={{ base: "4", md: "0" }}
      py={{ base: "2.5", md: "0" }}
      borderBottomWidth={{ base: "1px", md: "0" }}
      borderColor="border.subtle"
      // Ends the first line, so the details always start the second.
      _after={{ content: { base: '""', md: "none" }, order: 4, flexBasis: "100%" }}
      {...rest}
    >
      {children}
    </Table.Row>
  );
}

function BodyCell({ meta, children, ...rest }: Table.CellProps & { meta: ResourceColumnMeta | undefined }) {
  return (
    <Table.Cell
      role="cell"
      h="11"
      py="2.5"
      px="3"
      _first={{ md: { ps: "4" } }}
      _last={{ md: { pe: "4" } }}
      textAlign={meta?.align ?? "start"}
      fontVariantNumeric="tabular-nums"
      whiteSpace="nowrap"
      overflow="hidden"
      textOverflow="ellipsis"
      // Narrower on a small laptop, where 280px would push the last column out.
      maxW={meta?.width ?? "clamp(220px, 19vw, 280px)"}
      borderColor="border.subtle"
      {...rest}
    >
      {children}
    </Table.Cell>
  );
}

/** The shape of what replaces it: two lines for an identity, short for a number. */
function Bones({ identity, lines, end }: { identity: boolean; lines?: 2; end: boolean }) {
  if (lines === 2) {
    return (
      <Stack gap="1.5" py="0.5">
        <Bone h="3" w="32" />
        <Bone h="2.5" w="44" maxW="full" />
      </Stack>
    );
  }
  return <Bone h="3" w={identity ? "40" : end ? "8" : "16"} maxW="full" ms={end ? "auto" : undefined} />;
}
