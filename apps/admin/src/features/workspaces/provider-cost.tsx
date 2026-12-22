import { adminWorkspaceCostOptions } from "@narriflow/api-client/admin/metrics";
import { Bone } from "@narriflow/ui/components/page-loading";
import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "../../components/error-state";
import { Money } from "../../components/money";
import { Panel } from "../../components/panel";
import { Property, PropertyList } from "../../components/property-list";
import { useAdminApi } from "../../lib/use-admin-api";

const amount = (usd: number) => <Money amountMinor={Math.round(usd * 100)} />;

/** What this Workspace cost to run lately, against what it pays. */
export function ProviderCost({ id }: { id: string }) {
  const { transport, scope } = useAdminApi();
  const { data, error, refetch } = useQuery(adminWorkspaceCostOptions(transport, scope, id));

  return (
    <Panel
      title="Cost and margin, last 30 days"
      description="Estimates. Compute and transcription only, not AI model use or shared invoices. Revenue is today's list price for 30 days."
    >
      {data ? (
        <PropertyList>
          <Property label="Est. revenue">{amount(data.revenueUsd)}</Property>
          <Property label="Compute">{amount(data.computeUsd)}</Property>
          <Property label="Transcription">{amount(data.transcriptionUsd)}</Property>
          <Property label="Est. cost">{amount(data.costUsd)}</Property>
          <Property label="Est. margin">{amount(data.marginUsd)}</Property>
        </PropertyList>
      ) : error ? (
        <ErrorState error={error} onRetry={() => void refetch()} />
      ) : (
        <Bone h="24" w="full" />
      )}
    </Panel>
  );
}
