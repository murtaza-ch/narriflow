import { Prisma } from "@prisma/client";
import {
  libraryMediaReferences,
  removeLibraryMedia,
  type EditorDocument,
  type LibraryMediaLayer,
  type LibraryMediaReference,
} from "@narriflow/validators";
import type { BrandOwner } from "./brand-ownership";
import { ExpectedDomainFailureError, type ExpectedDomainFailureDetails } from "./expected-domain-failure";

/**
 * The Workspace library lock (plan D7). Every transaction that writes a reference to a library file takes it
 * shared; the delete takes it exclusive. One key per Workspace, so writers never wait for each other and the
 * delete waits for every writer that already passed its guard.
 */
export function libraryLockKey(workspaceId: string): string {
  return `asset-library-refs:${workspaceId}`;
}

type Tx = Pick<Prisma.TransactionClient, "$queryRaw">;

export interface LibraryReferenceIds {
  visualIds: readonly string[];
  audioIds: readonly string[];
}

export interface LiveLibraryReferences {
  liveVisualIds: ReadonlySet<string>;
  liveAudioIds: ReadonlySet<string>;
}

/** Ids the way Postgres compares a uuid: lower case, once, in the order its index sorts them. */
function normalized(ids: readonly string[]): string[] {
  return [...new Set(ids.map((id) => id.toLowerCase()))].sort();
}

/**
 * Takes the library lock shared. Rule for every reference-writing transaction (Sol R3-1): this is the FIRST lock
 * taken after BEGIN, before any Project, Clip, ClipRender, run, receipt, `VisualAsset`, `AudioAsset` or brand kit
 * row and before `lockBrandOwner`. The delete takes the exclusive lock first too, so a writer waiting here holds
 * nothing the delete needs and no cycle can form. A caller that does not yet know its ids takes it here and runs
 * `liveLibraryReferences` later, under the lock it holds. `pg_advisory_xact_lock_shared` returns void, which the
 * driver cannot decode, so the result is turned into a boolean as `lockBrandOwner` does.
 */
export async function acquireLibraryLockShared(tx: Tx, workspaceId: string): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${libraryLockKey(workspaceId)}, 0)) IS NULL AS "locked"`;
}

/** The delete (ticket 11). Takes the library lock exclusive, first in its transaction. Released at commit. */
export async function lockLibraryForDelete(tx: Tx, workspaceId: string): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${libraryLockKey(workspaceId)}, 0)) IS NULL AS "locked"`;
}

/**
 * Which of the named files are live, under the shared lock the caller already holds. Locks the live rows
 * `FOR SHARE` in id order, so a delete (which locks them `FOR UPDATE`) cannot commit between this read and the
 * caller's write. Curated audio (no owner) is only checked: it is never deleted by a Workspace.
 */
