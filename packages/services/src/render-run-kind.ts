import type { Prisma } from "@prisma/client";

/** The key prefix of a run that makes an Editor Package. The run outlives the package's own rows, which a rebuild
 * deletes, so what the run is for is read from its key and never from what it renders. */
const PACKAGE_RUN_KEY = "export-package:";
/** The key prefixes of a render run that belongs to one Clip Export (ADR 0001). */
const EXPORT_RUN_KEYS = ["export:", "export-retry:", PACKAGE_RUN_KEY] as const;

/** An export's own run renders only that export. Every other render run adopts the Project's unassigned renders. */
export function isExportRun(run: { idempotencyKey: string }): boolean {
  return EXPORT_RUN_KEYS.some((prefix) => run.idempotencyKey.startsWith(prefix));
}

/** Leaves out exports' own runs. */
export const notExportRun = { NOT: EXPORT_RUN_KEYS.map((prefix) => ({ idempotencyKey: { startsWith: prefix } })) } satisfies Prisma.WorkflowRunWhereInput;

/** The key of the one run of an Editor Package: a retry is a new package. */
export const packageRunKey = (exportId: string) => `${PACKAGE_RUN_KEY}${exportId}`;

/** An Editor Package is not a video: its run takes no Processing Capacity, holds back no fresh generation and tells nobody. */
export function isPackageRun(run: { idempotencyKey: string }): boolean {
  return run.idempotencyKey.startsWith(PACKAGE_RUN_KEY);
}

/** Leaves out the runs of Editor Packages. */
export const notPackageRun = { NOT: { idempotencyKey: { startsWith: PACKAGE_RUN_KEY } } } satisfies Prisma.WorkflowRunWhereInput;
export const packageRunKeyPattern = `${PACKAGE_RUN_KEY}%`;
