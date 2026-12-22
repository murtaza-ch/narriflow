import { Alert } from "@chakra-ui/react";
import type { AdminMetricsOverview } from "@narriflow/validators/admin/metrics";
import { partialFigures } from "./retention";

/** Shown when a window reaches past what the database keeps. */
export function RetentionNotice({ data }: { data: AdminMetricsOverview | undefined }) {
  const figures = data ? partialFigures(data) : [];
  if (figures.length === 0) return null;
  return (
    <Alert.Root status="warning" size="sm">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>Some figures for this period are incomplete</Alert.Title>
        <Alert.Description>
          Old job records are deleted, and Free projects go after 72 hours. This affects {figures.join(", ")}.
        </Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}
