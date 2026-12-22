import { Box, Flex, Link as ChakraLink, Stack, Text } from "@chakra-ui/react";
import { adminJobListOptions } from "@narriflow/api-client/admin/jobs";
import { Bone } from "@narriflow/ui/components/page-loading";
import { type AdminJobRow, adminJobListQueries } from "@narriflow/validators/admin/jobs";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { failureName } from "../../lib/failure-names";
import { useAdminApi } from "../../lib/use-admin-api";

const SHOWN = 5;
const KINDS = ["imports", "runs"] as const;

/** The newest failed imports and runs, each leading to its list. */
export function RecentFailures({ id }: { id: string }) {
  const { transport, scope } = useAdminApi();
  const query = (kind: (typeof KINDS)[number]) =>
    adminJobListOptions(
      transport,
      scope,
      kind,
      adminJobListQueries[kind].parse({ workspaceId: id, status: "failed", updated: "365d", limit: SHOWN }),
    );
  const imports = useQuery(query("imports"));
  const runs = useQuery(query("runs"));
  const error = imports.error ?? runs.error;
  const rows =
    imports.data && runs.data
      ? [...imports.data.items, ...runs.data.items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, SHOWN)
      : null;

  return (
    <Panel
      title="Recent failures"
      actions={
        <ChakraLink asChild fontSize="13px" fontWeight="500" color="accent.fg">
          <Link to="/workspaces/$id/jobs" params={{ id }}>
            All projects and jobs
          </Link>
        </ChakraLink>
      }
    >
      {rows ? (
        rows.length === 0 ? (
          <Text fontSize="13px" lineHeight="20px" color="fg.muted">
            No failed imports or runs.
          </Text>
        ) : (
          <Stack as="ul" gap="0" listStyleType="none">
            {rows.map((job) => (
              <Failure key={`${job.kind}-${job.id}`} workspaceId={id} job={job} />
            ))}
          </Stack>
        )
      ) : error ? (
        <ErrorState
          error={error}
          onRetry={() => {
            void imports.refetch();
            void runs.refetch();
          }}
        />
      ) : (
        <Bone h="24" w="full" />
      )}
    </Panel>
  );
}

function Failure({ workspaceId, job }: { workspaceId: string; job: AdminJobRow }) {
  const { stage, cause } = failureName(job.type, job.errorCode ?? "unknown");
  return (
    <Box as="li" borderTopWidth="1px" borderColor="border.subtle" _first={{ borderTopWidth: "0" }}>
      <ChakraLink asChild display="block" color="fg" py="2.5" _hover={{ textDecoration: "none", bg: "bg.soft" }}>
        <Link
          to="/workspaces/$id/jobs"
          params={{ id: workspaceId }}
          search={{ view: job.kind, status: "failed", updated: "365d" } as never}
          title={job.errorCode ?? undefined}
        >
          <Flex justify="space-between" gap="3" align="baseline" fontSize="13px" lineHeight="20px">
            <Text fontWeight="500" minW="0" overflowWrap="anywhere">
              {stage} · {cause}
            </Text>
            <Text fontSize="12px" color="fg.muted" flexShrink={0}>
              <RelativeTime value={job.updatedAt} />
            </Text>
          </Flex>
          <Text fontSize="12px" lineHeight="16px" color="fg.muted" truncate>
            {job.project.title}
          </Text>
        </Link>
      </ChakraLink>
    </Box>
  );
}
