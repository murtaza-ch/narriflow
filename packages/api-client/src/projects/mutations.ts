import type { InvalidateQueryFilters, QueryClient } from "@tanstack/query-core";
import type { GenerateProjectInput } from "@narriflow/validators";
import type {
  ApplyProjectBrandProfileRequest,
  NotifyPreferenceRequest,
} from "@narriflow/validators/api/projects";
import { IDEMPOTENCY_KEY_HEADER, invalidateScoped, isWorkspaceKey, scopedKey, type WorkspaceScope } from "../core";
import { invalidateWorkspaceUsage } from "../workspace/queries";
import type { ProjectsClient } from "./index";
import { PROJECT_RESOURCES } from "./queries";

const withKey = (idempotencyKey: string) => ({ headers: { [IDEMPOTENCY_KEY_HEADER]: idempotencyKey } });

/**
 * Project commands. Retryable acceptance (`generate`) takes the intent's
 * Idempotency-Key (`runtime.createIntent()`); the others are naturally
 * idempotent replacements or deletions and carry none. Plan and credit refusals
 * arrive as an `ApiError` whose `code` and `details` the UI renders in place of
 * the old redirect to the Project page.
 */
export const projectCommands = {
  generate(client: ProjectsClient, projectId: string, input: GenerateProjectInput, idempotencyKey: string) {
    return client.projects[":id"].generate
      .$post({ param: { id: projectId }, json: input }, withKey(idempotencyKey))
      .then((response) => response.json());
  },

  applyBrandProfile(client: ProjectsClient, projectId: string, input: ApplyProjectBrandProfileRequest) {
    return client.projects[":id"]["brand-profile"]
      .$post({ param: { id: projectId }, json: input })
      .then((response) => response.json());
  },

  setNotifyPreference(client: ProjectsClient, projectId: string, input: NotifyPreferenceRequest) {
    return client.projects[":id"]["notify-preference"]
      .$put({ param: { id: projectId }, json: input })
      .then((response) => response.json());
  },

  /** Moves a Project into a folder, or out of its folder with `null`. */
  moveToFolder(client: ProjectsClient, projectId: string, folderId: string | null) {
    return client.projects[":id"].folder
      .$patch({ param: { id: projectId }, json: { folderId } })
      .then((response) => response.json());
  },

  /**
   * Starts (or restarts, after a failure) the video of a completed dub. Naturally idempotent:
   * a rendering or ready video comes back as is. Resolves to `{ dub }`, the fresh snapshot.
   */
  renderDubVideo(client: ProjectsClient, projectId: string, dubId: string) {
    return client.projects[":id"].dubs[":dubId"].render
      .$post({ param: { id: projectId, dubId } })
      .then((response) => response.json());
  },

  /** Permanent. Treat a 404 `dub_not_found` as success: the dub is already gone. Refused with `dub_delete_in_progress` while it is being made. */
  deleteDub(client: ProjectsClient, projectId: string, dubId: string) {
    return client.projects[":id"].dubs[":dubId"].$delete({ param: { id: projectId, dubId } }).then((response) => response.json());
  },

  /** Permanent. Treat a 404 `project_not_found` as success: the Project is already gone. */
  remove(client: ProjectsClient, projectId: string) {
    return client.projects[":id"].$delete({ param: { id: projectId } }).then((response) => response.json());
  },
};

/** Mutations never retry on their own; spread into `useMutation` options. */
export const projectMutationOptions = { retry: false } as const;

/** Home, explorer and list reads: every place a Project and its counts are listed. */
export async function invalidateProjectCollections(queryClient: QueryClient, scope: WorkspaceScope) {
  await Promise.all(projectCollectionReads(scope).map((filters) => queryClient.invalidateQueries(filters)));
}

