import type { InvalidateQueryFilters } from "@tanstack/query-core";
import type { WorkspaceNotice } from "@narriflow/validators/api/progress";
import { type ApiDomain, type WorkspaceScope, scopedKey } from "../core";
import { EXPORT_RESOURCES } from "../exports/queries";
import { projectCollectionReads, projectReads } from "../projects/mutations";
import { PROJECT_RESOURCES } from "../projects/queries";

type Kind = WorkspaceNotice["kind"];

/** The Workspace-wide Social Post reads: the calendar, the queue, proposals and their count. */
export const PUBLISHING_WORKSPACE_RESOURCES = ["calendar", "calendar-posts", "queue", "proposals", "proposal-count"] as const;
/** The Social Post reads of one Project, keyed `{ projectId, ... }`. */
export const PUBLISHING_PROJECT_RESOURCES = ["project-posts", "clip-history", "publication"] as const;

const family = (scope: WorkspaceScope, domain: ApiDomain, resource: string, matches?: (target: Record<string, unknown>) => boolean): InvalidateQueryFilters => ({
  queryKey: scopedKey(scope, domain, resource) as unknown[],
  ...(matches ? { predicate: (query) => { const target = query.queryKey[5]; return typeof target === "object" && target !== null && matches(target as Record<string, unknown>); } } : {}),
});
const one = (scope: WorkspaceScope, domain: ApiDomain, resource: string, id: string): InvalidateQueryFilters => ({ queryKey: scopedKey(scope, domain, resource, id) as unknown[] });

/**
 * The reads one notice owes, or (no `id`) every read of its kind: a fresh
 * snapshot covers whatever notices a closed connection missed.
 */
export function workspaceNoticeReads(scope: WorkspaceScope, kind: Kind, id?: string): InvalidateQueryFilters[] {
  switch (kind) {
    case "project":
      // The card moves or leaves: Home, the explorer and the Exports page and its Project filter.
      return [...projectCollectionReads(scope), family(scope, "exports", EXPORT_RESOURCES.workspaceList), family(scope, "exports", EXPORT_RESOURCES.workspaceProjects)];
    case "publishing":
      // Every post shows on the Workspace-wide reads; a Project's own reads only for that Project
      // (a notice naming the Workspace, from a proposal route, matches none of them).
      return [
        ...PUBLISHING_WORKSPACE_RESOURCES.map((resource) => family(scope, "publishing", resource)),
        ...PUBLISHING_PROJECT_RESOURCES.map((resource) => family(scope, "publishing", resource, id ? (target) => target.projectId === id : undefined)),
      ];
    case "finishing":
      // A notice re-reads that Project, whose page shows finishing through its detail. A snapshot
      // re-reads only the small finishing read: the ordered Project channel covers detail.
      return id ? projectReads(scope, id) : [family(scope, "projects", PROJECT_RESOURCES.finishing)];
    case "generated_media":
      return ["generated-jobs", "generated-job"].map((resource) => family(scope, "brand", resource, id ? (target) => target.projectId === id : undefined));
    case "clip":
      // A saved revision changes which exports are current.
      return [EXPORT_RESOURCES.renderStates, EXPORT_RESOURCES.current].map((resource) => (id ? one(scope, "exports", resource, id) : family(scope, "exports", resource)));
  }
}
