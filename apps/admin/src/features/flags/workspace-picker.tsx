import { Box, Field, Flex, Stack, Text } from "@chakra-ui/react";
import { adminSearchOptions } from "@narriflow/api-client/admin/search";
import { Button, IconButton } from "@narriflow/ui/components/button";
import { Input } from "@narriflow/ui/components/input";
import type { PricingTier } from "@narriflow/validators";
import type { AdminFlagRow } from "@narriflow/validators/admin/flags";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useState } from "react";
import { tierName } from "../../components/workspace-status";
import { answersEarlierText } from "../../lib/search-providers";
import { useAdminApi } from "../../lib/use-admin-api";
import { useDebounced } from "../../lib/use-debounced";

type Chosen = AdminFlagRow["workspaces"][number];

/** Names Workspaces by search: ID, name or owner email. */
export function WorkspacePicker({ chosen, onChange }: { chosen: Chosen[]; onChange(chosen: Chosen[]): void }) {
  const { transport, scope } = useAdminApi();
  const [text, setText] = useState("");
  const query = useDebounced(text.trim(), 200);
  const search = useQuery({ ...adminSearchOptions(transport, scope, query), enabled: query.length >= 2 });
  // Matches for earlier text are not offered: one press would add the wrong Workspace.
  const matches =
    query.length >= 2 && !answersEarlierText(text, query, search.isPlaceholderData)
      ? (search.data?.results ?? []).flatMap((result) =>
          result.kind === "workspace" && !chosen.some((workspace) => workspace.id === result.id) ? [result] : [],
        )
      : [];

  function add(match: (typeof matches)[number]) {
    onChange([...chosen, { id: match.id, name: match.name, tier: match.tier as PricingTier }]);
    setText("");
  }

  return (
    <Stack gap="2">
      <Field.Root>
        <Field.Label>Workspaces</Field.Label>
        <Input
          value={text}
          placeholder="Search by name, owner email or ID"
          autoComplete="off"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            // Enter picks a match; it must not save the flag.
            event.preventDefault();
            if (matches[0]) add(matches[0]);
          }}
        />
      </Field.Root>
      {matches.length > 0 ? (
        <Stack gap="0" borderWidth="1px" borderColor="border.subtle" borderRadius="l2" p="1">
          {matches.map((match) => (
            <Button key={match.id} type="button" size="xs" variant="ghost" justifyContent="space-between" onClick={() => add(match)}>
              <Text truncate>{match.name}</Text>
              <Text color="fg.muted" truncate>
                {match.ownerEmail}
              </Text>
            </Button>
          ))}
        </Stack>
      ) : null}
      {search.error ? (
        <Text role="alert" fontSize="12px" color="danger.fg">
          Search is unavailable. Try again.
        </Text>
      ) : null}
      {chosen.length > 0 ? (
        <Flex gap="1.5" wrap="wrap" as="ul" listStyleType="none">
          {chosen.map((workspace) => (
            <Flex as="li" key={workspace.id} align="center" gap="1" bg="bg.soft" borderRadius="l2" ps="2" fontSize="12px">
              <Box>
                {workspace.name} · {tierName(workspace.tier)}
              </Box>
              <IconButton
                type="button"
                size="2xs"
                variant="ghost"
                aria-label={`Remove ${workspace.name}`}
                onClick={() => onChange(chosen.filter((entry) => entry.id !== workspace.id))}
              >
                <X size={12} />
              </IconButton>
            </Flex>
          ))}
        </Flex>
      ) : null}
    </Stack>
  );
}