export async function liveLibraryReferences(
  tx: Tx,
  scope: { workspaceId: string; owner: BrandOwner },
  ids: LibraryReferenceIds,
): Promise<LiveLibraryReferences> {
  const visualIds = normalized(ids.visualIds);
  const audioIds = normalized(ids.audioIds);
  const liveVisualIds = new Set<string>();
  const liveAudioIds = new Set<string>();
  if (visualIds.length > 0) {
    const owner = scope.owner.workspaceId
      ? Prisma.sql`"workspaceId" = ${scope.owner.workspaceId}::uuid`
      : Prisma.sql`"userId" = ${scope.owner.userId}::uuid`;
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "VisualAsset" WHERE "id" = ANY(${visualIds}::uuid[]) AND ${owner} AND "deletedAt" IS NULL ORDER BY "id" FOR SHARE`;
    for (const row of rows) liveVisualIds.add(row.id.toLowerCase());
  }
  if (audioIds.length > 0) {
    const own = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "AudioAsset" WHERE "id" = ANY(${audioIds}::uuid[]) AND "workspaceId" = ${scope.workspaceId}::uuid AND "userId" IS NOT NULL AND "deletedAt" IS NULL ORDER BY "id" FOR SHARE`;
    for (const row of own) liveAudioIds.add(row.id.toLowerCase());
    const curated = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "AudioAsset" WHERE "id" = ANY(${audioIds}::uuid[]) AND "userId" IS NULL AND "deletedAt" IS NULL`;
    for (const row of curated) liveAudioIds.add(row.id.toLowerCase());
  }
  return { liveVisualIds, liveAudioIds };
}

/**
 * Writers. Takes the library lock shared, locks the live rows among `ids` and returns which ids are live
 * (any provenance). Both lists empty: no statement, no lock.
 *
 * Rules for the caller (plan D7, ticket 09):
 * - Call it before the transaction locks any `VisualAsset`, `AudioAsset` or brand kit row and before
 *   `lockBrandOwner`; those are the only locks the delete takes. A caller that holds Project, Clip or run row locks
 *   takes `acquireLibraryLockShared` before them instead and calls `liveLibraryReferences` later.
 * - Write the reference only after this returns.
 * - It is correct at Read Committed and at Serializable. At Serializable the `FOR SHARE` turns a stale snapshot
 *   into SQLSTATE 40001, so the caller must be inside a retry wrapper (`withSerializableTransaction`, or a
 *   loop that treats `transactionConflict(error)` as "run again").
 */
export async function guardLibraryReferences(
  tx: Tx,
  scope: { workspaceId: string; owner: BrandOwner },
  ids: LibraryReferenceIds,
): Promise<LiveLibraryReferences> {
  if (ids.visualIds.length === 0 && ids.audioIds.length === 0) {
    return { liveVisualIds: new Set(), liveAudioIds: new Set() };
  }
  await acquireLibraryLockShared(tx, scope.workspaceId);
  return liveLibraryReferences(tx, scope, ids);
}

/** A Motion Graphic image slot whose file is not live: the graphic stays and loses only this slot. */
export interface LibraryMissingGraphicSlot {
  graphicId: string;
  slot: string;
}

/**
 * The layers of a document that name a file that is not live, by kind. Empty arrays are kept so details have one
 * shape. `graphicSlots` names the exact dead slots of the graphics in `graphicIds`, so "Remove missing media"
 * clears those and no other slot.
 */
export interface LibraryMissingLayers {
  overlayIds: string[];
  sceneBlockIds: string[];
  placementIds: string[];
  graphicIds: string[];
  graphicSlots: LibraryMissingGraphicSlot[];
  musicBlockIds: string[];
  sfxIds: string[];
}

type LayerIdKey = Exclude<keyof LibraryMissingLayers, "graphicSlots">;

const LAYER_DETAIL_KEY: Record<LibraryMediaLayer["type"], LayerIdKey> = {
  mediaOverlay: "overlayIds",
  sceneBlock: "sceneBlockIds",
  brollPlacement: "placementIds",
  motionGraphic: "graphicIds",
  musicBlock: "musicBlockIds",
  sfx: "sfxIds",
};

function emptyMissing(): LibraryMissingLayers {
  return { overlayIds: [], sceneBlockIds: [], placementIds: [], graphicIds: [], graphicSlots: [], musicBlockIds: [], sfxIds: [] };
}

const LAYER_ID_KEYS = Object.keys(emptyMissing()).filter((key): key is LayerIdKey => key !== "graphicSlots");

/** Adds one dead layer to `missing`, each id and each graphic slot once. */
function addMissingLayer(missing: LibraryMissingLayers, layer: LibraryMediaLayer): void {
  const layerIds = missing[LAYER_DETAIL_KEY[layer.type]];
  if (!layerIds.includes(layer.id)) layerIds.push(layer.id);
  if (layer.type === "motionGraphic") addMissingSlot(missing, { graphicId: layer.id, slot: layer.slot });
}

function addMissingSlot(missing: LibraryMissingLayers, slot: LibraryMissingGraphicSlot): void {
  if (!missing.graphicSlots.some((held) => held.graphicId === slot.graphicId && held.slot === slot.slot)) {
    missing.graphicSlots.push({ graphicId: slot.graphicId, slot: slot.slot });
  }
}

/** A save that would put a file that is not live into a document. Names the layers; `clipIds` on the bulk path. */
export class LibraryMediaMissingError extends ExpectedDomainFailureError<"library_media_missing"> {
  constructor(missing: LibraryMissingLayers, clipIds?: readonly string[]) {
    super({
      code: "library_media_missing",
      kind: "unprocessable",
      message: "A file in this clip was deleted from the library. Remove it from the clip.",
      details: { ...missing, ...(clipIds ? { clipIds: [...clipIds] } : {}) } as unknown as ExpectedDomainFailureDetails,
    });
    this.name = "LibraryMediaMissingError";
  }
}

/** What the transaction decided for one document once it knows which files are live. */
export interface LibrarySettlement {
  /** The document to write: `next`, or for a reset the restored original without its dead layers. */
  document: EditorDocument;
  /** References dropped (reset only). */
  removed: number;
  /** Layers that introduce a file that is not live; null when the save may proceed. */
  missing: LibraryMissingLayers | null;
}

export interface LibraryDocumentCheck {
  /** Every library file the new document names: what the guard locks and checks. */
  ids: { visualIds: string[]; audioIds: string[] };
  /** Pure. Decides refuse, drop or keep from the guard's answer; the caller throws after its own fence. */
  settle(live: LiveLibraryReferences): LibrarySettlement;
}

const referenceKey = (reference: LibraryMediaReference) => `${reference.kind}:${reference.assetId.toLowerCase()}`;

function countsOf(references: readonly LibraryMediaReference[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const reference of references) counts.set(referenceKey(reference), (counts.get(referenceKey(reference)) ?? 0) + 1);
  return counts;
}

/**
 * The library files `next` names and how a save treats the ones that are not live (plan D7). A dead file is a
 * refusal only where it is introduced: more references to it in `next` than in the stored `current`. One the
 * clip already named stays and shows as "Missing file". A reset never refuses: it restores the original and
 * removes the layers whose file is gone. Null when `next` names no library file, so no guard statement runs.
 */
export function libraryDocumentCheck(current: EditorDocument, next: EditorDocument, intentKind?: string): LibraryDocumentCheck | null {
  const references = libraryMediaReferences(next);
  if (references.length === 0) return null;
  const visualIds = normalized(references.filter((reference) => reference.kind === "visual").map((reference) => reference.assetId));
  const audioIds = normalized(references.filter((reference) => reference.kind === "audio").map((reference) => reference.assetId));
  return {
    ids: { visualIds, audioIds },
    settle(live) {
      const dead = references.filter((reference) =>
        !(reference.kind === "visual" ? live.liveVisualIds : live.liveAudioIds).has(reference.assetId.toLowerCase()));
      if (dead.length === 0) return { document: next, removed: 0, missing: null };
      if (intentKind === "reset") {
        const { document, removed } = removeLibraryMedia(next, {
          visualIds: new Set(dead.filter((reference) => reference.kind === "visual").map((reference) => reference.assetId)),
          audioIds: new Set(dead.filter((reference) => reference.kind === "audio").map((reference) => reference.assetId)),
        });
        return { document, removed, missing: null };
      }
      const held = countsOf(libraryMediaReferences(current));
      const after = countsOf(references);
      const introduced = new Set([...new Set(dead.map(referenceKey))].filter((key) => (after.get(key) ?? 0) > (held.get(key) ?? 0)));
      if (introduced.size === 0) return { document: next, removed: 0, missing: null };
      const missing = emptyMissing();
      for (const reference of dead) {
        if (introduced.has(referenceKey(reference))) addMissingLayer(missing, reference.layer);
      }
      return { document: next, removed: 0, missing };
    },
  };
}

/** The guard's input for several documents: every file any of them names, once. */
export function unionLibraryIds(checks: ReadonlyArray<{ check: LibraryDocumentCheck | null }>): { visualIds: string[]; audioIds: string[] } {
  const visual = new Set<string>();
  const audio = new Set<string>();
  for (const { check } of checks) {
    for (const id of check?.ids.visualIds ?? []) visual.add(id);
    for (const id of check?.ids.audioIds ?? []) audio.add(id);
  }
  return { visualIds: [...visual].sort(), audioIds: [...audio].sort() };
}

/**
 * Settles each document against one guard answer. `documents` holds the document to write for every entry
 * with a check; `refusal` is set when any entry introduces a file that is not live: one error, with every
 * layer and (bulk) every clip, so the caller refuses once and writes nothing.
 */
export function settleLibraryChecks(
  entries: ReadonlyArray<{ clipId: string; check: LibraryDocumentCheck | null }>,
  live: LiveLibraryReferences,
  options: { clipIds: boolean },
): { documents: Map<string, LibrarySettlement>; refusal: LibraryMediaMissingError | null } {
  const documents = new Map<string, LibrarySettlement>();
  const merged = emptyMissing();
  const clipIds: string[] = [];
  for (const { clipId, check } of entries) {
    if (!check) continue;
    const settlement = check.settle(live);
    documents.set(clipId, settlement);
    if (!settlement.missing) continue;
    clipIds.push(clipId);
    for (const key of LAYER_ID_KEYS) {
      for (const id of settlement.missing[key]) if (!merged[key].includes(id)) merged[key].push(id);
    }
    for (const slot of settlement.missing.graphicSlots) addMissingSlot(merged, slot);
  }
  return { documents, refusal: clipIds.length > 0 ? new LibraryMediaMissingError(merged, options.clipIds ? clipIds : undefined) : null };
}
