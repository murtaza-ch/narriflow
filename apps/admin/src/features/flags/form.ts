/** The flag editor's fields, what they say in words, and the setting they save. */
import { type FeatureFlagSetting, PRICING_TIER_ORDER, type PricingTier } from "@narriflow/validators";
import type { AdminFlagRow } from "@narriflow/validators/admin/flags";
import { tierName } from "../../components/workspace-status";

export interface FlagForm {
  state: FeatureFlagSetting["state"];
  tiers: PricingTier[];
  workspaces: AdminFlagRow["workspaces"];
  /** Text of the percentage field. */
  percentage: string;
}

export function flagForm(flag: AdminFlagRow): FlagForm {
  return {
    state: flag.mode === "default" ? (flag.defaultEnabled ? "on" : "off") : flag.mode,
    tiers: flag.tiers,
    workspaces: flag.workspaces,
    percentage: flag.percentage === null ? "" : String(flag.percentage),
  };
}

/** Null while the fields do not make a setting. Rules are dropped unless targeted. */
export function flagSetting(form: FlagForm) {
  if (form.state !== "targeted") return { state: form.state, tiers: [], workspaceIds: [], percentage: null };
  const percentage = form.percentage.trim() === "" ? null : Number(form.percentage);
  if (percentage !== null && !(Number.isInteger(percentage) && percentage >= 0 && percentage <= 100)) return null;
  if (form.tiers.length === 0 && form.workspaces.length === 0 && !percentage) return null;
  return {
    state: form.state,
    tiers: form.tiers,
    workspaceIds: form.workspaces.map((workspace) => workspace.id),
    percentage,
  };
}

function listed(parts: string[]): string {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** The state as a sentence: who has the flag now. */
export function stateText(flag: Pick<AdminFlagRow, "mode" | "defaultEnabled" | "tiers" | "workspaces" | "percentage">): string {
  const mode = flag.mode === "default" ? (flag.defaultEnabled ? "on" : "off") : flag.mode;
  if (mode === "off") return "Off";
  if (mode === "on") return "On for everyone";
  const { tiers, workspaces, percentage } = flag;
  const plans = PRICING_TIER_ORDER.filter((tier) => tiers.includes(tier)).map(tierName);
  const parts = [
    plans.length ? `${listed(plans)} ${plans.length === 1 ? "plan" : "plans"}` : null,
    workspaces.length ? `${workspaces.length} ${workspaces.length === 1 ? "workspace" : "workspaces"}` : null,
    percentage ? `${percentage}% of workspaces` : null,
  ].filter((part): part is string => part !== null);
  return `On for ${listed(parts)}`;
}
