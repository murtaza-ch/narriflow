import { Box, chakra, Flex, InputGroup, Stack, Text } from "@chakra-ui/react";
import { CloseButton, Dialog, Portal } from "@narriflow/ui/components/dialog";
import { Input } from "@narriflow/ui/components/input";
import { useQueries } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { type KeyboardEvent, useDeferredValue, useEffect, useId, useRef, useState } from "react";
import { signedInClient } from "../../lib/api";
import { useApp } from "../../lib/app-context";
import { answersEarlierText, type SearchResult, searchProviders } from "../../lib/search-providers";
import { useDebounced } from "../../lib/use-debounced";

export function CommandPalette({ open, onClose }: { open: boolean; onClose(): void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(details) => !details.open && onClose()}
      placement="top"
      initialFocusEl={() => input.current}
      lazyMount
      unmountOnExit
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW="lg" mt={{ base: "4", md: "16" }}>
            <Dialog.Title srOnly>Search and go to</Dialog.Title>
            <Palette inputRef={input} onClose={onClose} />
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

function Palette({ inputRef, onClose }: { inputRef: React.RefObject<HTMLInputElement | null>; onClose(): void }) {
  const { runtime } = useApp();
  const navigate = useNavigate();
  const router = useRouter();
  const id = useId();
  const [text, setText] = useState("");
  const query = useDeferredValue(text.trim());
  const paused = useDebounced(query, 200);
  const [active, setActive] = useState(0);

  const answers = useQueries({
    queries: searchProviders.map((provider) => {
      const asked = provider.remote ? paused : query;
      return {
        queryKey: ["nf-admin", "palette", provider.id, asked],
        queryFn: async ({ signal }: { signal: AbortSignal }) =>
          provider.search(asked, { client: signedInClient(runtime), signal }),
        placeholderData: (previous: SearchResult[] | undefined) => previous,
      };
    }),
  });
  // Until the remote answer for what is typed arrives, the list is not final.
  const searching = query !== paused || answers.some((answer) => answer.isFetching);
  const failed = answers.some((answer) => answer.isError);
  const groups = searchProviders
    .map((provider, index) => ({
      provider,
      results: answers[index]?.data ?? [],
      // Remote results still on screen for earlier text.
      stale: provider.remote === true && answersEarlierText(text, paused, answers[index]?.isPlaceholderData === true),
    }))
    .filter((group) => group.results.length > 0);
  const results = groups.flatMap((group) => group.results);
  const staleResults = new Set(groups.flatMap((group) => (group.stale ? group.results : [])));
  const current = results[Math.min(active, results.length - 1)];
  const optionId = (result: SearchResult) => `${id}-${result.id}`;

  useEffect(() => {
    if (current) document.getElementById(optionId(current))?.scrollIntoView({ block: "nearest" });
  });

  function choose(result: SearchResult, newTab: boolean) {
    // Neither Enter nor a click may open an account that answered a shorter search.
    if (staleResults.has(result)) return;
    if (newTab) {
      window.open(router.buildLocation(result.link as never).href, "_blank", "noopener");
    } else {
      void navigate(result.link as never);
    }
    onClose();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((index) => (results.length ? (index + step + results.length) % results.length : 0));
    } else if (event.key === "Enter" && current) {
      event.preventDefault();
      choose(current, event.metaKey || event.ctrlKey);
    }
  }

  return (
    <Stack gap="0">
      <Box p="3" pe="12">
        <InputGroup startElement={<Search size={15} aria-hidden />}>
          <Input
            ref={inputRef}
            role="combobox"
            aria-label="Search and go to"
            aria-expanded={results.length > 0}
            aria-controls={`${id}-list`}
            aria-activedescendant={current ? optionId(current) : undefined}
            aria-autocomplete="list"
            autoComplete="off"
            spellCheck={false}
            placeholder="Search users, Workspaces or pages"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
        </InputGroup>
      </Box>
      <Box id={`${id}-list`} role="listbox" aria-label="Results" maxH="min(360px, 50dvh)" overflowY="auto" px="2" pb="2">
        {groups.map(({ provider, results: entries }) => (
          <Box key={provider.id} role="group" aria-label={provider.group}>
            <Text aria-hidden fontSize="12px" color="fg.subtle" px="2" pt="2" pb="1">
              {provider.group}
            </Text>
            {entries.map((result) => (
              <chakra.div
                key={result.id}
                id={optionId(result)}
                role="option"
                aria-selected={result === current}
                aria-disabled={staleResults.has(result)}
                opacity={staleResults.has(result) ? 0.5 : undefined}
                display="flex"
                alignItems="center"
                gap="2.5"
                px="2.5"
                minH="9"
                borderRadius="8px"
                fontSize="14px"
                cursor="pointer"
                bg={result === current ? "bg.soft" : undefined}
                onPointerMove={() => setActive(results.indexOf(result))}
                onClick={(event) => choose(result, event.metaKey || event.ctrlKey)}
              >
                {result.icon ? <result.icon size={15} aria-hidden /> : null}
                <Flex flex="1" minW="0">
                  <Text truncate>{result.label}</Text>
                </Flex>
                {result.hint ? (
                  <Text fontSize="12px" color="fg.subtle" truncate>
                    {result.hint}
                  </Text>
                ) : null}
              </chakra.div>
            ))}
          </Box>
        ))}
        {failed ? (
          <Text role="alert" fontSize="13px" color="danger.fg" px="2.5" py="2">
            Users and Workspaces could not be searched.
          </Text>
        ) : null}
        {results.length === 0 && !failed ? (
          <Text role="status" fontSize="13px" color="fg.muted" px="2.5" py="4">
            {searching ? "Searching…" : `Nothing matches “${query}”.`}
          </Text>
        ) : null}
      </Box>
    </Stack>
  );
}
