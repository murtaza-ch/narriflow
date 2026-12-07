import type { Prisma } from "@prisma/client";

type Tx = Pick<Prisma.TransactionClient, "visualAsset">;

export type VisualAssetProvenance = "uploaded" | "generated" | "extracted_frame";

/** What a publisher knows about the file it wants in the library. Keys are the publisher's own objects. */
export interface VisualAssetFacts {
  createdByUserId: string;
  title: string;
  kind: "image" | "video";
  storageKey: string;
  /** The validation executor's WebP tile; null when the publisher has none (generated and extracted images). */
  thumbnailStorageKey: string | null;
  contentType: string;
  sizeBytes: bigint;
  width: number;
  height: number;
  durationSec: number | null;
  fingerprint: string;
  provenance: VisualAssetProvenance;
}

export interface VisualAssetOwner { userId: string | null; workspaceId: string | null }
export type VisualAssetPublication = { id: string; fingerprint: string; outcome: "created" | "promoted" | "reused" };

/**
 * The only place that decides between reusing and creating a `VisualAsset` row (plan D3, "One publication rule
 * for visuals"). The upload publisher, generated media and the thumbnail-frame publisher all call it, under
 * the owner lock they already hold (`native-validation-owner:<owner>`), so a find followed by a create cannot
 * meet the partial unique index: a unique violation is never retried.
 *
 *  - Only a live row (`deletedAt: null`) is visible. A deleted row with the same bytes keeps its keys and its
 *    deletion; the file is created again with the publisher's keys.
 *  - A live `generated` or `extracted_frame` row met by an upload becomes the uploaded file: provenance,
 *    the upload's title, and the thumbnail key when the row has none. Its `storageKey` is never changed.
 *  - Any other live row is returned unchanged: an uploaded file stays uploaded whoever meets it.
 *
 * The owner lock does not exclude a media delete (it takes the library lock and the row `FOR UPDATE`), so the
 * promotion is conditional on the row still being live. At Read Committed it waits for a delete holding the row and
 * matches nothing once that delete commits; the decision is then made again, which now sees no live row and creates
 * one with the publisher's keys, as if the delete had come first. Only a delete can end a live row and only a
 * publisher holding the owner lock can create one, so the second decision cannot lose the same way.
 *
 * A library row keeps its keys for life, so no statement here writes `storageKey`, and none replaces a
 * non-null `thumbnailStorageKey`.
 */
export async function publishVisualAssetRow(tx: Tx, owner: VisualAssetOwner, facts: VisualAssetFacts): Promise<VisualAssetPublication> {
  for (let decision = 0; decision < 2; decision++) {
    const live = await tx.visualAsset.findFirst({ where: { ...owner, fingerprint: facts.fingerprint, deletedAt: null } });
    if (!live) {
      const created = await tx.visualAsset.create({ data: { ...owner, ...facts, deletedAt: null } });
      return { id: created.id, fingerprint: created.fingerprint, outcome: "created" };
    }
    if (facts.provenance !== "uploaded" || live.provenance === "uploaded") return { id: live.id, fingerprint: live.fingerprint, outcome: "reused" };
    const promoted = await tx.visualAsset.updateMany({
      where: { id: live.id, deletedAt: null },
      data: {
        provenance: "uploaded",
        title: facts.title,
        ...(live.thumbnailStorageKey === null && facts.thumbnailStorageKey !== null ? { thumbnailStorageKey: facts.thumbnailStorageKey } : {}),
      },
    });
    if (promoted.count === 1) return { id: live.id, fingerprint: live.fingerprint, outcome: "promoted" };
  }
  throw new Error("visual_asset_publication_lost");
}
