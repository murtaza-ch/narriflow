import { Field, Flex, Stack, Text } from "@chakra-ui/react";
import {
  ADMIN_DATE_PRESET_LABELS,
  ADMIN_DATE_PRESETS,
  formatAdminDateRange,
  parseAdminDateRange,
} from "@narriflow/validators/admin/list";
import { Button } from "@narriflow/ui/components/button";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import { Input } from "@narriflow/ui/components/input";
import { useState } from "react";
import type { FilterDefinition } from "./types";

export function FilterEditor({
  filter,
  value,
  onChange,
}: {
  filter: FilterDefinition;
  value: unknown;
  onChange(value: unknown): void;
}) {
  if (filter.type === "multi") {
    return <MultiSelect filter={filter} value={(value as string[] | undefined) ?? []} onChange={onChange} />;
  }
  if (filter.type === "boolean") {
    return (
      <Flex gap="2" role="group" aria-label={filter.label}>
        {[true, false].map((choice) => (
          <Button
            key={String(choice)}
            size="sm"
            variant={value === choice ? "solid" : "outline"}
            aria-pressed={value === choice}
            onClick={() => onChange(choice)}
          >
            {choice ? (filter.yes ?? "Yes") : (filter.no ?? "No")}
          </Button>
        ))}
      </Flex>
    );
  }
  return <DateRange value={value as string | undefined} onChange={onChange} />;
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
  return (
    <Stack as="fieldset" gap="2" maxH="64" overflowY="auto">
      <Text as="legend" srOnly>
        {filter.label}
      </Text>
      {filter.options.map((option) => (
        <Checkbox
          key={option.value}
          size="sm"
          checked={value.includes(option.value)}
          onCheckedChange={(checked) => {
            const next = checked
              ? [...value, option.value]
              : value.filter((entry) => entry !== option.value);
            onChange(next.length ? next : undefined);
          }}
        >
          {option.label}
        </Checkbox>
      ))}
    </Stack>
  );
}

function DateRange({ value, onChange }: { value: string | undefined; onChange(value: unknown): void }) {
  const range = value ? parseAdminDateRange(value) : null;
  const [from, setFrom] = useState(range && !range.preset ? (range.from ?? "") : "");
  const [to, setTo] = useState(range && !range.preset ? (range.to ?? "") : "");
  const custom = from || to ? formatAdminDateRange({ from, to }) : null;
  const valid = custom !== null && parseAdminDateRange(custom) !== null;

  return (
    <Stack gap="3">
      <Flex gap="1.5" wrap="wrap" role="group" aria-label="Presets">
        {ADMIN_DATE_PRESETS.map((preset) => (
          <Button
            key={preset}
            size="xs"
            variant={value === preset ? "solid" : "outline"}
            aria-pressed={value === preset}
            onClick={() => onChange(preset)}
          >
            {ADMIN_DATE_PRESET_LABELS[preset]}
          </Button>
        ))}
      </Flex>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (valid) onChange(custom);
        }}
      >
        <Stack gap="2">
          <Flex gap="2">
            <Field.Root>
              <Field.Label fontSize="12px">From (UTC)</Field.Label>
              <Input type="date" size="xs" value={from} onChange={(event) => setFrom(event.target.value)} />
            </Field.Root>
            <Field.Root>
              <Field.Label fontSize="12px">To (UTC)</Field.Label>
              <Input type="date" size="xs" value={to} onChange={(event) => setTo(event.target.value)} />
            </Field.Root>
          </Flex>
          <Button type="submit" size="xs" variant="outline" disabled={!valid} alignSelf="flex-end">
            Apply dates
          </Button>
        </Stack>
      </form>
    </Stack>
  );
}
