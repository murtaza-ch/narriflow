/**
 * Flags are declared here: key, meaning and default. The database holds only
 * their state. A flag turns product behaviour on or off and never grants a plan
 * feature (`pricing.ts` does that).
 */
import type { PricingTier } from "./pricing";

interface FeatureFlagDefinition {
  name: string;
  description: string;
  defaultEnabled: boolean;
}

export const FEATURE_FLAGS = {
  "web.announcements": {
    name: "Announcement banners",
    description: "Published announcements in the customer app. Off hides all of them.",
    defaultEnabled: true,
  },
} as const satisfies Record<string, FeatureFlagDefinition>;

export type FeatureFlagKey = keyof typeof FEATURE_FLAGS;

export const FEATURE_FLAG_KEYS = Object.keys(FEATURE_FLAGS) as FeatureFlagKey[];

export function isFeatureFlagKey(key: string): key is FeatureFlagKey {
  return Object.hasOwn(FEATURE_FLAGS, key);
}

export type FeatureFlagStateName = "off" | "on" | "targeted";

/** The stored row. `targeted` is on for a Workspace that any one rule names. */
export interface FeatureFlagSetting {
  state: FeatureFlagStateName;
  tiers: readonly PricingTier[];
  workspaceIds: readonly string[];
  percentage: number | null;
}

/**
 * 0 to 99, fixed for a flag and a Workspace (32-bit FNV-1a). Changing this
 * moves Workspaces in and out of every running rollout.
 */
export function flagBucket(key: string, workspaceId: string): number {
  const input = `${key}:${workspaceId}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index++) {
    hash = Math.imul(hash ^ input.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash % 100;
}

/** No row means the default declared above. */
export function isFeatureEnabled(
  key: FeatureFlagKey,
  setting: FeatureFlagSetting | null | undefined,
  workspace: { id: string; tier: PricingTier },
): boolean {
  if (!setting) return FEATURE_FLAGS[key].defaultEnabled;
  if (setting.state !== "targeted") return setting.state === "on";
  return (
    setting.tiers.includes(workspace.tier) ||
    setting.workspaceIds.includes(workspace.id) ||
    flagBucket(key, workspace.id) < (setting.percentage ?? 0)
  );
}

/**
 * How many Workspaces a setting reaches, from counts per plan. The percentage
 * share is an estimate: which Workspaces fall in it depends on their ids.
 */
export function estimateFlagAudience(
  setting: Pick<FeatureFlagSetting, "state" | "tiers" | "percentage">,
  counts: Readonly<Record<PricingTier, number>>,
  named: readonly { tier: PricingTier }[],
): { matched: number; total: number; estimated: boolean } {
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  if (setting.state !== "targeted") {
    return { matched: setting.state === "on" ? total : 0, total, estimated: false };
  }
  const byPlan = [...new Set(setting.tiers)].reduce((sum, tier) => sum + counts[tier], 0);
  const byName = named.filter((workspace) => !setting.tiers.includes(workspace.tier)).length;
  const rest = Math.max(0, total - byPlan - byName);
  const percentage = setting.percentage ?? 0;
  return {
    matched: Math.min(total, byPlan + byName + Math.round((rest * percentage) / 100)),
    total,
    estimated: percentage > 0 && percentage < 100 && rest > 0,
  };
}
