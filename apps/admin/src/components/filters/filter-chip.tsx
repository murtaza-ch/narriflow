import { Flex, Popover, Portal } from "@chakra-ui/react";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { X } from "lucide-react";
import { describeFilter } from "./describe";
import { FilterEditor } from "./editors";
import type { FilterDefinition } from "./types";

export function FilterChip({
  filter,
  value,
  open,
  onOpenChange,
  onChange,
}: {
  filter: FilterDefinition;
  value: unknown;
  open: boolean;
  onOpenChange(open: boolean): void;
  onChange(value: unknown): void;
}) {
  const summary = describeFilter(filter, value);
  return (
    <Flex align="center" bg="bg.soft" borderRadius="control" minW="0">
      <Popover.Root
        open={open}
        onOpenChange={(details) => onOpenChange(details.open)}
        positioning={{ placement: "bottom-start" }}
        lazyMount
        unmountOnExit
      >
        <Popover.Trigger asChild>
          <Button size="sm" variant="ghost" minW="0">
            <span>{filter.label}{summary ? ":" : ""}</span>
            {summary ? (
              <Flex as="span" color="fg" maxW="32ch" overflow="hidden" whiteSpace="nowrap">
                {summary}
              </Flex>
            ) : null}
          </Button>
        </Popover.Trigger>
        <Portal>
          <Popover.Positioner>
            <Popover.Content aria-label={filter.label} w="auto" minW="56" maxW="calc(100vw - 32px)">
              <Popover.Body p="3">
                <FilterEditor filter={filter} value={value} onChange={onChange} />
              </Popover.Body>
            </Popover.Content>
          </Popover.Positioner>
        </Portal>
      </Popover.Root>
      <IconButton aria-label={`Remove ${filter.label} filter`} size="xs" variant="ghost" me="1" onClick={() => onChange(undefined)}>
        <X size={12} />
      </IconButton>
    </Flex>
  );
}
