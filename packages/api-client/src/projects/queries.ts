import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import type { InferResponseType } from "hono/client";
import { scopedKey, STALE_TIME, type WorkspaceScope } from "../core";
import { type LiveReadQuery, liveRead } from "../progress/live-read";
import type { ProjectTab } from "@narriflow/validators/api/projects";
import { canonicalListFilters, listRequestQuery, type ProjectListFilters } from "./filters";
import type { ProjectsClient } from "./index";

type Ok<Endpoint extends (...args: never[]) => Promise<unknown>> = InferResponseType<Endpoint, 200>;

type Init = { init: { signal: AbortSignal } };
const withSignal = (signal: AbortSignal): Init => ({ init: { signal } });

export type HomeData = Ok<ProjectsClient["home"]["$get"]>;
export type ExplorerData = Ok<ProjectsClient["projects"]["explorer"]["$get"]>;
export type ProjectListPage = Ok<ProjectsClient["projects"]["$get"]>;
export type ProjectDetail = Ok<ProjectsClient["projects"][":id"]["detail"]["$get"]>;
export type ProjectSnapshotData = Ok<ProjectsClient["projects"][":id"]["$get"]>;

/** Renew signed image access before it expires, without a request per card. */
export function projectThumbnailRefreshInterval(items: readonly { thumbnail?: { expiresAt: string } | null }[]): number | false {
  const deadlines = items.flatMap((item) => item.thumbnail ? [Date.parse(item.thumbnail.expiresAt)] : []).filter(Number.isFinite);
  return deadlines.length ? Math.max(1000, Math.min(...deadlines) - Date.now() - 60_000) : false;
}

/**
 * When a list of cards reads again by itself: to renew its signed thumbnails
 * and, while the Workspace socket is known `down` and a listed Project is
 * active, on the shared down cadence, whichever is sooner. With the socket up,
 * patches re-read it.
 */
function projectListRefreshInterval<TData>(query: LiveReadQuery<TData>, items: readonly ProjectListPage["items"][number][], down: boolean): number | false {
  const renewal = projectThumbnailRefreshInterval(items);
  const live = liveRead<TData>({ inFlight: () => down && items.some((item) => item.progress.active), down }).refetchInterval(query);
  return renewal !== false && live !== false ? Math.min(renewal, live) : renewal || live;
}

/** Query-key resources of the projects domain; `invalidate.ts` is the only place that targets them in bulk. */
export const PROJECT_RESOURCES = {
  home: "home",
  explorer: "explorer",
  list: "list",
  detail: "detail",
  snapshot: "snapshot",
  transcript: "transcript",
  contentPack: "content-pack",
  workflowHistory: "workflow-history",
  finishing: "finishing",
  creditUsage: "credit-usage",
  sourceUrl: "source-url",
  dubQuote: "dub-quote",
} as const;

/**
 * Query factories of the projects domain. Each takes the typed client and the
 * captured Workspace scope, and returns options for `useQuery` and friends;
 * pages never build URLs. Every function passes the abort signal through.
 */
