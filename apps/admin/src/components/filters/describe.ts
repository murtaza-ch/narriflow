import { ADMIN_DATE_PRESET_LABELS, parseAdminDateRange } from "@narriflow/validators/admin/list";
import { formatDay } from "../../lib/format";
import type { FilterDefinition } from "./types";

/** The words on a filter chip, or null when the filter is not set. */
export function describeFilter(filter: FilterDefinition, value: unknown): string | null {
  if (value === undefined) return null;
  if (filter.type === "boolean") {
    return value ? (filter.yes ?? "Yes") : (filter.no ?? "No");
  }
  if (filter.type === "multi") {
    const selected = value as string[];
    const labels = selected.map(
      (entry) => filter.options.find((option) => option.value === entry)?.label ?? entry,
    );
    return labels.length > 2 ? `${labels.length} selected` : labels.join(", ");
  }
  const range = parseAdminDateRange(String(value));
  if (!range) return null;
  if (range.preset) return ADMIN_DATE_PRESET_LABELS[range.preset];
  if (range.from && range.from === range.to) return formatDay(new Date(range.from));
  if (range.from && range.to) return `${range.from} to ${range.to}`;
  return range.from ? `From ${range.from}` : `Until ${range.to}`;
}
