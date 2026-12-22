import { useState } from "react";

/**
 * Dialogs that a menu opens. One whose outcome is unknown stays mounted, hidden,
 * so choosing the same action again shows it as it was left.
 */
export function useMenuDialogs<Choice>(keyOf: (choice: Choice) => string) {
  const [mounted, setMounted] = useState<readonly Choice[]>([]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  // One function for good, so table columns that hold it are not rebuilt.
  const [choose] = useState(() => (choice: Choice) => {
    const key = keyOf(choice);
    setMounted((list) => (list.some((entry) => keyOf(entry) === key) ? list : [...list, choice]));
    setOpenKey(key);
  });

  return {
    choose,
    /** One element each: pass `opening` to the dialog. */
    dialogs: mounted.map((choice) => {
      const key = keyOf(choice);
      return {
        key,
        choice,
        opening: {
          open: key === openKey,
          onClose(unresolved: boolean) {
            setOpenKey(null);
            if (!unresolved) setMounted((list) => list.filter((entry) => keyOf(entry) !== key));
          },
        },
      };
    }),
  };
}
