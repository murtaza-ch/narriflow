import { Flex, Table, Text } from "@chakra-ui/react";
import { type AdminWorkspaceCredits, OVERRIDABLE_LIMIT_LABELS } from "@narriflow/validators/admin/credits";
import { formatLimit } from "../../components/credits/limit-units";
import { RemoveLimitOverrideAction, SetLimitOverrideAction } from "../../components/credits/override-actions";
import { useMenuDialogs } from "../../components/menu-dialogs";
import { Panel } from "../../components/panel";
import { PermissionButton } from "../../components/permission-button";
import { RelativeTime } from "../../components/relative-time";
import { SimpleTable } from "../../components/simple-table";
import { ToneBadge } from "../../components/tone-badge";

type Choice = { action: "set" | "remove"; limit: AdminWorkspaceCredits["limits"][number] };

export function CreditLimits({ credits }: { credits: AdminWorkspaceCredits }) {
  const { choose, dialogs } = useMenuDialogs<Choice>(({ action, limit }) => `${action}:${limit.key}`);
  return (
    <Panel title="Limits and overrides" description="An override only raises a limit above the plan's." flush>
      <SimpleTable
        label="Limits and overrides"
        columns={[
          "Limit",
          { label: "Plan default", align: "end" },
          { label: "Override", align: "end" },
          { label: "Effective", align: "end" },
          { label: "In use", align: "end" },
          "Expires",
          { label: "", align: "end" },
        ]}
        empty="No limits."
      >
        {credits.limits.map((limit) => {
          const { key, planDefault, override, effective, usage } = limit;
          return (
            <Table.Row key={key}>
              <Table.Cell whiteSpace="nowrap" fontWeight="500">
                {OVERRIDABLE_LIMIT_LABELS[key]}
              </Table.Cell>
              <Table.Cell>{formatLimit(key, planDefault)}</Table.Cell>
              <Table.Cell>
                {override ? (
                  <Flex gap="2" align="center" justify="flex-end" wrap="wrap" title={override.reason}>
                    <Text as="span">{formatLimit(key, override.value)}</Text>
                    {!override.live ? <ToneBadge>Expired</ToneBadge> : null}
                    {override.live && planDefault === 0 ? <ToneBadge tone="warning">Ignored on this plan</ToneBadge> : null}
                  </Flex>
                ) : (
                  <Text as="span" color="fg.subtle">
                    —
                  </Text>
                )}
              </Table.Cell>
              <Table.Cell>{formatLimit(key, effective)}</Table.Cell>
              <Table.Cell>{usage === null ? "—" : formatLimit(key, usage)}</Table.Cell>
              <Table.Cell whiteSpace="nowrap">{override ? override.expiresAt ? <RelativeTime value={override.expiresAt} /> : "Never" : "—"}</Table.Cell>
              <Table.Cell>
                <Flex gap="1" justify="flex-end" align="center">
                  {planDefault === 0 ? (
                    <Text fontSize="12px" color="fg.muted" whiteSpace="nowrap">
                      Not in this plan
                    </Text>
                  ) : credits.closed ? null : (
                    <PermissionButton
                      permission="limits.override"
                      size="xs"
                      variant="outline"
                      aria-label={`${override ? "Edit" : "Add"} override: ${OVERRIDABLE_LIMIT_LABELS[key]}`}
                      onClick={() => choose({ action: "set", limit })}
                    >
                      {override ? "Edit" : "Add"}
                    </PermissionButton>
                  )}
                  {override ? (
                    <PermissionButton
                      permission="limits.override"
                      size="xs"
                      variant="ghost"
                      aria-label={`Remove override: ${OVERRIDABLE_LIMIT_LABELS[key]}`}
                      onClick={() => choose({ action: "remove", limit })}
                    >
                      Remove
                    </PermissionButton>
                  ) : null}
                </Flex>
              </Table.Cell>
            </Table.Row>
          );
        })}
      </SimpleTable>
      {dialogs.map(({ key, choice: { action, limit }, opening }) =>
        action === "set" ? (
          <SetLimitOverrideAction
            key={key}
            workspaceId={credits.workspaceId}
            tier={credits.tier}
            limitKey={limit.key}
            current={limit.override ?? undefined}
            {...opening}
          />
        ) : limit.override ? (
          <RemoveLimitOverrideAction
            key={key}
            workspaceId={credits.workspaceId}
            limitKey={limit.key}
            value={limit.override.live ? limit.override.value : limit.planDefault}
            planDefault={limit.planDefault}
            updatedAt={limit.override.updatedAt}
            {...opening}
          />
        ) : null,
      )}
    </Panel>
  );
}
