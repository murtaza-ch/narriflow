import { useEffect, useRef } from "react";
import { NAV_ITEMS } from "../../lib/navigation";
import { createShortcutReader, isShortcutBlocked, type ShortcutAction } from "../../lib/shortcuts";

const GO_KEYS = new Set(NAV_ITEMS.map((item) => item.key));
const OPEN_DIALOG = "[role='dialog']:not([hidden]), [role='alertdialog']:not([hidden])";

export function useShortcuts(handlers: {
  /** Cmd or Ctrl with K. Works from inside fields too. */
  palette(): void;
  act(action: ShortcutAction): void;
}): void {
  const latest = useRef(handlers);
  latest.current = handlers;

  useEffect(() => {
    const read = createShortcutReader(GO_KEYS);
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      const dialogOpen = document.querySelector(OPEN_DIALOG) !== null;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        latest.current.palette();
        return;
      }
      const action = read({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        repeat: event.repeat,
        blocked: dialogOpen || isShortcutBlocked(event.target),
        at: event.timeStamp,
      });
      if (!action) return;
      event.preventDefault();
      latest.current.act(action);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
