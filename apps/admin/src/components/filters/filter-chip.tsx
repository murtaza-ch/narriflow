import { Flex, Popover, Portal, Text } from "@chakra-ui/react";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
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
  // A new chip is born open; opening it after mount moves the focus into it.
  const shown = useOpenAfterMount(open);
  return (
    <Flex align="center" h="7" bg="bg.soft" borderRadius="control" minW="0" maxW="full">
      <Popover.Root
        open={shown}
        onOpenChange={(details) => onOpenChange(details.open)}
        positioning={{ placement: "bottom-start" }}
        lazyMount
        unmountOnExit
      >
        <Popover.Trigger asChild>
          <Button variant="ghost" h="7" minH="0" minW="0" px="2.5" fontSize="12px" fontWeight="400" gap="1" color="fg.muted">
            {filter.label}
            {summary ? (
              <Text as="span" color="fg" fontWeight="500" maxW="32ch" truncate>
                {summary}
              </Text>
            ) : null}
          </Button>
        </Popover.Trigger>
        <Portal>
          <Popover.Positioner>
            <Popover.Content aria-label={filter.label} w="60" maxW="calc(100vw - 32px)" overflow="hidden">
              <FilterEditor filter={filter} value={value} onChange={onChange} />
            </Popover.Content>
          </Popover.Positioner>
        </Portal>
      </Popover.Root>
      <IconButton aria-label={`Remove ${filter.label} filter`} variant="ghost" boxSize="6" minW="0" h="6" me="0.5" onClick={() => onChange(undefined)}>
        <X size={12} />
      </IconButton>
    </Flex>
  );
}
