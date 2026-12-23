import { Box, chakra, Drawer, Flex, Portal, Stack } from "@chakra-ui/react";
import { CloseButton } from "@narriflow/ui/components/dialog";
import { useOpenAfterMount } from "@narriflow/ui/components/use-open-after-mount";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

/**
 * One record beside its list. `footer` holds its actions; the children are
 * sections, separated by hairlines.
 *
 * Releasing the page is this component's job, so callers need no care:
 * - It never mounts already open. Under StrictMode such a dialog registers its
 *   scroll lock and pointer block twice and only undoes one, which left the
 *   whole app dead after closing a record opened from its URL.
 * - On close it finishes closing first and only then calls `onClose`, so a
 *   caller that unmounts it at once (as a URL change does) unmounts a closed one.
 */
export function DetailDrawer({
  open,
  title,
  status,
  onClose,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  /** Beside the title. */
  status?: ReactNode;
  onClose(): void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const [closing, setClosing] = useState(false);
  const shown = useOpenAfterMount(open) && !closing;

  // The caller closed or swapped it: the next opening starts afresh.
  useEffect(() => {
    if (!open) setClosing(false);
  }, [open]);

  return (
    <Drawer.Root
      open={shown}
      onOpenChange={(details) => !details.open && setClosing(true)}
      onExitComplete={() => {
        if (closing) onClose();
      }}
      lazyMount
      unmountOnExit
    >
      <Portal>
        <Drawer.Backdrop />
        <Drawer.Positioner>
          <Drawer.Content maxW={{ base: "100%", sm: "560px" }}>
            <Drawer.Header borderBottomWidth="1px" borderColor="border.subtle" px="5" py="4">
              <Flex align="center" columnGap="3" rowGap="1" wrap="wrap" pe="10" minW="0">
                <Drawer.Title fontSize="16px" lineHeight="22px" fontWeight="600" overflowWrap="anywhere" minW="0">
                  {title}
                </Drawer.Title>
                {status}
              </Flex>
            </Drawer.Header>
            <Drawer.Body px="5" py="4">
              <Stack gap="4" css={{ "& > * + *": { borderTopWidth: "1px", borderColor: "var(--chakra-colors-border-subtle)", paddingTop: "16px" } }}>
                {children}
              </Stack>
            </Drawer.Body>
            {footer ? (
              <Drawer.Footer
                flexWrap="wrap"
                justifyContent="flex-start"
                gap="2"
                borderTopWidth="1px"
                borderColor="border.subtle"
                px="5"
                py="3"
              >
                {footer}
              </Drawer.Footer>
            ) : null}
            <Drawer.CloseTrigger asChild>
              <CloseButton size="sm" top="3" />
            </Drawer.CloseTrigger>
          </Drawer.Content>
        </Drawer.Positioner>
      </Portal>
    </Drawer.Root>
  );
}

/** IDs, codes, hashes and raw answers: there when needed, closed until then. */
export function TechnicalDetails({ title = "Technical details", children }: { title?: string; children: ReactNode }) {
  return (
    <Box as="details" css={{ "&[open] > summary > svg": { transform: "rotate(90deg)" } }}>
      <chakra.summary
        display="flex"
        alignItems="center"
        gap="1.5"
        cursor="pointer"
        fontSize="13px"
        fontWeight="500"
        color="fg.muted"
        listStyleType="none"
        _hover={{ color: "fg" }}
        css={{ "&::-webkit-details-marker": { display: "none" } }}
      >
        <ChevronRight size={14} aria-hidden />
        {title}
      </chakra.summary>
      <Stack gap="3" pt="3">
        {children}
      </Stack>
    </Box>
  );
}
