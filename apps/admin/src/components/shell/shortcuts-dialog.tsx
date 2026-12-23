import { Flex, Kbd, Stack, Text } from "@chakra-ui/react";
import { CloseButton, Dialog, Portal } from "@narriflow/ui/components/dialog";
import { NAV_ITEMS } from "../../lib/navigation";

const GENERAL: readonly [string, string[]][] = [
  ["Search and go to", ["⌘ / Ctrl", "K"]],
  ["Search this page", ["/"]],
  ["Show shortcuts", ["?"]],
  ["Next or previous row", ["J", "K"]],
];

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  return (
    <Dialog.Root open={open} onOpenChange={(details) => !details.open && onClose()} placement="center" lazyMount unmountOnExit>
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content maxW="sm" maxH="calc(100dvh - 48px)">
            <Dialog.Header>
              <Dialog.Title fontSize="16px" lineHeight="22px" fontWeight="600">
                Keyboard shortcuts
              </Dialog.Title>
            </Dialog.Header>
            <Dialog.Body overflowY="auto">
              <Stack gap="4">
                <List entries={GENERAL} />
                <Stack gap="2">
                  <Text fontSize="12px" color="fg.muted">
                    Press G, then
                  </Text>
                  <List entries={NAV_ITEMS.map((item) => [item.label, [item.key.toUpperCase()]] as [string, string[]])} />
                </Stack>
              </Stack>
            </Dialog.Body>
            <Dialog.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Dialog.CloseTrigger>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}

function List({ entries }: { entries: readonly [string, string[]][] }) {
  return (
    <Stack as="ul" gap="1.5" listStyleType="none" fontSize="13px">
      {entries.map(([label, keys]) => (
        <Flex as="li" key={label} justify="space-between" gap="3">
          <Text>{label}</Text>
          <Flex gap="1">
            {keys.map((key) => (
              <Kbd key={key} size="sm">
                {key}
              </Kbd>
            ))}
          </Flex>
        </Flex>
      ))}
    </Stack>
  );
}
