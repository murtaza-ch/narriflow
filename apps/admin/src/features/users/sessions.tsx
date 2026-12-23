import { Box, Flex, Stack, Text } from "@chakra-ui/react";
import { adminUserSessionsOptions } from "@narriflow/api-client/admin/users";
import { Button } from "@narriflow/ui/components/button";
import { Bone } from "@narriflow/ui/components/page-loading";
import { useQuery } from "@tanstack/react-query";
import { CopyableId } from "../../components/copyable-id";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { ToneBadge } from "../../components/tone-badge";
import { useAdminApi } from "../../lib/use-admin-api";

/** Read live from Clerk, so it loads and fails apart from the rest of the page. */
export function SessionsPanel({ id }: { id: string }) {
  const { transport, scope } = useAdminApi();
  const result = useQuery(adminUserSessionsOptions(transport, scope, id));
  const data = result.data;

  return (
    <Panel title="Sessions">
      {result.error && !data ? (
        <ErrorState error={result.error} onRetry={() => void result.refetch()} />
      ) : !data ? (
        <Bone h="12" w="full" />
      ) : !data.available ? (
        <Stack gap="2" align="flex-start">
          <Text role="status" fontSize="13px" color="warning.fg">
            Clerk did not answer, so sessions cannot be shown.
          </Text>
          <Button size="xs" variant="outline" loading={result.isFetching} onClick={() => void result.refetch()}>
            Retry
          </Button>
        </Stack>
      ) : (
        <Stack gap="3" fontSize="13px" lineHeight="20px">
          {data.banned ? (
            <Box>
              <ToneBadge tone="danger">Sign-in is banned in Clerk</ToneBadge>
            </Box>
          ) : null}
          {data.sessions.length === 0 ? (
            <Text color="fg.muted">No live sessions.</Text>
          ) : (
            <Stack as="ul" gap="0" listStyleType="none">
              {data.sessions.map((session) => (
                <Box
                  as="li"
                  key={session.id}
                  py="2.5"
                  borderTopWidth="1px"
                  borderColor="border.subtle"
                  _first={{ borderTopWidth: "0", pt: "0" }}
                  _last={{ pb: "0" }}
                >
                  <Flex justify="space-between" gap="3" align="baseline">
                    <Text fontWeight="500">{[session.browser, session.device].filter(Boolean).join(" · ") || "Unknown device"}</Text>
                    <Text fontSize="12px" color="fg.muted">
                      <RelativeTime value={session.lastActiveAt} />
                    </Text>
                  </Flex>
                  <Text fontSize="12px" lineHeight="16px" color="fg.muted">
                    {[session.location, session.ipAddress].filter(Boolean).join(" · ") || "Unknown place"}
                  </Text>
                  <Flex justify="space-between" gap="3" align="center" wrap="wrap" fontSize="12px" color="fg.muted">
                    <Text>
                      Expires <RelativeTime value={session.expiresAt} />
                    </Text>
                    <CopyableId value={session.id} label="session ID" />
                  </Flex>
                </Box>
              ))}
            </Stack>
          )}
        </Stack>
      )}
    </Panel>
  );
}
