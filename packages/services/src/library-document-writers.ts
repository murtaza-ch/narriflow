import { Prisma } from "@prisma/client";
import {
  clipSourceEdgeSec,
  libraryMediaReferences,
  removeLibraryMedia,
  type EditorDocument,
  type LibraryMediaReference,
} from "@narriflow/validators";
import { brandOwnerForWorkspace, type BrandOwner } from "./brand-ownership";
import {
  decodeClipEditorDocumentFromStorage,
  decodeFrozenClipEditorDocument,
  encodeClipEditorDocumentForStorage,
} from "./clip-editor-document-persistence";
import { ExpectedDomainFailureError } from "./expected-domain-failure";
import {
  guardLibraryReferences,
  liveLibraryReferences,
  type LibraryReferenceIds,
  type LiveLibraryReferences,
} from "./library-reference-guard";

/**
 * Writers that copy or seed a document without a person choosing its files (duplicate, new clip from a range,
 * generation, export reactivation) share these helpers. A copy the server makes drops the layers whose file is
 * not live; the guard itself lives in library-reference-guard.ts and its lock rule is not repeated here.
 */

type GuardTx = Parameters<typeof guardLibraryReferences>[0];

export interface LibraryWriteScope {
  workspaceId: string;
  owner: BrandOwner;
}

/** Every library file the documents name, once, in the form the guard takes. Empty lists mean no guard statement. */
export function libraryIdsOfDocuments(documents: readonly EditorDocument[]): LibraryReferenceIds {
  const visual = new Set<string>();
  const audio = new Set<string>();
  for (const document of documents) {
    for (const reference of libraryMediaReferences(document)) {
      (reference.kind === "visual" ? visual : audio).add(reference.assetId.toLowerCase());
    }
  }
  return { visualIds: [...visual].sort(), audioIds: [...audio].sort() };
}

const isLive = (reference: LibraryMediaReference, live: LiveLibraryReferences) =>
  (reference.kind === "visual" ? live.liveVisualIds : live.liveAudioIds).has(reference.assetId.toLowerCase());

/** Pure. Each document without the layers whose file is not live, and how many references were dropped in all. */
export function dropMissingLibraryMedia(
  documents: readonly EditorDocument[],
  live: LiveLibraryReferences,
): { documents: EditorDocument[]; dropped: number } {
  let dropped = 0;
  const stripped = documents.map((document) => {
    const dead = libraryMediaReferences(document).filter((reference) => !isLive(reference, live));
    if (dead.length === 0) return document;
    const result = removeLibraryMedia(document, {
      visualIds: new Set(dead.filter((reference) => reference.kind === "visual").map((reference) => reference.assetId)),
      audioIds: new Set(dead.filter((reference) => reference.kind === "audio").map((reference) => reference.assetId)),
    });
    dropped += result.removed;
    return result.document;
  });
  return { documents: stripped, dropped };
}

/**
 * Runs the guard over every file the documents name and drops the layers whose file is not live. No statement
 * when the documents name no library file. `lockHeld` is for a caller that already took
 * `acquireLibraryLockShared` at its outer position (it holds Project, Clip or run locks): only the live-row
 * read runs then.
 */
export async function stripMissingLibraryMedia(
  tx: GuardTx,
  scope: LibraryWriteScope,
  documents: readonly EditorDocument[],
  options: { lockHeld?: boolean } = {},
): Promise<{ documents: EditorDocument[]; dropped: number }> {
  const ids = libraryIdsOfDocuments(documents);
  if (ids.visualIds.length === 0 && ids.audioIds.length === 0) return { documents: [...documents], dropped: 0 };
  const live = options.lockHeld ? await liveLibraryReferences(tx, scope, ids) : await guardLibraryReferences(tx, scope, ids);
  return dropMissingLibraryMedia(documents, live);
}

/**
 * Generation. The prepared clip rows are `buildDetectedClipRows` output: stored columns, one document each. The
 * source window is not re-checked here (preparation did), so `durationSec` is null.
 */
function detectedRowDocument(row: object): { document: EditorDocument; source: { durationSec: null; wholeSource: boolean } } {
  const source = { durationSec: null, wholeSource: Reflect.get(row, "wholeSource") === true };
  return { document: decodeClipEditorDocumentFromStorage(row, source), source };
}

