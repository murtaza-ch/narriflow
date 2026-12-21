import type { InvalidateQueryFilters } from "@tanstack/query-core";
import type { WorkspaceNotice } from "@narriflow/validators/api/progress";
import { type ApiDomain, type WorkspaceScope, scopedKey } from "../core";
import { EXPORT_RESOURCES } from "../exports/queries";
import { projectCollectionReads, projectReads } from "../projects/mutations";
import { PROJECT_RESOURCES } from "../projects/queries";

type Kind = WorkspaceNotice["kind"];

/** Every Social Post read: the calendar, the queue and its count, a Project's posts and their history. */
export const PUBLISHING_POST_RESOURCES = ["calendar", "calendar-posts", "queue", "proposals", "proposal-count", "project-posts", "clip-history", "publication"] as const;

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
      // A post's outcome shows on the calendar, the queue and the Project's posts alike.
      return PUBLISHING_POST_RESOURCES.map((resource) => family(scope, "publishing", resource));
    case "finishing":
      // The Project page shows finishing through its detail read.
      return id ? projectReads(scope, id) : [PROJECT_RESOURCES.detail, PROJECT_RESOURCES.finishing].map((resource) => family(scope, "projects", resource));
    case "generated_media":
      return ["generated-jobs", "generated-job"].map((resource) => family(scope, "brand", resource, id ? (target) => target.projectId === id : undefined));
    case "webhook_test":
      return [family(scope, "developer", "webhook-test", id ? (target) => target.deliveryId === id : undefined)];
    case "clip":
      // A saved revision changes which exports are current.
      return [EXPORT_RESOURCES.renderStates, EXPORT_RESOURCES.current].map((resource) => (id ? one(scope, "exports", resource, id) : family(scope, "exports", resource)));
  }
}
