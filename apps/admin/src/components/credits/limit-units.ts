import { OVERRIDABLE_LIMIT_KEYS, OVERRIDE_MAXIMUMS, type OverridableLimitKey } from "@narriflow/validators/admin/credits";
import { formatNumber } from "../../lib/format";

/** The unit staff type a limit in, and how many of the stored unit it holds. */
export const LIMIT_UNITS: Readonly<Record<OverridableLimitKey, { unit: string; size: number }>> = {
  monthlyCredits: { unit: "credits", size: 1 },
  processingCapacity: { unit: "videos", size: 1 },
  maxSourceSeconds: { unit: "minutes", size: 60 },
  socialDestinations: { unit: "accounts", size: 1 },
  libraryStorageBytes: { unit: "GB", size: 1024 ** 3 },
};

export function formatLimit(key: OverridableLimitKey, value: number): string {
  const { unit, size } = LIMIT_UNITS[key];
  return `${formatNumber(value / size)} ${unit}`;
}

/**
 * The stored value of what staff typed, or null unless it is a whole number of
 * units above the plan's and no higher than the limit takes.
 */
export function readLimit(key: OverridableLimitKey, typed: string, planDefault: number): number | null {
  const value = Number(typed) * LIMIT_UNITS[key].size;
  return /^\d+$/.test(typed.trim()) && value > planDefault && value <= OVERRIDE_MAXIMUMS[key] ? value : null;
}

export const isLimitKey = (value: string): value is OverridableLimitKey =>
  (OVERRIDABLE_LIMIT_KEYS as readonly string[]).includes(value);