export const projectQueries = {
  /**
   * Recent Projects and the dashboard's access facts. The Workspace progress
   * channel (`useWorkspaceProgress`) re-reads it when a card changes; pass its
   * `down` so active cards keep moving without it.
   */
  home(client: ProjectsClient, scope: WorkspaceScope, { down = false }: { down?: boolean } = {}) {
    return queryOptions<HomeData>({
      queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.home),
      staleTime: STALE_TIME.default,
      refetchInterval: (query) => projectListRefreshInterval(query, query.state.data?.items ?? [], down),
      queryFn: async ({ signal }): Promise<HomeData> =>
        (await client.home.$get(undefined, withSignal(signal))).json() as Promise<HomeData>,
    });
  },

  /** The explorer's first page with folders, filter facts and access, in one request. */
  explorer(client: ProjectsClient, scope: WorkspaceScope, filters: ProjectListFilters = {}) {
    return queryOptions({
      queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.explorer, canonicalListFilters(filters)),
      staleTime: STALE_TIME.default,
      queryFn: async ({ signal }): Promise<ExplorerData> =>
        (
          await client.projects.explorer.$get({ query: listRequestQuery(filters) }, withSignal(signal))
        ).json() as Promise<ExplorerData>,
    });
  },

  /**
   * Every page of a filtered list, for "load more". The first page equals the
   * explorer's `page`. A refetch re-reads each loaded page in order, so all of
   * them share this one interval (`down` as in `home`).
   */
  list(client: ProjectsClient, scope: WorkspaceScope, filters: ProjectListFilters = {}, { down = false }: { down?: boolean } = {}) {
    return infiniteQueryOptions({
      queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.list, canonicalListFilters(filters)),
      staleTime: STALE_TIME.default,
      initialPageParam: null as string | null,
      queryFn: async ({ pageParam, signal }): Promise<ProjectListPage> =>
        (
          await client.projects.$get({ query: listRequestQuery(filters, pageParam) }, withSignal(signal))
        ).json() as Promise<ProjectListPage>,
      getNextPageParam: (last: ProjectListPage) => last.nextCursor,
      refetchInterval: (query) => projectListRefreshInterval(query, query.state.data?.pages.flatMap((page) => page.items) ?? [], down),
    });
  },

  /**
   * The Project screen: snapshot, clips, usage and the active tab's data. The
   * key is `[..., 'detail', projectId, tab]`, so invalidating `('detail', projectId)`
   * refreshes every tab that was opened.
   */
  detail(client: ProjectsClient, scope: WorkspaceScope, projectId: string, tab: ProjectTab = "clips") {
    return queryOptions<ProjectDetail>({
      // Signed-URL expiry refresh: renews the thumbnail link before it expires, never live state.
      refetchInterval: (query) => projectThumbnailRefreshInterval(query.state.data?.snapshot.project ? [query.state.data.snapshot.project] : []),
      queryKey: [...scopedKey(scope, "projects", PROJECT_RESOURCES.detail, projectId), tab],
      staleTime: STALE_TIME.default,
      queryFn: async ({ signal }): Promise<ProjectDetail> =>
        (
          await client.projects[":id"].detail.$get({ param: { id: projectId }, query: { tab } }, withSignal(signal))
        ).json() as Promise<ProjectDetail>,
    });
  },

  /** The snapshot alone, for polling an active run without re-reading every tab. */
  snapshot(client: ProjectsClient, scope: WorkspaceScope, projectId: string) {
    return queryOptions({
      queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.snapshot, projectId),
      staleTime: STALE_TIME.live,
      queryFn: async ({ signal }): Promise<ProjectSnapshotData> =>
        (
          await client.projects[":id"].$get({ param: { id: projectId } }, withSignal(signal))
        ).json() as Promise<ProjectSnapshotData>,
    });
  },

  /** Only the transcript's status, which is all the shell needs. */
  transcriptStatus(client: ProjectsClient, scope: WorkspaceScope, projectId: string) {
    return queryOptions({
      queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.transcript, { id: projectId, view: "status" }),
      staleTime: STALE_TIME.live,
      queryFn: async ({ signal }) =>
        (
          await client.projects[":id"].transcript.$get(
            { param: { id: projectId }, query: { view: "status" } },
            withSignal(signal),
          )
        ).json(),
    });
  },

  /**
   * The full transcript, which can be megabytes. Only the transcript tab asks
   * for it. Its words change only when a transcription moves on, so the key
   * carries the status and completion time the Project detail already reports:
   * the read never goes stale, and a changed transcript is a new key.
   */
  transcript(
    client: ProjectsClient,
    scope: WorkspaceScope,
    projectId: string,
    revision: { status: string; completedAt: string | null },
  ) {
    return queryOptions({
      queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.transcript, {
        id: projectId,
        view: "full",
        status: revision.status,
        completedAt: revision.completedAt,
      }),
      staleTime: Number.POSITIVE_INFINITY,
      queryFn: async ({ signal }) =>
        (
          await client.projects[":id"].transcript.$get(
            { param: { id: projectId }, query: { view: "full" } },
            withSignal(signal),
          )
        ).json(),
    });
  },

  contentPack(client: ProjectsClient, scope: WorkspaceScope, projectId: string) {
    return queryOptions({
      queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.contentPack, projectId),
      staleTime: STALE_TIME.default,
      queryFn: async ({ signal }) =>
        (await client.projects[":id"]["content-pack"].$get({ param: { id: projectId } }, withSignal(signal))).json(),
    });
  },

  /** Recent workflow events, to seed the activity list before the progress stream takes over. */
  workflowHistory(client: ProjectsClient, scope: WorkspaceScope, projectId: string) {
    return queryOptions({
      queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.workflowHistory, projectId),
      staleTime: STALE_TIME.live,
      queryFn: async ({ signal }) =>
        (await client.projects[":id"]["workflow-history"].$get({ param: { id: projectId } }, withSignal(signal))).json(),
    });
  },

  finishing(client: ProjectsClient, scope: WorkspaceScope, projectId: string) {
    return queryOptions({
      queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.finishing, projectId),
      staleTime: STALE_TIME.live,
      queryFn: async ({ signal }) =>
        (await client.projects[":id"].finishing.$get({ param: { id: projectId } }, withSignal(signal))).json(),
    });
  },

  creditUsage(client: ProjectsClient, scope: WorkspaceScope, projectId: string) {
    return queryOptions({
      queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.creditUsage, projectId),
      staleTime: STALE_TIME.live,
      queryFn: async ({ signal }) =>
        (await client.projects[":id"]["credit-usage"].$get({ param: { id: projectId } }, withSignal(signal))).json(),
    });
  },

  /**
   * A short-lived grant for the source video. Refetch after `expiresAt`
   * (for example when the tab resumes); the URL never carries Clerk credentials.
   */
  sourceUrl(client: ProjectsClient, scope: WorkspaceScope, projectId: string) {
    return queryOptions({
      queryKey: scopedKey(scope, "projects", PROJECT_RESOURCES.sourceUrl, projectId),
      staleTime: STALE_TIME.live,
      queryFn: async ({ signal }) =>
        (await client.projects[":id"]["source-url"].$get({ param: { id: projectId } }, withSignal(signal))).json(),
    });
  },

  /** What dubbing one clip costs as it is now: an edit, a new voice or a plan change can move it. */
  dubQuote(client: ProjectsClient, scope: WorkspaceScope, projectId: string, clipId: string) {
    return queryOptions({
      // The clip comes after the Project id, so a Project's quotes share a prefix.
      queryKey: [...scopedKey(scope, "projects", PROJECT_RESOURCES.dubQuote, projectId), clipId],
      staleTime: STALE_TIME.live,
      queryFn: async ({ signal }) =>
        (await client.projects[":id"].dubs.quote.$get({ param: { id: projectId }, query: { clipId } }, withSignal(signal))).json(),
    });
  },
};
