/** Every chart keeps the same figures as a table, behind one icon button. */
import { IconButton, Table, Tooltip, Portal } from "@chakra-ui/react";
import { ChartColumn, Table2 } from "lucide-react";

export interface ChartTable {
  columns: readonly string[];
  rows: readonly (readonly (string | number)[])[];
}

export function TableToggle({ pressed, onChange }: { pressed: boolean; onChange: (pressed: boolean) => void }) {
  const label = pressed ? "Show chart" : "Show table";
  return (
    <Tooltip.Root openDelay={200} closeDelay={0}>
      <Tooltip.Trigger asChild>
        <IconButton size="xs" variant="ghost" aria-label={label} aria-pressed={pressed} onClick={() => onChange(!pressed)}>
          {pressed ? <ChartColumn size={16} aria-hidden /> : <Table2 size={16} aria-hidden />}
        </IconButton>
      </Tooltip.Trigger>
      <Portal>
        <Tooltip.Positioner>
          <Tooltip.Content>{label}</Tooltip.Content>
        </Tooltip.Positioner>
      </Portal>
    </Tooltip.Root>
  );
}

/** The first column names the row; the rest are figures. Takes the plot's height. */
export function TableView({ columns, rows, label, height }: ChartTable & { label: string; height: { base: string; md: string } }) {
  return (
    <Table.ScrollArea maxH={height} tabIndex={0} role="region" aria-label={`${label} table`}>
      <Table.Root size="sm" stickyHeader fontSize="13px">
        <Table.Header>
          <Table.Row bg="bg.panel">
            {columns.map((column, index) => (
              <Table.ColumnHeader key={column} textAlign={index === 0 ? "start" : "end"} fontSize="12px" color="fg.muted" bg="bg.panel" ps={index === 0 ? "0" : "3"} pe={index === columns.length - 1 ? "0" : "3"}>
                {column}
              </Table.ColumnHeader>
            ))}
          </Table.Row>
        </Table.Header>
        <Table.Body>
          {rows.map((row) => (
            <Table.Row key={String(row[0])} bg="transparent">
              {row.map((cell, index) => (
                <Table.Cell
                  key={columns[index]}
                  py="1.5"
                  textAlign={index === 0 ? "start" : "end"}
                  fontVariantNumeric="tabular-nums"
                  ps={index === 0 ? "0" : "3"}
                  pe={index === row.length - 1 ? "0" : "3"}
                >
                  {cell}
                </Table.Cell>
              ))}
            </Table.Row>
          ))}
        </Table.Body>
      </Table.Root>
    </Table.ScrollArea>
  );
}
