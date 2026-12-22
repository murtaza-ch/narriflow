import { Flex, IconButton, Portal, Text, Tooltip } from "@chakra-ui/react";
import { invalidateAdmin } from "@narriflow/api-client/admin";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import { ADMIN_SERIES_RANGES, type AdminMetricWindow, type AdminSeriesRange } from "@narriflow/validators/admin/metrics";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { formatInstant } from "../../lib/format";
import { useAdminApi } from "../../lib/use-admin-api";

const WINDOW_LABELS: Record<AdminMetricWindow, { long: string; short: string }> = {
  "1h": { long: "1 hour", short: "1h" },
  "24h": { long: "24 hours", short: "24h" },
  "7d": { long: "7 days", short: "7d" },
  "30d": { long: "30 days", short: "30d" },
};
const RANGE_LABELS: Record<AdminSeriesRange, string> = { "30d": "30 days", "90d": "90 days", "365d": "1 year" };

export const windowName = (window: AdminMetricWindow) => WINDOW_LABELS[window].long;

export function WindowPicker<Window extends AdminMetricWindow>({
  windows,
  value,
  onChange,
}: {
  windows: readonly Window[];
  value: Window;
  onChange: (window: Window) => void;
}) {
  return (
    <SegmentedControl
      aria-label="Period"
      value={value}
      items={windows.map((window) => ({ value: window, label: WINDOW_LABELS[window].short }))}
      onValueChange={(next) => onChange(next as Window)}
    />
  );
}

export function RangePicker({ value, onChange }: { value: AdminSeriesRange; onChange: (range: AdminSeriesRange) => void }) {
  return (
    <SegmentedControl
      aria-label="Range"
      value={value}
      items={ADMIN_SERIES_RANGES.map((range) => ({ value: range, label: RANGE_LABELS[range] }))}
      onValueChange={(next) => onChange(next as AdminSeriesRange)}
    />
  );
}

const CLOCK = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });

/** When the figures were read, and a way to read them again. The API keeps an answer for a minute. */
export function Updated({ at }: { at: string | undefined }) {
  const { scope } = useAdminApi();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  return (
    <Flex align="center" gap="2">
      {at ? (
        <Text fontSize="12px" color="fg.muted" fontVariantNumeric="tabular-nums" title={formatInstant(new Date(at))}>
          Updated {CLOCK.format(new Date(at))} UTC
        </Text>
      ) : null}
      <Tooltip.Root openDelay={200} closeDelay={0}>
        <Tooltip.Trigger asChild>
          <IconButton
            size="xs"
            variant="ghost"
            aria-label="Refresh"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await Promise.all(
                (["metrics", "users"] as const).map((resource) => invalidateAdmin(queryClient, scope, resource)),
              ).finally(() => setBusy(false));
            }}
          >
            <RefreshCw size={16} aria-hidden />
          </IconButton>
        </Tooltip.Trigger>
        <Portal>
          <Tooltip.Positioner>
            <Tooltip.Content>Refresh</Tooltip.Content>
          </Tooltip.Positioner>
        </Portal>
      </Tooltip.Root>
    </Flex>
  );
}