/** The documents of prepared rows, or null when none names a library file (no lock, no statement for that run). */
export function detectedClipLibraryPlan(rows: readonly object[]): { documents: EditorDocument[] } | null {
  const documents = rows.map((row) => detectedRowDocument(row).document);
  const ids = libraryIdsOfDocuments(documents);
  return ids.visualIds.length + ids.audioIds.length > 0 ? { documents } : null;
}

/**
 * Prepared rows without the layers whose file is not live. A row that changed gets its stored columns
 * (`studioEdits`, `sceneBlocks`, ...) re-encoded from the stripped document by the encoder preparation used; the
 * window, and so every duration-derived score, is untouched. A row that names no dead file is returned as it was.
 * `plan` is `detectedClipLibraryPlan`'s answer for the same rows.
 */
export async function stripDetectedClipRows<Row extends object>(
  tx: GuardTx,
  scope: LibraryWriteScope,
  rows: readonly Row[],
  plan: { documents: EditorDocument[] },
  options: { lockHeld?: boolean } = {},
): Promise<{ rows: Row[]; dropped: number }> {
  const stripped = await stripMissingLibraryMedia(tx, scope, plan.documents, options);
  if (stripped.dropped === 0) return { rows: [...rows], dropped: 0 };
  return {
    dropped: stripped.dropped,
    rows: rows.map((row, index) => {
      const document = stripped.documents[index]!;
      if (document === plan.documents[index]) return row;
      return { ...row, ...encodeClipEditorDocumentForStorage(document, detectedRowDocument(row).source) };
    }),
  };
}

/**
 * Export reactivation. A failed snapshot holds none of its objects (it is terminal), so a retry makes it
 * executable again and is a reference writer: every library file its frozen document names must be live.
 */
export class LibraryAssetDeletedError extends ExpectedDomainFailureError<"asset_library_asset_deleted"> {
  constructor() {
    super({
      code: "asset_library_asset_deleted",
      kind: "unprocessable",
      message: "A file this clip uses was deleted from your library. Remove it in the editor, then export again.",
    });
    this.name = "LibraryAssetDeletedError";
  }
}

export interface ExportSnapshotLibrary {
  scope: LibraryWriteScope;
  documents: EditorDocument[];
  ids: LibraryReferenceIds;
}

/**
 * The frozen documents of the renders of these export variants, and the library files they name; null when no
 * snapshot names one. Plain reads, no lock: the caller uses the answer to decide whether to take the library
 * lock first, and again (with the failed variants only) under the lock.
 */
export async function readExportSnapshotLibrary(
  tx: Pick<Prisma.TransactionClient, "clipRender" | "project">,
  projectId: string,
  variantIds: readonly string[],
): Promise<ExportSnapshotLibrary | null> {
  if (variantIds.length === 0) return null;
  const renders = await tx.clipRender.findMany({ where: { exportVariantId: { in: [...variantIds] } }, select: { clipSnapshot: true } });
  const snapshots = renders.map((render) => render.clipSnapshot).filter((snapshot) => snapshot !== null && snapshot !== undefined);
  if (snapshots.length === 0) return null;
  const project = await tx.project.findUnique({
    where: { id: projectId },
    select: { workspaceId: true, sourceDurationSeconds: true, sourceProbe: true, workspace: { select: { personalOwnerUserId: true } } },
  });
  if (!project) return null;
  const documents = snapshots.map((snapshot) => decodeFrozenClipEditorDocument(snapshot, clipSourceEdgeSec(project)));
  const ids = libraryIdsOfDocuments(documents);
  if (ids.visualIds.length + ids.audioIds.length === 0) return null;
  return {
    scope: { workspaceId: project.workspaceId, owner: brandOwnerForWorkspace({ id: project.workspaceId, personalOwnerUserId: project.workspace.personalOwnerUserId }) },
    documents,
    ids,
  };
}

/** Under the library lock the caller already holds: refuses when any file a snapshot names is not live. */
export async function assertExportSnapshotFilesLive(tx: GuardTx, library: ExportSnapshotLibrary): Promise<void> {
  const live = await liveLibraryReferences(tx, library.scope, library.ids);
  for (const document of library.documents) {
    if (libraryMediaReferences(document).some((reference) => !isLive(reference, live))) throw new LibraryAssetDeletedError();
  }
}
