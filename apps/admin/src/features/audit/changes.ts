/**
 * The stored before-and-after JSON as rows to compare and facts to list. The
 * services write it in three shapes: `{ before, after }`, `{ field: { before,
 * after } }`, and plain values; one record can mix them.
 */
import type { PricingTier } from "@narriflow/validators";
import { tierName } from "../../components/workspace-status";
import { formatDay, formatMoney, formatNumber, formatUtc } from "../../lib/format";

export interface ChangedField {
  field: string;
  /** Undefined when the record says nothing about that side. */
  before: unknown;
  after: unknown;
}

export interface ChangeFact {
  field: string;
  value: unknown;
}

export interface Changes {
  changed: ChangedField[];
  facts: ChangeFact[];
}

type Json = Record<string, unknown>;

const FIELD_LABELS: Record<string, string> = {
  amountCents: "Amount",
  audienceTiers: "Plans",
  endsAt: "Ends",
  expiresAt: "Expires",
  limitKey: "Limit",
  linkUrl: "Link",
  startsAt: "Starts",
  suspendedWorkspaceIds: "Suspended workspaces",
  tiers: "Plans",
  workspaceIds: "Workspaces",
};
/** Fields whose text is a code from a fixed set, so it can be read as words. */
const CODES = new Set(["duration", "health", "limitKey", "role", "signInBan", "state", "status", "tone"]);
const PLANS = new Set(["audienceTiers", "plan", "tier", "tiers"]);
const UUID = /^[0-9a-f-]{36}$/i;

/** "cancelAtPeriodEnd" and "past_due" read as "Cancel at period end" and "Past due". */
export function words(code: string): string {
  const spaced = code.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_.]+/g, " ").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export const fieldLabel = (field: string): string => FIELD_LABELS[field] ?? words(field);

/** One stored value as a person reads it. */
export function describeValue(field: string, value: unknown): string {
  if (value === undefined) return "—";
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") {
    return field.endsWith("Cents") ? formatMoney(value, "usd", { exact: true }) : formatNumber(value);
  }
  if (typeof value === "string") {
    if (/^\d{4}-\d\d-\d\dT/.test(value)) return formatUtc(new Date(value));
    if (/^\d{4}-\d\d-\d\d$/.test(value)) return formatDay(new Date(value));
    if (PLANS.has(field)) return tierName(value as PricingTier);
    return CODES.has(field) ? words(value) : value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "None";
    if (/workspaceids$/i.test(field)) return `${value.length} ${value.length === 1 ? "workspace" : "workspaces"}`;
    if (value.every((entry) => typeof entry === "string" && UUID.test(entry))) return `${value.length} selected`;
    return value.map((entry) => describeValue(field, entry)).join(", ");
  }
  return JSON.stringify(value);
}

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const isPair = (value: unknown): value is Json => isObject(value) && ("before" in value || "after" in value);
const side = (value: unknown, field: string) => (value === null ? null : isObject(value) ? value[field] : undefined);

/** Null when the text is not a JSON object; show it as it was written. */
export function readChanges(text: string | null): Changes | null {
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(parsed)) return null;

  const { before, after, ...rest } = parsed;
  const changed: ChangedField[] = [];
  const facts: ChangeFact[] = [];
  const compare = (field: string, from: unknown, to: unknown) => {
    if (JSON.stringify(from) !== JSON.stringify(to)) changed.push({ field, before: from, after: to });
  };

  if (isPair(parsed)) {
    if ((isObject(before) || isObject(after)) && [before, after].every((value) => value == null || isObject(value))) {
      const fields = new Set([...Object.keys(isObject(before) ? before : {}), ...Object.keys(isObject(after) ? after : {})]);
      for (const field of fields) compare(field, side(before, field), side(after, field));
    } else {
      compare("value", before, after);
    }
  }
  for (const [field, value] of Object.entries(rest)) {
    if (isPair(value)) compare(field, value.before, value.after);
    else facts.push({ field, value });
  }
  return { changed, facts };
}
