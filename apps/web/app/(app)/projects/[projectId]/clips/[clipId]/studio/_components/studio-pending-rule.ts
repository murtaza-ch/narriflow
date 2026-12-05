/**
 * The one rule for "may a Studio in another tab hold edits the cloud lacks?", shared by the Studio's own
 * barriers (a reader tab) and the project page's server-read guards. Each caller injects how it looks.
 *
 * - `"unsaved"`: the writing Studio itself answered that it holds unsaved edits (from memory, over the clip's
 *   BroadcastChannel).
 * - `"draft"`: nobody answered, but this device holds a Device Draft that differs from the cloud document.
 *   Someone may still be editing, or the draft may be a leftover; either way the cloud is not the whole story.
 * - `"unknown"`: a writer is registered (Web Lock or lease), stayed silent, and no draft shows its edits, so it
 *   cannot be shown clean (a writer whose draft writes fail keeps its edits in memory only).
 * - `null`: the writer answered clean, or nothing shows edits the cloud lacks. A writer that cannot be detected
 *   at all (storage cannot be written, or no readable lock list) and does not answer is allowed too, so people whose browser
 *   blocks everything are not locked out of the project page.
 */
export type PendingStudioEdits = "unsaved" | "draft" | "unknown" | null;

/**
 * - `"present"`: a Web Lock or a storage lease says another tab writes this clip.
 * - `"absent"`: storage accepts writes (so no writer is degraded) and any Web Lock list could be read, and
 *   neither shows anybody.
 * - `"undetectable"`: storage writes fail, or the browser has Web Locks but would not list them, so a writer
 *   that registers nowhere (a degraded one) or whose lock cannot be seen would look exactly like no writer.
 */
export type OtherWriterPresence = "present" | "absent" | "undetectable";

export interface OtherWriterProbe {
  presence: OtherWriterPresence;
  /** What the writer(s) said: `true` if any holds unsaved edits, `false` if all who answered are clean, `null` if none answered. */
  unsaved: boolean | null;
}

export const NO_OTHER_WRITER: OtherWriterProbe = { presence: "absent", unsaved: null };

export interface PendingEditsSeams {
  /** Looks for another writer and asks it. A rejection counts as nobody found. */
  probeWriter(): Promise<OtherWriterProbe>;
  /** Whether a Device Draft on this device differs from the cloud document. A rejection (unreadable store) counts as no. */
  draftDiffers(): Promise<boolean>;
}

export async function decidePendingEdits(seams: PendingEditsSeams): Promise<PendingStudioEdits> {
  let probe = NO_OTHER_WRITER;
  try {
    probe = await seams.probeWriter();
  } catch {
    probe = NO_OTHER_WRITER;
  }
  // The writer's own word, from memory, outranks what the stores happen to hold.
  if (probe.unsaved !== null) return probe.unsaved ? "unsaved" : null;
  let draftDiffers = false;
  try {
    draftDiffers = await seams.draftDiffers();
  } catch {
    draftDiffers = false;
  }
  if (draftDiffers) return "draft";
  return probe.presence === "present" ? "unknown" : null;
}
