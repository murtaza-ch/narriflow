/** The flag editor's fields, what they say in words, and the setting they save. */
import type { FeatureFlagSetting, PricingTier } from "@narriflow/validators";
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

export function targetingText(flag: Pick<AdminFlagRow, "mode" | "defaultEnabled" | "tiers" | "workspaces" | "percentage">): string {
  const mode = flag.mode === "default" ? (flag.defaultEnabled ? "on" : "off") : flag.mode;
  if (mode === "on") return "Everyone";
  if (mode === "off") return "Nobody";
  return [
    flag.tiers.length ? `Plans: ${flag.tiers.map(tierName).join(", ")}` : null,
    flag.workspaces.length ? `${flag.workspaces.length} ${flag.workspaces.length === 1 ? "Workspace" : "Workspaces"}` : null,
    flag.percentage ? `${flag.percentage}%` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}
