import type { RenderDeliverable } from "@narriflow/validators";

const UUID_SUFFIX =
  /-[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:mp4|zip)$/i;

export type RenderObjectKeyClass =
  | "attempt_unique_render"
  | "attempt_unique_export"
  | "other";

export function classifyRenderObjectKey(key: string): RenderObjectKeyClass {
  const namespace = key.split("/")[2];
  if (namespace === "renders") return "attempt_unique_render";
  if (namespace === "exports") return "attempt_unique_export";
  return "other";
}

export function clipRenderAttemptStorageKey(
  projectId: string,
  clipId: string,
  aspectRatioSlug: string,
  attemptId: string,
): string {
  return `projects/${projectId}/renders/${clipId}/${aspectRatioSlug}-${attemptId}.mp4`;
}

export function clipExportAttemptStorageKey(input: {
  projectId: string;
  exportId: string;
  variantId: string;
  aspectRatioSlug: string;
  attemptId: string;
  deliverable?: RenderDeliverable;
}): string {
  const extension = input.deliverable === "editor_package" ? "zip" : "mp4";
  return `projects/${input.projectId}/exports/${input.exportId}/${input.variantId}-${input.aspectRatioSlug}-${input.attemptId}.${extension}`;
}

export function isAttemptUniqueProjectRenderObjectKey(
  key: string,
  projectId: string,
): boolean {
  const parts = key.split("/");
  if (
    parts.length !== 5 ||
    parts[0] !== "projects" ||
    parts[1]?.toLowerCase() !== projectId.toLowerCase() ||
    (parts[2] !== "renders" && parts[2] !== "exports") ||
    !parts[3] ||
    !parts[4]
  ) {
    return false;
  }
  return UUID_SUFFIX.test(parts[4]);
}
