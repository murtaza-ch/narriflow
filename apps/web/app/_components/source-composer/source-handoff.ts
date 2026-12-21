/**
 * A file chosen on the landing page or home, carried to /upload. Within one visit it stays in memory; for a trip
 * through sign-up (which may leave the page) a copy up to 2 GiB is kept in IndexedDB. A larger file, a blocked
 * store or a stale copy comes back as `lost` with its name, so /upload can ask for the same file again.
 */

import type { DrivePick } from "@/app/(app)/upload/_lib/google-drive-picker";

const DB_NAME = "narriflow-handoff";
const STORE = "files";
const KEY = "source";
const NAME_KEY = "narriflow:handoff-file";
const MAX_KEPT_BYTES = 2 * 1024 ** 3;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

let inMemory: File | null = null;
let drivePick: DrivePick | null = null;

export type HandedOffFile = { kind: "file"; file: File } | { kind: "lost"; name: string } | { kind: "none" };

function openStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(mode: IDBTransactionMode, act: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openStore();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = act(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/**
 * Keeps `file` for /upload. With `acrossPages` (a trip through sign-up) a copy is written that survives leaving the
 * page; it resolves once that copy is written or has failed. Without it, the file is kept for this visit only.
 */
export async function handOffFile(file: File, { acrossPages = true }: { acrossPages?: boolean } = {}): Promise<void> {
  inMemory = file;
  try {
    window.sessionStorage.setItem(NAME_KEY, file.name);
  } catch {
    // Storage blocked: a lost file is asked for without its name.
  }
  if (!acrossPages) return;
  try {
    if (file.size > MAX_KEPT_BYTES) await run("readwrite", (store) => store.delete(KEY));
    else await run("readwrite", (store) => store.put({ file, keptAt: Date.now() }, KEY));
  } catch {
    // IndexedDB unavailable or full: the file lives in memory only.
  }
}

/** The handed-off file, once: later calls find nothing. */
export async function receiveHandedOffFile(): Promise<HandedOffFile> {
  let name: string | null = null;
  try {
    name = window.sessionStorage.getItem(NAME_KEY);
    window.sessionStorage.removeItem(NAME_KEY);
  } catch {
    // Storage blocked.
  }
  let kept: { file?: unknown; keptAt?: number } | undefined;
  try {
    kept = await run<{ file?: unknown; keptAt?: number } | undefined>("readonly", (store) => store.get(KEY));
    await run("readwrite", (store) => store.delete(KEY));
  } catch {
    kept = undefined;
  }
  const memory = inMemory;
  inMemory = null;
  if (memory) return { kind: "file", file: memory };
  if (kept?.file instanceof File && Date.now() - (kept.keptAt ?? 0) < MAX_AGE_MS) return { kind: "file", file: kept.file };
  return name ? { kind: "lost", name } : { kind: "none" };
}

/** A Google Drive choice made on home, carried to /upload within the visit; its access token is never stored. */
export function handOffDrivePick(pick: DrivePick): void {
  drivePick = pick;
}

/** The handed-off Drive choice. Reading it twice (React may run an initializer twice) gives the same pick. */
export function receiveDrivePick(): DrivePick | null {
  return drivePick;
}

/** The page that took `pick` lets it go, so no later page (Back, or a return to `?drive=1`) takes it again. */
export function forgetDrivePick(pick: DrivePick): void {
  if (drivePick === pick) drivePick = null;
}
