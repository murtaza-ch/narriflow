/** A list of choices longer than this gets a search field. */
export const SEARCHABLE_FROM = 7;

export interface FilterOption {
  value: string;
  label: string;
}

/** `key` is the list schema's key; the type matches its helper. */
export type FilterDefinition =
  /** `adminMultiSelect` */
  | { key: string; label: string; type: "multi"; options: readonly FilterOption[] }
  /** `adminDateRange` */
  | { key: string; label: string; type: "date" }
  /** `adminBoolean` */
  | { key: string; label: string; type: "boolean"; yes?: string; no?: string };
