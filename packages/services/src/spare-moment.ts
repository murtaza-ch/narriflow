import { Prisma } from "@prisma/client";
import { clipExportDurationSec } from "@narriflow/validators";
import type { DetectedClipArtifactInput } from "./workflow-run-lifecycle";

/**
 * The one reader and writer of `SpareMoment.clip`: a prepared Clip row (`buildDetectedClipRows`) without the
 * Project, run and index it gets when a person adds it. Library files that went missing since are dropped then,
 * not here. A change to the shape changes the version.
 */
const SPARE_MOMENT_VERSION = 1;

/** The columns a Clip gets from a spare moment. */
export type SpareMomentClipRow = Omit<Prisma.ClipUncheckedCreateInput, "id" | "projectId" | "workflowRunId" | "index">;

/** `Prisma.JsonNull` is a marker for a column; inside a JSON value it has no meaning, so it is stored as a plain null. */
export function encodeSpareMoment(row: DetectedClipArtifactInput): Prisma.InputJsonObject {
  const { projectId: _projectId, workflowRunId: _workflowRunId, index: _index, brollCues, ...clip } = row;
  const cues = brollCues === undefined || brollCues === Prisma.JsonNull ? null : (brollCues as Prisma.InputJsonValue | null);
  return { ...clip, version: SPARE_MOMENT_VERSION, brollCues: cues };
}

export function decodeSpareMoment(value: Prisma.JsonValue): SpareMomentClipRow {
  if (!value || typeof value !== "object" || Array.isArray(value) || value.version !== SPARE_MOMENT_VERSION) throw new Error("spare_moment_version_unsupported");
  const { version: _version, brollCues, ...clip } = value;
  return { ...clip, brollCues: brollCues ?? Prisma.JsonNull } as unknown as SpareMomentClipRow;
}

export interface SpareMomentFacts {
  id: string;
  title: string | null;
  /** The length it would export at, like a clip's. */
  durationSec: number;
  score: number;
  /** The first line it says. */
  firstLine: string;
}

/** A Project's spare moments in rank order. Reads the listed fields only: a row carries a whole editor document.
 * The caller has checked access to the Project. */
export async function readSpareMomentFacts(db: Pick<Prisma.TransactionClient, "$queryRaw">, projectId: string): Promise<SpareMomentFacts[]> {
  const rows = await db.$queryRaw<Array<{ id: string; title: string | null; firstLine: string; score: number; startSec: number; endSec: number; deletedRanges: unknown; sceneBlocks: unknown }>>`
    SELECT "id", "clip"->>'title' AS "title", "clip"->>'hookText' AS "firstLine", ("clip"->>'viralityScore')::int AS "score",
      ("clip"->>'startSec')::float8 AS "startSec", ("clip"->>'endSec')::float8 AS "endSec", "clip"->'deletedRanges' AS "deletedRanges", "clip"->'sceneBlocks' AS "sceneBlocks"
    FROM "SpareMoment" WHERE "projectId" = ${projectId}::uuid ORDER BY "rank"
  `;
  return rows.map(({ startSec, endSec, deletedRanges, sceneBlocks, ...row }) => ({ ...row,
    durationSec: Math.round(clipExportDurationSec({ startSec, endSec, deletedRanges, sceneBlocks }) * 10) / 10 }));
}
