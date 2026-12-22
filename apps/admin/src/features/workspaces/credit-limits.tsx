import { Flex, Table, Text } from "@chakra-ui/react";
import { Button } from "@narriflow/ui/components/button";
import { type AdminWorkspaceCredits, OVERRIDABLE_LIMIT_LABELS } from "@narriflow/validators/admin/credits";
import { formatLimit } from "../../components/credits/limit-units";
import { RemoveLimitOverrideAction, SetLimitOverrideAction } from "../../components/credits/override-actions";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { SimpleTable } from "../../components/simple-table";
import { ToneBadge } from "../../components/tone-badge";

export function CreditLimits({ credits }: { credits: AdminWorkspaceCredits }) {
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
        {credits.limits.map(({ key, planDefault, override, effective, usage }) => (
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
                  <SetLimitOverrideAction
                    workspaceId={credits.workspaceId}
                    tier={credits.tier}
                    limitKey={key}
                    current={override ?? undefined}
                    trigger={
                      <Button size="xs" variant="outline" aria-label={`${override ? "Edit" : "Add"} override: ${OVERRIDABLE_LIMIT_LABELS[key]}`}>
                        {override ? "Edit" : "Add"}
                      </Button>
                    }
                  />
                )}
                {override ? (
                  <RemoveLimitOverrideAction
                    workspaceId={credits.workspaceId}
                    limitKey={key}
                    value={override.live ? override.value : planDefault}
                    planDefault={planDefault}
                    trigger={
                      <Button size="xs" variant="ghost" aria-label={`Remove override: ${OVERRIDABLE_LIMIT_LABELS[key]}`}>
                        Remove
                      </Button>
                    }
                  />
                ) : null}
              </Flex>
            </Table.Cell>
          </Table.Row>
        ))}
      </SimpleTable>
    </Panel>
  );
}
