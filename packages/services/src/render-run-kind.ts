import type { Prisma } from "@prisma/client";

/** The key prefixes of a render run that belongs to one Clip Export (ADR 0001). */
const EXPORT_RUN_KEYS = ["export:", "export-retry:"] as const;

/** An export's own run renders only that export. Every other render run adopts the Project's unassigned renders. */
export function isExportRun(run: { idempotencyKey: string }): boolean {
  return EXPORT_RUN_KEYS.some((prefix) => run.idempotencyKey.startsWith(prefix));
}

/** Leaves out exports' own runs. */
export const notExportRun = { NOT: EXPORT_RUN_KEYS.map((prefix) => ({ idempotencyKey: { startsWith: prefix } })) } satisfies Prisma.WorkflowRunWhereInput;
