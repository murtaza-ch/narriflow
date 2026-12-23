import { useState } from "react";

/**
 * Dialogs opened by something that can go away: a menu, or a button the change
 * itself removes. One whose outcome is unknown stays mounted, hidden, so choosing
 * the same action again, or the notice `ActionDialog` leaves, shows it as it was.
 */
export function useMenuDialogs<Choice>(keyOf: (choice: Choice) => string) {
  const [mounted, setMounted] = useState<readonly Choice[]>([]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  // One function for good, so table columns that hold it are not rebuilt.
  const [choose] = useState(() => (choice: Choice) => {
    const key = keyOf(choice);
    // After the menu has given the focus back, or the dialog closes at once.
    setTimeout(() => {
      setMounted((list) => (list.some((entry) => keyOf(entry) === key) ? list : [...list, choice]));
      setOpenKey(key);
    }, 0);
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
          onReopen: () => setOpenKey(key),
          onClose(unresolved: boolean) {
            setOpenKey(null);
            if (!unresolved) setMounted((list) => list.filter((entry) => keyOf(entry) !== key));
          },
        },
      };
    }),
  };
}
