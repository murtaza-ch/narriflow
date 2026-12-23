/**
 * The contract every admin list shares. One schema per list, used twice:
 *
 *   export const workspacesListQuery = adminListQuery({
 *     filters: {
 *       tier: adminMultiSelect(["free", "pro"]),
 *       created: adminDateRange(),
 *       suspended: adminBoolean(),
 *     },
 *     sorts: ["createdAt", "name"],
 *     defaultSort: "createdAt:desc",
 *   });
 *
 * API: `workspacesListQuery.parse(c.req.query())` is strict. Unknown keys and
 * invalid values are errors.
 * Browser: `parseAdminListSearch(workspacesListQuery, search)` drops what it
 * cannot read, and drops defaults so URLs stay short.
 * Both directions use `adminSearchParams(values)` to write the query string.
 * Every value the schema outputs is also valid input.
 */
import { z } from "zod";

export const ADMIN_LIST_DEFAULT_LIMIT = 25;
export const ADMIN_LIST_MAX_LIMIT = 100;

export type AdminSortDirection = "asc" | "desc";
export type AdminSort<Field extends string = string> =
  `${Field}:${AdminSortDirection}`;

export function parseAdminSort<Field extends string>(
  sort: AdminSort<Field>,
): { field: Field; direction: AdminSortDirection } {
  const separator = sort.lastIndexOf(":");
  return {
    field: sort.slice(0, separator) as Field,
    direction: sort.slice(separator + 1) as AdminSortDirection,
  };
}

/** Several values of one enum, written `a,b` in the URL. */
export function adminMultiSelect<const Value extends string>(
  values: readonly [Value, ...Value[]],
) {
  return z.preprocess(
    (input) =>
      typeof input === "string" ? input.split(",").filter(Boolean) : input,
    z
      .array(z.enum(values))
      .min(1)
      .transform((selected) => [...new Set(selected)]),
  );
}

export function adminBoolean() {
  return z.preprocess(
    (input) => (input === "true" ? true : input === "false" ? false : input),
    z.boolean(),
  );
}

export const ADMIN_DATE_PRESETS = [
  "today",
  "24h",
  "7d",
  "30d",
  "90d",
  "365d",
] as const;

export type AdminDatePreset = (typeof ADMIN_DATE_PRESETS)[number];

export const ADMIN_DATE_PRESET_LABELS: Readonly<
  Record<AdminDatePreset, string>
> = {
  today: "Today",
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  "365d": "Last 365 days",
};

/** Calendar days, today included. `24h` is a rolling window, not a day. */
const PRESET_DAYS: Record<Exclude<AdminDatePreset, "24h">, number> = {
  today: 1,
  "7d": 7,
  "30d": 30,
  "90d": 90,
  "365d": 365,
};

export type AdminDateRange =
  | { preset: AdminDatePreset }
  | { preset?: undefined; from?: string; to?: string };

const isoDate = z.iso.date();

/**
 * Reads `30d`, `2026-01-01..2026-01-31`, `2026-01-01..` or `..2026-01-31`.
 * Dates are UTC and both ends are inclusive. Returns null for anything else.
 */
export function parseAdminDateRange(value: string): AdminDateRange | null {
  const preset = ADMIN_DATE_PRESETS.find((candidate) => candidate === value);
  if (preset) return { preset };
  const [from, to, ...rest] = value.split("..");
  if (from === undefined || to === undefined || rest.length > 0) return null;
  if (!from && !to) return null;
  if (from && !isoDate.safeParse(from).success) return null;
  if (to && !isoDate.safeParse(to).success) return null;
  if (from && to && from > to) return null;
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

export function formatAdminDateRange(range: AdminDateRange): string {
  return range.preset ?? `${range.from ?? ""}..${range.to ?? ""}`;
}

/** A date filter. It stays a string so it round-trips through the URL. */
export function adminDateRange() {
  return z
    .string()
    .refine((value) => parseAdminDateRange(value) !== null, "Invalid date range");
}

const DAY_MS = 86_400_000;

/** Query bounds for a date filter: `gte` is inclusive, `lt` is exclusive. */
export function adminDateBounds(
  value: string,
  now: Date = new Date(),
): { gte?: Date; lt?: Date } {
  const range = parseAdminDateRange(value);
  if (!range) return {};
  if (range.preset === "24h") return { gte: new Date(now.getTime() - DAY_MS) };
  if (range.preset) {
    const today = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
    );
    return { gte: new Date(today - (PRESET_DAYS[range.preset] - 1) * DAY_MS) };
  }
  return {
    ...(range.from ? { gte: new Date(`${range.from}T00:00:00.000Z`) } : {}),
    ...(range.to
      ? { lt: new Date(Date.parse(`${range.to}T00:00:00.000Z`) + DAY_MS) }
      : {}),
  };
}

const RESERVED_KEYS = ["q", "cursor", "limit", "sort"];

type OptionalFilters<Filters extends Record<string, z.ZodType>> = {
  [Key in keyof Filters]: z.ZodOptional<Filters[Key]>;
};

export function adminListQuery<
  const Field extends string,
  Filters extends Record<string, z.ZodType> = Record<never, never>,
>(config: {
  filters?: Filters;
  sorts: readonly [Field, ...Field[]];
  defaultSort: AdminSort<NoInfer<Field>>;
}) {
  const sorts = config.sorts.flatMap((field) => [
    `${field}:asc`,
    `${field}:desc`,
  ]) as [string, ...string[]];
  // Zod cannot infer an enum over a generic template type, so it is named here.
  const sort = z.enum(sorts).default(config.defaultSort) as unknown as z.ZodDefault<
    z.ZodType<AdminSort<Field>, AdminSort<Field>>
  >;

  const filters = Object.fromEntries(
    Object.entries(config.filters ?? {}).map(([key, schema]) => {
      if (RESERVED_KEYS.includes(key)) {
        throw new Error(`"${key}" is a reserved list parameter`);
      }
      return [key, schema.optional()];
    }),
  ) as OptionalFilters<Filters>;

  return z.strictObject({
    q: z
      .string()
      .trim()
      .max(200)
      .transform((value) => value || undefined)
      .optional(),
    cursor: z.string().min(1).max(1024).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(ADMIN_LIST_MAX_LIMIT)
      .default(ADMIN_LIST_DEFAULT_LIMIT),
    sort,
    ...filters,
  });
}

/** The URL state of a list: every key optional, defaults left out. */
export type AdminListSearch<Schema extends z.ZodType> = Partial<
  z.output<Schema>
>;

/**
 * The lenient read for the browser. Each key is checked on its own, so one bad
 * value in a shared or stale link does not break the page.
 */
export function parseAdminListSearch<Schema extends z.ZodObject>(
  schema: Schema,
  search: Record<string, unknown>,
): AdminListSearch<Schema> {
  const defaults = schema.parse({}) as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema.shape)) {
    const parsed = (field as z.ZodType).safeParse(search[key]);
    if (
      parsed.success &&
      parsed.data !== undefined &&
      parsed.data !== defaults[key]
    ) {
      result[key] = parsed.data;
    }
  }
  return result as AdminListSearch<Schema>;
}

/** Query-string values: lists joined with commas, empty values left out. */
export function adminSearchParams(
  values: Record<string, unknown>,
): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null) continue;
    const text = Array.isArray(value) ? value.join(",") : String(value);
    if (text !== "") params[key] = text;
  }
  return params;
}

export function adminPage<Row extends z.ZodType>(row: Row) {
  return z.object({
    items: z.array(row),
    nextCursor: z.string().nullable(),
  });
}

export type AdminPage<Row> = { items: Row[]; nextCursor: string | null };
