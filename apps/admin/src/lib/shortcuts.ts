/** Single-key shortcuts. `G` starts a two-key sequence that goes to a page. */

export const SEQUENCE_TIMEOUT_MS = 1_500;

export type ShortcutAction =
  | { type: "search" }
  | { type: "help" }
  | { type: "go"; key: string };

export interface KeyPress {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  /** Focus is in a field, or a dialog or menu is open. */
  blocked: boolean;
  at: number;
}

export function createShortcutReader(goKeys: ReadonlySet<string>) {
  let goStartedAt: number | null = null;
  return (press: KeyPress): ShortcutAction | null => {
    if (press.blocked || press.metaKey || press.ctrlKey || press.altKey || press.repeat) {
      goStartedAt = null;
      return null;
    }
    // Shift arrives as its own keydown before "?".
    if (press.key === "Shift") return null;
    const key = press.key.toLowerCase();
    const inSequence = goStartedAt !== null && press.at - goStartedAt <= SEQUENCE_TIMEOUT_MS;
    goStartedAt = null;
    if (inSequence) return goKeys.has(key) ? { type: "go", key } : null;
    if (key === "g") {
      goStartedAt = press.at;
      return null;
    }
    if (key === "/") return { type: "search" };
    if (key === "?") return { type: "help" };
    return null;
  };
}

const BLOCKING = [
  "input",
  "textarea",
  "select",
  "[contenteditable]:not([contenteditable='false'])",
  "[role='dialog']",
  "[role='alertdialog']",
  "[role='menu']",
  "[role='listbox']",
  "[role='combobox']",
].join(",");

export function isShortcutBlocked(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(BLOCKING) !== null;
}
