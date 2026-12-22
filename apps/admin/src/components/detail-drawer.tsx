import { Drawer, Portal, Stack } from "@chakra-ui/react";
import { CloseButton } from "@narriflow/ui/components/dialog";
import type { ReactNode } from "react";

/** One record beside its list. `footer` holds its actions. */
export function DetailDrawer({
  open,
  title,
  onClose,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  onClose(): void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Drawer.Root open={open} onOpenChange={(details) => !details.open && onClose()} size="md" lazyMount unmountOnExit>
      <Portal>
        <Drawer.Backdrop />
        <Drawer.Positioner>
          <Drawer.Content>
            <Drawer.Header>
              <Drawer.Title fontSize="16px" overflowWrap="anywhere" pe="8">
                {title}
              </Drawer.Title>
            </Drawer.Header>
            <Drawer.Body>
              <Stack gap="4">{children}</Stack>
            </Drawer.Body>
            {footer ? (
              <Drawer.Footer flexWrap="wrap" justifyContent="flex-start">
                {footer}
              </Drawer.Footer>
            ) : null}
            <Drawer.CloseTrigger asChild>
              <CloseButton size="sm" />
            </Drawer.CloseTrigger>
          </Drawer.Content>
        </Drawer.Positioner>
      </Portal>
    </Drawer.Root>
  );
}
