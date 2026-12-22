import { Portal, Tooltip, VisuallyHidden } from "@chakra-ui/react";
import { type ButtonHTMLAttributes, cloneElement, type ReactElement, useId } from "react";

/**
 * A button that cannot be used now. It stays focusable, unlike a disabled one,
 * so the reason is reachable from the keyboard.
 */
export function BlockedButton({ reason, children }: { reason: string; children: ReactElement<ButtonHTMLAttributes<HTMLButtonElement>> }) {
  const id = useId();
  return (
    <>
      <Tooltip.Root closeOnClick={false}>
        <Tooltip.Trigger asChild>
          {cloneElement(children, {
            "aria-disabled": true,
            "aria-describedby": id,
            onClick: (event) => event.preventDefault(),
          })}
        </Tooltip.Trigger>
        <Portal>
          <Tooltip.Positioner>
            <Tooltip.Content>{reason}</Tooltip.Content>
          </Tooltip.Positioner>
        </Portal>
      </Tooltip.Root>
      <VisuallyHidden id={id}>{reason}</VisuallyHidden>
    </>
  );
}
