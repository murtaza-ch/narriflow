import { Field } from "@chakra-ui/react";
import { removeAdminLimitOverride, setAdminLimitOverride } from "@narriflow/api-client/admin/credits";
import { Input } from "@narriflow/ui/components/input";
import { Select } from "@narriflow/ui/components/select";
import { PLAN_CATALOG, type PricingTier } from "@narriflow/validators";
import { OVERRIDABLE_LIMIT_KEYS, OVERRIDABLE_LIMIT_LABELS, type OverridableLimitKey } from "@narriflow/validators/admin/credits";
import { useState } from "react";
import { useWrite } from "../../lib/use-write";
import { ActionDialog } from "../action-dialog";
import type { Opening } from "../billing/dialog-props";
import type { RecipientProps } from "../recipient";
import { formatLimit, isLimitKey, LIMIT_UNITS, readLimit } from "./limit-units";

/** A `datetime-local` value read as UTC, which the label says. */
const expiryIso = (value: string) => (value ? new Date(`${value}:00.000Z`).toISOString() : null);

/**
 * Sets or replaces an override. With `limitKey` it edits that limit; without,
 * staff pick one of those the plan has.
 */
export function SetLimitOverrideAction({ workspaceId, tier, limitKey, current, recipient, ...opening }: Opening & {
  recipient?: RecipientProps;
  workspaceId: string;
  tier: PricingTier;
  limitKey?: OverridableLimitKey;
  /** The override being edited. */
  current?: { value: number; expiresAt: string | null; updatedAt: string };
}) {
  const write = useWrite();
  const [picked, setPicked] = useState<OverridableLimitKey | "">("");
  const [typed, setTyped] = useState("");
  const [expiry, setExpiry] = useState("");
  const key = limitKey ?? picked;
  const planDefault = key ? PLAN_CATALOG[tier].limits[key] : 0;
  const value = key ? readLimit(key, typed, planDefault) : null;
  const expiresAt = expiryIso(expiry);
  const expiryValid = expiresAt === null || new Date(expiresAt) > new Date();

  function reset() {
    setPicked("");
    setTyped(current && limitKey ? String(current.value / LIMIT_UNITS[limitKey].size) : "");
    // A passed expiry is not carried into the new override.
    setExpiry(current?.expiresAt && new Date(current.expiresAt) > new Date() ? current.expiresAt.slice(0, 16) : "");
  }

  return (
    <ActionDialog
      {...opening}
      recipient={recipient}
      permission="limits.override"
      title={limitKey ? `${current ? "Edit" : "Add"} override: ${OVERRIDABLE_LIMIT_LABELS[limitKey].toLowerCase()}` : "Add limit override"}
      description="An override only raises a limit above the plan's. It applies to new work."
      confirmLabel="Save override"
      successMessage="Override saved"
      ready={value !== null && expiryValid}
      changes={
        key && value !== null
          ? [{
              label: OVERRIDABLE_LIMIT_LABELS[key],
              before: formatLimit(key, current && limitKey ? Math.max(planDefault, current.value) : planDefault),
              after: formatLimit(key, value),
            }]
          : undefined
      }
      onOpen={reset}
      onSubmit={({ reason, idempotencyKey }) => {
        if (!key || value === null) return Promise.resolve();
        return setAdminLimitOverride(write(idempotencyKey), workspaceId, key, {
          value,
          expiresAt,
          reason,
          reviewedAt: current?.updatedAt ?? null,
        });
      }}
    >
      {limitKey ? null : (
        <Select
          label="Limit"
          items={OVERRIDABLE_LIMIT_KEYS.map((option) => ({
            value: option,
            label: OVERRIDABLE_LIMIT_LABELS[option],
            disabled: PLAN_CATALOG[tier].limits[option] === 0,
            description: PLAN_CATALOG[tier].limits[option] === 0 ? "Not in this plan" : undefined,
          }))}
          value={picked}
          onValueChange={(next) => {
            setPicked(isLimitKey(next) ? next : "");
            setTyped("");
          }}
          placeholder="Choose a limit"
          positioning={{ sameWidth: true, strategy: "fixed" }}
        />
      )}
      <Field.Root required invalid={typed !== "" && value === null} disabled={!key}>
        <Field.Label>
          New value{key ? ` (${LIMIT_UNITS[key].unit})` : ""}
          <Field.RequiredIndicator />
        </Field.Label>
        <Input inputMode="numeric" autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
        {key ? <Field.HelperText>The plan gives {formatLimit(key, planDefault)}.</Field.HelperText> : null}
        <Field.ErrorText>Enter a whole number above the plan's value.</Field.ErrorText>
      </Field.Root>
      <Field.Root invalid={!expiryValid}>
        <Field.Label>Expires (UTC)</Field.Label>
        <Input type="datetime-local" value={expiry} onChange={(event) => setExpiry(event.target.value)} />
        <Field.HelperText>Leave empty to keep it until it is removed.</Field.HelperText>
        <Field.ErrorText>Choose a time in the future.</Field.ErrorText>
      </Field.Root>
    </ActionDialog>
  );
}

export function RemoveLimitOverrideAction({ workspaceId, limitKey, value, planDefault, updatedAt, ...opening }: Opening & {
  workspaceId: string;
  limitKey: OverridableLimitKey;
  value: number;
  planDefault: number;
  /** Of the override shown: a newer one is not removed. */
  updatedAt: string;
}) {
  const write = useWrite();
  return (
    <ActionDialog
      {...opening}
      permission="limits.override"
      title={`Remove override: ${OVERRIDABLE_LIMIT_LABELS[limitKey].toLowerCase()}`}
      confirmLabel="Remove override"
      successMessage="Override removed"
      destructive
      changes={[{
        label: OVERRIDABLE_LIMIT_LABELS[limitKey],
        before: formatLimit(limitKey, Math.max(planDefault, value)),
        after: formatLimit(limitKey, planDefault),
      }]}
      consequences={
        limitKey === "monthlyCredits" || limitKey === "maxSourceSeconds"
          ? ["Videos still processing that no longer fit the limit will fail."]
          : undefined
      }
      onSubmit={({ reason, idempotencyKey }) => 
        removeAdminLimitOverride(write(idempotencyKey), workspaceId, limitKey, { reason, reviewedAt: updatedAt })
      }
    />
  );
}
