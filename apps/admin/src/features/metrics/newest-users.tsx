import { Avatar, Box, Flex, Link as ChakraLink, Stack, Text } from "@chakra-ui/react";
import { adminUserListOptions } from "@narriflow/api-client/admin/users";
import { Bone } from "@narriflow/ui/components/page-loading";
import { adminUsersListQuery } from "@narriflow/validators/admin/users";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ErrorState } from "../../components/error-state";
import { Panel } from "../../components/panel";
import { RelativeTime } from "../../components/relative-time";
import { useAdminApi } from "../../lib/use-admin-api";

const NEWEST = adminUsersListQuery.parse({ sort: "createdAt:desc", limit: "5" });

/** The last five people to sign up, from the users list itself. */
export function NewestUsers() {
  const { transport, scope } = useAdminApi();
  const users = useQuery(adminUserListOptions(transport, scope, NEWEST));
  const items = users.data?.items;

  return (
    <Panel
      title="Newest users"
      actions={
        <ChakraLink asChild fontSize="12px" color="fg.muted" _hover={{ color: "fg" }}>
          <Link to="/users">All users</Link>
        </ChakraLink>
      }
      flush
    >
      {!items ? (
        users.error ? (
          <ErrorState error={users.error} onRetry={() => void users.refetch()} />
        ) : (
          <Stack gap="0" px="4" pb="2">
            {[0, 1, 2, 3, 4].map((row) => (
              <Flex key={row} align="center" gap="3" h="12">
                <Bone boxSize="7" borderRadius="full" />
                <Stack gap="1" flex="1">
                  <Bone h="3" w="32" />
                  <Bone h="3" w="44" />
                </Stack>
              </Flex>
            ))}
          </Stack>
        )
      ) : items.length === 0 ? (
        <Text fontSize="13px" color="fg.muted" px="4" pb="4">
          No users yet
        </Text>
      ) : (
        <Box as="ul" listStyleType="none" pb="1">
          {items.map((user) => (
            <Box as="li" key={user.id}>
              <ChakraLink
                asChild
                display="flex"
                alignItems="center"
                gap="3"
                px="4"
                h="12"
                color="fg"
                _hover={{ bg: "bg.soft", textDecoration: "none" }}
                _focusVisible={{ outlineOffset: "-2px" }}
              >
                <Link to="/users/$id" params={{ id: user.id }}>
                  <Avatar.Root size="xs" flexShrink={0} aria-hidden>
                    <Avatar.Fallback name={user.name ?? user.email ?? undefined} />
                    {user.imageUrl ? <Avatar.Image src={user.imageUrl} alt="" /> : null}
                  </Avatar.Root>
                  <Box flex="1" minW="0">
                    <Text fontSize="13px" lineHeight="20px" fontWeight="500" truncate>
                      {user.name ?? user.email ?? user.id}
                    </Text>
                    {user.name && user.email ? (
                      <Text fontSize="12px" lineHeight="16px" color="fg.muted" truncate>
                        {user.email}
                      </Text>
                    ) : null}
                  </Box>
                  <Text fontSize="12px" color="fg.muted" flexShrink={0}>
                    <RelativeTime value={user.createdAt} />
                  </Text>
                </Link>
              </ChakraLink>
            </Box>
          ))}
        </Box>
      )}
    </Panel>
  );
}
