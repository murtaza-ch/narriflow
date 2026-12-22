import { Field, Flex, Stack, Text } from "@chakra-ui/react";
import { adminFlagAudienceOptions, resetAdminFlag, setAdminFlag } from "@narriflow/api-client/admin/flags";
import { Button } from "@narriflow/ui/components/button";
import { Checkbox } from "@narriflow/ui/components/checkbox";
import { Input } from "@narriflow/ui/components/input";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { estimateFlagAudience, type FeatureFlagSetting, PRICING_TIER_ORDER } from "@narriflow/validators";
import type { AdminFlagRow } from "@narriflow/validators/admin/flags";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ActionDialog } from "../../components/action-dialog";
import { tierName } from "../../components/workspace-status";
import { formatNumber } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";
import { useWrite } from "../../lib/use-write";
import { type FlagForm, flagForm, flagSetting, targetingText } from "./form";
import { MODE } from "./labels";
import { WorkspacePicker } from "./workspace-picker";

const STATES = [
  { value: "off", label: "Off" },
  { value: "on", label: "On" },
  { value: "targeted", label: "Targeted" },
];

export function ConfigureFlag({ flag }: { flag: AdminFlagRow }) {
  const write = useWrite();
  const { transport, scope } = useAdminApi();
  const [form, setForm] = useState<FlagForm>(() => flagForm(flag));
  const audience = useQuery(adminFlagAudienceOptions(transport, scope));
  const setting = flagSetting(form);
  const unchanged =
    flag.mode !== "default" && JSON.stringify(setting) === JSON.stringify(flagSetting(flagForm(flag)));
  const patch = (next: Partial<FlagForm>) => setForm((current) => ({ ...current, ...next }));

  function reach(state: Pick<FeatureFlagSetting, "state" | "tiers" | "percentage">, named: AdminFlagRow["workspaces"]) {
    if (!audience.data) return "…";
    const { matched, total, estimated } = estimateFlagAudience(state, audience.data, named);
    return `${estimated ? "about " : ""}${formatNumber(matched)} of ${formatNumber(total)} Workspaces${estimated ? " (estimate)" : ""}`;
  }

  const before = flagForm(flag);
  return (
    <ActionDialog
      permission="flags.manage"
      trigger={<Button size="sm">Configure</Button>}
      title={`Configure ${flag.name}`}
      description="Flags never grant plan features."
      confirmLabel="Save flag"
      successMessage="Flag saved"
      ready={setting !== null && !unchanged}
      onOpen={() => setForm(flagForm(flag))}
      changes={
        setting
          ? [
              {
                label: "Setting",
                before: flag.mode === "default" ? `Default: ${targetingText(flag)}` : `${MODE[flag.mode].label}: ${targetingText(flag)}`,
                after: `${MODE[setting.state].label}: ${targetingText({ ...flag, ...setting, mode: setting.state, workspaces: setting.state === "targeted" ? form.workspaces : [] })}`,
              },
              {
                label: "Reaches",
                before: reach(
                  { state: before.state, tiers: flag.tiers, percentage: flag.percentage },
                  flag.workspaces,
                ),
                after: reach(setting, setting.state === "targeted" ? form.workspaces : []),
              },
            ]
          : undefined
      }
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (setting) await setAdminFlag(write(idempotencyKey), flag.key, { ...setting, reason });
      }}
    >
      <Stack gap="3">
        <SegmentedControl
          aria-label="State"
          value={form.state}
          items={STATES}
          onValueChange={(state) => patch({ state: state as FlagForm["state"] })}
        />
        {form.state === "targeted" ? (
          <Stack gap="3">
            <Text fontSize="12px" color="fg.muted">
              A Workspace gets it when any one of these matches.
            </Text>
            <Stack as="fieldset" gap="1.5">
              <Text as="legend" fontSize="13px" fontWeight="500" mb="1">
                Plans
              </Text>
              <Flex gap="4" wrap="wrap">
                {PRICING_TIER_ORDER.map((tier) => (
                  <Checkbox
                    key={tier}
                    size="sm"
                    checked={form.tiers.includes(tier)}
                    onCheckedChange={(checked) =>
                      patch({ tiers: checked ? [...form.tiers, tier] : form.tiers.filter((entry) => entry !== tier) })
                    }
                  >
                    {tierName(tier)}
                  </Checkbox>
                ))}
              </Flex>
            </Stack>
            <WorkspacePicker chosen={form.workspaces} onChange={(workspaces) => patch({ workspaces })} />
            <Field.Root maxW="48">
              <Field.Label>Percentage of Workspaces</Field.Label>
              <Input
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                step={1}
                value={form.percentage}
                onChange={(event) => patch({ percentage: event.target.value })}
              />
              <Field.HelperText>The same Workspaces stay in as you raise it.</Field.HelperText>
            </Field.Root>
            {setting ? null : (
              <Text fontSize="13px" color="warning.fg">
                Choose plans, Workspaces or a percentage from 1 to 100.
              </Text>
            )}
          </Stack>
        ) : null}
      </Stack>
    </ActionDialog>
  );
}

export function ResetFlag({ flag }: { flag: AdminFlagRow }) {
  const write = useWrite();
  return (
    <ActionDialog
      permission="flags.manage"
      trigger={
        <Button size="sm" variant="outline">
          Reset to default
        </Button>
      }
      title={`Reset ${flag.name}`}
      confirmLabel="Reset flag"
      successMessage="Flag reset"
      consequences={[
        flag.declared
          ? `The flag follows its code default again: ${flag.defaultEnabled ? "on" : "off"} for everyone.`
          : "The code no longer declares this key. This removes its stored setting.",
      ]}
      onSubmit={({ reason, idempotencyKey }) => resetAdminFlag(write(idempotencyKey), flag.key, reason)}
    />
  );
}