export function projectCollectionReads(scope: WorkspaceScope): InvalidateQueryFilters[] {
  return [PROJECT_RESOURCES.home, PROJECT_RESOURCES.explorer, PROJECT_RESOURCES.list]
    .map((resource) => ({ queryKey: scopedKey(scope, "projects", resource) as unknown[] }));
}

/** Refreshes every opened tab of one Project's screen and its standalone reads. */
export async function invalidateProject(queryClient: QueryClient, scope: WorkspaceScope, projectId: string) {
  await Promise.all(projectReads(scope, projectId).map((filters) => queryClient.invalidateQueries(filters)));
}

export function projectReads(scope: WorkspaceScope, projectId: string): InvalidateQueryFilters[] {
  return [
    PROJECT_RESOURCES.detail,
    PROJECT_RESOURCES.snapshot,
    PROJECT_RESOURCES.contentPack,
    PROJECT_RESOURCES.creditUsage,
    PROJECT_RESOURCES.dubQuote,
    PROJECT_RESOURCES.finishing,
    PROJECT_RESOURCES.workflowHistory,
  ].map((resource) => ({ queryKey: scopedKey(scope, "projects", resource, projectId) as unknown[] }));
}

/**
 * Access to one Project ended (membership removed, Workspace restricted, Project gone):
 * cancel and reset every cached read of it in this Workspace, whichever domain cached it,
 * so nothing it showed stays rendered. Reads that are still mounted refetch, and the
 * server's own answer (missing, restricted, forbidden) drives the screen's recovery.
 */
export async function clearProjectAccess(queryClient: QueryClient, scope: WorkspaceScope, projectId: string) {
  await queryClient.resetQueries({
    predicate: (query) =>
      isWorkspaceKey(query.queryKey, scope.userId, scope.workspaceId) && JSON.stringify(query.queryKey).includes(projectId),
  });
}

/**
 * After the API accepted a generation: the Project, the lists that show its
 * progress, and Workspace usage. Call on confirmed acceptance only.
 */
export async function invalidateAfterGeneration(queryClient: QueryClient, scope: WorkspaceScope, projectId: string) {
  await Promise.all([
    invalidateProject(queryClient, scope, projectId),
    invalidateProjectCollections(queryClient, scope),
    invalidateWorkspaceUsage(queryClient, scope),
  ]);
}

/** After a Brand Profile was applied: the Project's brand shows in its snapshot. */
export function invalidateAfterBrandApplied(queryClient: QueryClient, scope: WorkspaceScope, projectId: string) {
  return invalidateProject(queryClient, scope, projectId);
}

export function invalidateAfterNotifyPreference(queryClient: QueryClient, scope: WorkspaceScope, projectId: string) {
  return invalidateScoped(queryClient, scope, "projects", PROJECT_RESOURCES.detail, projectId);
}

/** After a Project moved folders: lists and folder counts. */
export async function invalidateAfterProjectMoved(queryClient: QueryClient, scope: WorkspaceScope, projectId: string) {
  await Promise.all([
    invalidateProjectCollections(queryClient, scope),
    invalidateScoped(queryClient, scope, "library", "folders"),
    invalidateScoped(queryClient, scope, "projects", PROJECT_RESOURCES.detail, projectId),
  ]);
}

/**
 * After a Project was deleted (or found already gone): drop its cached reads
 * rather than refetching a 404, then refresh lists, folder counts and ingest
 * resume. The caller navigates to the explorer.
 */
export async function invalidateAfterProjectDeleted(queryClient: QueryClient, scope: WorkspaceScope, projectId: string) {
  queryClient.removeQueries({ queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.detail, projectId) as unknown[] });
  queryClient.removeQueries({ queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.snapshot, projectId) as unknown[] });
  await Promise.all([
    invalidateProjectCollections(queryClient, scope),
    invalidateScoped(queryClient, scope, "library", "folders"),
    invalidateScoped(queryClient, scope, "ingest", "resume"),
    invalidateWorkspaceUsage(queryClient, scope),
  ]);
}
