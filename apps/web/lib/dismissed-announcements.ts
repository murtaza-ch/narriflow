/** Banners a person has closed, kept in this browser only. */
const KEY = "narriflow:dismissed-announcements";
/** Old ids fall off; an announcement that old has ended. */
const KEPT = 50;

export function readDismissed(storage?: Pick<Storage, "getItem">): string[] {
  try {
    const stored: unknown = JSON.parse((storage ?? window.localStorage).getItem(KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    // Blocked storage or a damaged value: the banner shows again.
    return [];
  }
}

export function dismissAnnouncement(id: string, storage?: Pick<Storage, "getItem" | "setItem">): void {
  try {
    const target = storage ?? window.localStorage;
    const next = [...readDismissed(target).filter((entry) => entry !== id), id].slice(-KEPT);
    target.setItem(KEY, JSON.stringify(next));
  } catch {
    // It stays closed until the page reloads.
  }
}
