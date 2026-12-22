import { Flex, Heading, Text } from "@chakra-ui/react";
import { invalidateAdmin } from "@narriflow/api-client/admin";
import { Button } from "@narriflow/ui/components/button";
import { SegmentedControl } from "@narriflow/ui/components/segmented-control";
import {
  ADMIN_SERIES_RANGES,
  type AdminMetricWindow,
  type AdminSeriesRange,
} from "@narriflow/validators/admin/metrics";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { RelativeTime } from "../../components/relative-time";
import { useAdminApi } from "../../lib/use-admin-api";

const WINDOW_LABELS: Record<AdminMetricWindow, string> = { "1h": "1 hour", "24h": "24 hours", "7d": "7 days", "30d": "30 days" };
const RANGE_LABELS: Record<AdminSeriesRange, string> = { "30d": "30 days", "90d": "90 days", "365d": "1 year" };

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
      items={windows.map((window) => ({ value: window, label: WINDOW_LABELS[window] }))}
      onValueChange={(next) => onChange(next as Window)}
    />
  );
}

/** Re-reads the page. The API keeps an answer for a minute, so a newer one can take that long. */
export function RefreshButton({ updatedAt }: { updatedAt: string | undefined }) {
  const { scope } = useAdminApi();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  return (
    <Flex align="center" gap="2">
      {updatedAt ? (
        <Text fontSize="12px" color="fg.muted">
          Updated <RelativeTime value={updatedAt} />
        </Text>
      ) : null}
      <Button
        size="sm"
        variant="outline"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          await invalidateAdmin(queryClient, scope, "metrics").finally(() => setBusy(false));
        }}
      >
        <RefreshCw size={14} aria-hidden />
        Refresh
      </Button>
    </Flex>
  );
}

/** The heading of the daily charts, with their own range: the period above does not apply to them. */
export function HistoryHeader({ range, onChange }: { range: AdminSeriesRange; onChange: (range: AdminSeriesRange) => void }) {
  return (
    <Flex justify="space-between" align="center" gap="3" wrap="wrap">
      <Heading as="h2" fontSize="15px" fontWeight="500">
        Daily history, UTC
      </Heading>
      <SegmentedControl
        aria-label="History length"
        value={range}
        items={ADMIN_SERIES_RANGES.map((value) => ({ value, label: RANGE_LABELS[value] }))}
        onValueChange={(next) => onChange(next as AdminSeriesRange)}
      />
    </Flex>
  );
}
