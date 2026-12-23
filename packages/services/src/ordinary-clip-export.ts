import type { Prisma } from "@prisma/client";

/** The exports people see as videos: not a dub's own render, and not an Editor
 * Package, which is a ZIP of layers. Every read that lists, publishes, reviews
 * or reuses exports starts from this. */
export const ordinaryClipExportWhere = { dubId: null, kind: "video" } as const satisfies Prisma.ClipExportWhereInput;
