"use client";

import { useRef } from "react";
import { Dialog, Flex, Portal, Stack, Text } from "@chakra-ui/react";
import { TriangleAlert } from "lucide-react";
import { Button } from "@narriflow/ui/components/button";

const actionProps = {
  h: "40px",
  px: "4",
  borderRadius: "10px",
  fontSize: "14px",
  fontWeight: "500",
} as const;

/**
 * Shown when the person leaves the Studio while their edits exist only in this tab: no Device Draft
 * holds them and the leave checkpoint did not save them. Stay is the default; it closes by itself once
 * the save lands. Leaving discards the edits.
 * Studio tokens only (it renders in a portal, outside the always-dark editor).
 */
export function LeaveUnsavedDialog({
  open,
  onStay,
  onLeave,
}: {
  open: boolean;
  onStay: () => void;
  onLeave: () => void;
}) {
  const stayRef = useRef<HTMLButtonElement>(null);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(e) => {
        if (!e.open) onStay();
      }}
      initialFocusEl={() => stayRef.current}
      placement="center"
    >
      <Portal>
        <Dialog.Backdrop zIndex={300} />
        <Dialog.Positioner zIndex={310}>
          <Dialog.Content
            w="min(420px, 92vw)"
            maxW="min(420px, 92vw)"
            bg="studio.surface"
            color="studio.fg"
            borderRadius="14px"
            p="6"
          >
            <Flex boxSize="40px" mb="4" align="center" justify="center" borderRadius="full" bg="studio.raised" color="studio.danger" aria-hidden>
              <TriangleAlert size={18} />
            </Flex>
            <Stack gap="2">
              <Dialog.Title asChild>
                <Text fontSize="17px" fontWeight="500" letterSpacing="-0.01em" color="studio.fg">
                  Your edits aren't saved yet
                </Text>
              </Dialog.Title>
              <Dialog.Description asChild>
                <Text fontSize="14px" color="studio.fgMuted" lineHeight="1.6">
                  These edits aren't saved to Narriflow yet, and this browser can't keep a recovery copy. Stay to
                  keep them, or leave and lose them.
                </Text>
              </Dialog.Description>
            </Stack>
            <Flex justify="flex-end" gap="2" mt="6">
              <Button
                ref={stayRef}
                {...actionProps}
                bg="studio.raised"
                color="studio.fg"
                _hover={{ bg: "studio.borderStrong" }}
                onClick={onStay}
              >
                Stay
              </Button>
              <Button
                {...actionProps}
                bg="studio.danger"
                color="studio.canvas"
                _hover={{ bg: "studio.dangerBorder" }}
                onClick={onLeave}
              >
                Leave without saving
              </Button>
            </Flex>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
