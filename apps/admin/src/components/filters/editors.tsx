import { Box, chakra, Field, Flex, Stack, Text } from "@chakra-ui/react";
import {
  ADMIN_DATE_PRESET_LABELS,
  ADMIN_DATE_PRESETS,
  formatAdminDateRange,
  parseAdminDateRange,
} from "@narriflow/validators/admin/list";
import { Button } from "@narriflow/ui/components/button";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import { Input } from "@narriflow/ui/components/input";
import { Check } from "lucide-react";
import { type ReactNode, useState } from "react";
import { type FilterDefinition, SEARCHABLE_FROM } from "./types";

/** The popover of one filter: its name and Clear on top, the choices under it. */
export function FilterEditor({
  filter,
  value,
  onChange,
}: {
  filter: FilterDefinition;
  value: unknown;
  onChange(value: unknown): void;
}) {
  return (
    <>
      <Flex align="center" justify="space-between" gap="3" h="10" ps="3" pe="1" borderBottomWidth="1px" borderColor="border.subtle">
        <Text fontSize="13px" fontWeight="600">
          {filter.label}
        </Text>
        {value !== undefined ? (
          <Button size="xs" variant="ghost" onClick={() => onChange(undefined)}>
            Clear
          </Button>
        ) : null}
      </Flex>
      {filter.type === "multi" ? (
        <MultiSelect filter={filter} value={(value as string[] | undefined) ?? []} onChange={onChange} />
      ) : filter.type === "boolean" ? (
        <Stack gap="0" p="1" role="group" aria-label={filter.label}>
          {[true, false].map((choice) => (
            <Choice key={String(choice)} selected={value === choice} onSelect={() => onChange(choice)}>
              {choice ? (filter.yes ?? "Yes") : (filter.no ?? "No")}
            </Choice>
          ))}
        </Stack>
      ) : (
        <DateRange value={value as string | undefined} onChange={onChange} />
      )}
    </>
  );
}

/** One of several where exactly one holds: a row with a check. */
function Choice({ selected, onSelect, children }: { selected: boolean; onSelect(): void; children: ReactNode }) {
  return (
    <chakra.button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      display="flex"
      alignItems="center"
      justifyContent="space-between"
      gap="3"
      w="full"
      h="8"
      px="2"
      fontSize="13px"
      textAlign="start"
      borderRadius="l1"
      cursor="pointer"
      _hover={{ bg: "bg.soft" }}
    >
      {children}
      {selected ? <Box as={Check} boxSize="3.5" color="accent.fg" aria-hidden /> : null}
    </chakra.button>
  );
}

function MultiSelect({
  filter,
  value,
  onChange,
}: {
  filter: Extract<FilterDefinition, { type: "multi" }>;
  value: string[];
  onChange(value: unknown): void;
}) {
  const [text, setText] = useState("");
  const needle = text.trim().toLowerCase();
  const options = filter.options.filter((option) => option.label.toLowerCase().includes(needle));
  return (
    <Box p="1">
      {filter.options.length > SEARCHABLE_FROM ? (
        <Input
          size="xs"
          mb="1"
          aria-label={`Find in ${filter.label}`}
          placeholder="Find"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      ) : null}
      <Stack as="fieldset" gap="0" maxH="64" overflowY="auto">
        <Text as="legend" srOnly>
          {filter.label}
        </Text>
        {options.map((option) => (
          <Checkbox
            key={option.value}
            size="sm"
            display="flex"
            w="full"
            minH="8"
            px="2"
            gap="2.5"
            borderRadius="l1"
            cursor="pointer"
            _hover={{ bg: "bg.soft" }}
            checked={value.includes(option.value)}
            onCheckedChange={(checked) => {
              const next = checked ? [...value, option.value] : value.filter((entry) => entry !== option.value);
              onChange(next.length ? next : undefined);
            }}
          >
            <Text as="span" fontSize="13px" fontWeight="400">
              {option.label}
            </Text>
          </Checkbox>
        ))}
        {options.length === 0 ? (
          <Text px="2" py="2" fontSize="13px" color="fg.muted">
            No matches
          </Text>
        ) : null}
      </Stack>
    </Box>
  );
}

function DateRange({ value, onChange }: { value: string | undefined; onChange(value: unknown): void }) {
  const range = value ? parseAdminDateRange(value) : null;
  const custom = range !== null && !range.preset;
  const [open, setOpen] = useState(custom);
  const [from, setFrom] = useState(range && !range.preset ? (range.from ?? "") : "");
  const [to, setTo] = useState(range && !range.preset ? (range.to ?? "") : "");
  const next = from || to ? formatAdminDateRange({ from, to }) : null;
  const valid = next !== null && parseAdminDateRange(next) !== null;

  return (
    <>
      <Stack gap="0" p="1" role="group" aria-label="Presets">
        {ADMIN_DATE_PRESETS.map((preset) => (
          <Choice key={preset} selected={value === preset} onSelect={() => onChange(preset)}>
            {ADMIN_DATE_PRESET_LABELS[preset]}
          </Choice>
        ))}
        <chakra.button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          display="flex"
          alignItems="center"
          justifyContent="space-between"
          w="full"
          h="8"
          px="2"
          fontSize="13px"
          borderRadius="l1"
          cursor="pointer"
          _hover={{ bg: "bg.soft" }}
        >
          Custom range
          {custom ? <Box as={Check} boxSize="3.5" color="accent.fg" aria-hidden /> : null}
        </chakra.button>
      </Stack>
      {open ? (
        <chakra.form
          p="3"
          borderTopWidth="1px"
          borderColor="border.subtle"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) onChange(next);
          }}
        >
          <Stack gap="2">
            <Field.Root>
              <Field.Label fontSize="12px">From (UTC)</Field.Label>
              <Input type="date" size="xs" value={from} onChange={(event) => setFrom(event.target.value)} />
            </Field.Root>
            <Field.Root>
              <Field.Label fontSize="12px">To (UTC)</Field.Label>
              <Input type="date" size="xs" value={to} onChange={(event) => setTo(event.target.value)} />
            </Field.Root>
            <Button type="submit" size="xs" disabled={!valid} alignSelf="flex-end">
              Apply
            </Button>
          </Stack>
        </chakra.form>
      ) : null}
    </>
  );
}
