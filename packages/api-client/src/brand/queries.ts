import {
  hashKey,
  type InferDataFromTag,
  type QueryClient,
  type QueryKey,
  queryOptions,
} from "@tanstack/react-query";
import { parseResponse } from "hono/client";
import type { BrandProfilesPageQuery } from "@narriflow/validators/api/brand";
import { type ApiTransport, scopedKey, type WorkspaceScope } from "../core";
import { liveRead } from "../progress/live-read";
import { type BrandClient, createBrandClient } from "./client";

/** What a brand query needs: the shared transport and the identity + Workspace the cache entry belongs to. */
export interface BrandApi {
  transport: ApiTransport;
  scope: WorkspaceScope;
}

export function brandClientFor({ transport, scope }: BrandApi): BrandClient {
  return createBrandClient(transport.scoped(scope));
}

/** Brand configuration changes rarely; lists stay fresh for a minute. */
const CONFIGURATION_STALE_MS = 60_000;
/** Signed links are refetched, never cached for reuse. */
const GRANT_GC_MS = 30_000;

export interface AudioAssetsFilters {
  kind: "music" | "sfx";
  mood?: string;
  search?: string;
  scope?: "all" | "user" | "curated";
  favorited?: boolean;
  limit?: number;
  offset?: number;
}

/**
 * Query factories of the Brand Kit. Keys are
 * `['nf', userId, workspaceId, 'brand', resource, idOrFilters]`; every
 * mutation invalidates through `invalidateBrand`, so a component only names
 * the data it wants.
 */
export function brandQueries(api: BrandApi) {
  const { scope } = api;
  const key = (resource: string, idOrFilters?: unknown) =>
    scopedKey(scope, "brand", resource, idOrFilters) as unknown[];
  const client = () => brandClientFor(api);
  const configuration = { staleTime: CONFIGURATION_STALE_MS } as const;

  return {
    /** Profiles (all of them), default, caption styles, fonts and the plan facts the Brand Kit page shows. */
    kit: () =>
      queryOptions({
        queryKey: key("kit"),
        queryFn: ({ signal }) =>
          parseResponse(client()["brand-kit"].$get(undefined, { init: { signal } })),
        ...configuration,
      }),

    /** One ordinary page of profiles. Use `kit` for every profile. */
    profiles: (filters: BrandProfilesPageQuery = {}) =>
      queryOptions({
        queryKey: key("profiles", filters),
        queryFn: ({ signal }) =>
          parseResponse(
            client()["brand-profiles"].$get(
              { query: stringified(filters) },
              { init: { signal } },
            ),
          ),
        ...configuration,
      }),

    /** The profile new projects use. `applicable` is the one intake applies (none after a plan downgrade). */
    defaultProfile: (options: { applicable?: boolean } = {}) =>
      queryOptions({
        queryKey: key("default-profile", { applicable: options.applicable === true }),
        queryFn: ({ signal }) =>
          parseResponse(
            client()["brand-profiles"].default.$get(
              { query: options.applicable ? { applicable: "1" } : {} },
              { init: { signal } },
            ),
          ),
        ...configuration,
      }),

    profile: (profileId: string) =>
      queryOptions({
        queryKey: key("profile", profileId),
        queryFn: ({ signal }) =>
          parseResponse(
            client()["brand-profiles"][":id"].$get(
              { param: { id: profileId } },
              { init: { signal } },
            ),
          ),
        ...configuration,
      }),

    /** The brand studio: the profile and all its page shows, usage and replacement choices. */
    profileDetail: (profileId: string) =>
      queryOptions({
        queryKey: key("profile-detail", profileId),
        queryFn: ({ signal }) =>
          parseResponse(
            client()["brand-profiles"][":id"].detail.$get(
              { param: { id: profileId } },
              { init: { signal } },
            ),
          ),
        ...configuration,
      }),

    /** What deleting the profile would affect: the default and the Recipes that name it. */
    profileUsage: (profileId: string) =>
      queryOptions({
        queryKey: key("profile-usage", profileId),
        queryFn: ({ signal }) =>
          parseResponse(
            client()["brand-profiles"][":id"].usage.$get(
              { param: { id: profileId } },
              { init: { signal } },
            ),
          ),
        ...configuration,
      }),

    scenes: (profileId: string) =>
      queryOptions({
        queryKey: key("scenes", profileId),
        queryFn: ({ signal }) =>
          parseResponse(
            client()["brand-profiles"][":id"]["scene-templates"].$get(
              { param: { id: profileId } },
              { init: { signal } },
            ),
          ),
        ...configuration,
      }),

    templates: () =>
      queryOptions({
        queryKey: key("templates"),
        queryFn: ({ signal }) =>
          parseResponse(client()["brand-templates"].$get(undefined, { init: { signal } })),
        ...configuration,
      }),

    template: (templateId: string) =>
      queryOptions({
        queryKey: key("template", templateId),
        queryFn: ({ signal }) =>
          parseResponse(
            client()["brand-templates"][":id"].$get(
              { param: { id: templateId } },
              { init: { signal } },
            ),
          ),
        ...configuration,
      }),

    /** The profile a caption style belongs to, for its back link. */
    templateProfile: (templateId: string) =>
      queryOptions({
        queryKey: key("template-profile", templateId),
        queryFn: ({ signal }) =>
          parseResponse(
            client()["brand-templates"][":id"].profile.$get(
              { param: { id: templateId } },
              { init: { signal } },
            ),
          ),
        ...configuration,
      }),

    /** Fonts a style can pick, plus the retained font it already uses, and the plan facts of its editor. */
    templateEditorAssets: (templateId: string) =>
      queryOptions({
        queryKey: key("template-editor-assets", templateId),
        queryFn: ({ signal }) =>
          parseResponse(
            client()["brand-templates"][":id"]["editor-assets"].$get(
              { param: { id: templateId } },
              { init: { signal } },
            ),
          ),
        ...configuration,
      }),

    visualAssets: () =>
      queryOptions({
        queryKey: key("visual-assets"),
        queryFn: ({ signal }) =>
          parseResponse(client()["visual-assets"].$get(undefined, { init: { signal } })),
        ...configuration,
      }),

    fonts: () =>
      queryOptions({
        queryKey: key("fonts"),
        queryFn: ({ signal }) =>
          parseResponse(client()["brand-fonts"].$get(undefined, { init: { signal } })),
        ...configuration,
      }),

    /** One page of the Music/SFX library; `nextOffset` continues it. */
    audioAssets: (filters: AudioAssetsFilters) =>
      queryOptions({
        queryKey: key("audio-assets", filters),
        queryFn: ({ signal }) =>
          parseResponse(
            client()["audio-assets"].$get(
              { query: { ...stringified(filters), kind: filters.kind } },
              { init: { signal } },
            ),
          ),
        ...configuration,
      }),

    /** A short-lived signed playback link. */
    audioPlaybackUrl: (assetId: string) =>
      queryOptions({
        queryKey: key("audio-playback-url", assetId),
        queryFn: ({ signal }) =>
          parseResponse(
            client()["audio-assets"][":id"]["playback-url"].$get(
              { param: { id: assetId } },
              { init: { signal } },
            ),
          ),
        staleTime: 0,
        gcTime: GRANT_GC_MS,
      }),

    /** Generated images of a Project (optionally one clip) and the Workspace's image allowance. */
    generatedJobs: (projectId: string, clipId?: string) =>
      queryOptions({
        queryKey: key("generated-jobs", { projectId, clipId: clipId ?? null }),
        queryFn: ({ signal }) =>
          parseResponse(
            client().projects[":projectId"]["generated-media"].jobs.$get(
              { param: { projectId }, query: clipId ? { clipId } : {} },
              { init: { signal } },
            ),
          ),
        // A job that changes state sends a Workspace notice (`generated_media`), which re-reads this.
        staleTime: 0,
      }),

    /** One generated image job; its Workspace notice re-reads it when it changes. */
    generatedJob: (projectId: string, jobId: string) =>
      queryOptions({
        queryKey: key("generated-job", { projectId, jobId }),
        queryFn: ({ signal }) =>
          parseResponse(
            client().projects[":projectId"]["generated-media"].jobs[":id"].$get(
              { param: { projectId, id: jobId } },
              { init: { signal } },
            ),
          ),
        staleTime: 0,
      }),
  };
}

export type BrandQueries = ReturnType<typeof brandQueries>;

/**
 * For a panel that reads a clip's generated jobs itself (the Studio image
 * panel): one query in the `generated-jobs` family whose read is the panel's
 * own `read`. Mounting does not read; a `generated_media` notice for its
 * Project re-reads it, and while a job is `active` the shared live read
 * bounds a lost notice (60 to 90 s, 30 to 45 s with the Workspace socket down).
 */
export function generatedJobsFollowQuery(
  scope: WorkspaceScope,
  projectId: string,
  clipId: string,
  read: () => Promise<unknown>,
  { active, down }: { active: boolean; down: boolean },
) {
  return queryOptions({
    queryKey: [...scopedKey(scope, "brand", "generated-jobs", { projectId, clipId }), "follow"],
    queryFn: async () => {
      await read();
      return Date.now();
    },
    initialData: 0,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    ...liveRead<number>({ inFlight: () => active, down }),
  });
}

/** Hono's client takes query values as strings; drop unset ones and stringify the rest. */
function stringified(filters: object): Record<string, string> {
  const query: Record<string, string> = {};
  for (const [name, value] of Object.entries(filters)) {
    if (value === undefined || value === null) continue;
    query[name] = String(value);
  }
  return query;
}

/** Brand reads, and the aggregates elsewhere that show brand data. */
const BRAND_DEPENDENTS = [
  ["brand"],
  ["recipes"],
  ["ingest", "configuration"],
  ["automation", "standing-grants"],
  ["studio", "editor-assets"],
  ["studio", "brand-snapshot"],
] as const satisfies readonly (readonly [Parameters<typeof scopedKey>[1], string?])[];

function dependentKeys(scope: WorkspaceScope) {
  return BRAND_DEPENDENTS.map(([domain, resource]) => scopedKey(scope, domain, resource) as unknown[]);
}

/**
 * Brand Kit changes reach the Brand Kit's own reads and the aggregates that
 * show brand data: Recipes (brand looks), intake configuration (default
 * profile, styles), Standing Grants (a Recipe whose brand changed pauses the
 * grants that use it) and the Studio's retained fonts/scenes/assets. Deleted
 * references stay resolvable on the server, so only reads are marked stale.
 * Mounted reads refetch now; after a write whose response is the new state,
 * use `applyBrandProfile`/`applyBrandLook` instead.
 */
export function invalidateBrand(queryClient: QueryClient, scope: WorkspaceScope): Promise<void> {
  return Promise.all(
    dependentKeys(scope).map((queryKey) => queryClient.invalidateQueries({ queryKey })),
  ).then(() => undefined);
}

/**
 * Marks every brand read and dependent aggregate stale without refetching
 * any: each refreshes when it is next shown. `current` names entries a write
 * just set from its response, which stay fresh.
 */
export function markBrandStale(
  queryClient: QueryClient,
  scope: WorkspaceScope,
  current: readonly QueryKey[] = [],
): Promise<void> {
  const kept = new Set(current.map((queryKey) => hashKey(queryKey)));
  return Promise.all(
    dependentKeys(scope).map((queryKey) =>
      queryClient.invalidateQueries({
        queryKey,
        refetchType: "none",
        predicate: (query) => !kept.has(query.queryHash),
      }),
    ),
  ).then(() => undefined);
}

type BrandProfileDetail = InferDataFromTag<unknown, ReturnType<BrandQueries["profileDetail"]>["queryKey"]>;
/** A profile as every profile write returns it (`GET /brand-profiles/:id` shape). */
export type BrandProfileView = BrandProfileDetail["profile"];
/** A look (caption style) as its create and update return it. */
export type BrandLookView = BrandProfileDetail["styles"]["templates"]["mine"][number];

/**
 * A confirmed profile write (PATCH, membership PUT, default music) returns the
 * whole profile: it replaces the profile in the mounted studio, with the
 * looks no brand uses yet adjusted for templates it gained or lost (a look
 * belongs to one brand at a time). Nothing else the studio shows depends on
 * the profile's own fields, so the studio is not refetched; every other brand
 * read is marked stale, and the owner's kit lists are read again because the
 * write moved which kits are editable. A response older than the cached
 * revision is never adopted: the studio is read again instead.
 */
export function applyBrandProfile(
  queryClient: QueryClient,
  scope: WorkspaceScope,
  profile: BrandProfileView,
): Promise<void> {
  const detailKey = scopedKey(scope, "brand", "profile-detail", profile.id) as unknown[];
  const profileKey = scopedKey(scope, "brand", "profile", profile.id) as unknown[];
  const current: QueryKey[] = [];
  const readInFlight = readsInFlight(queryClient, [detailKey, profileKey]);
  const detail = queryClient.getQueryData<BrandProfileDetail>(detailKey);
  const reconcile = detail !== undefined && detail.profile.revision > profile.revision;
  if (detail && !reconcile) {
    queryClient.setQueryData<BrandProfileDetail>(detailKey, {
      ...detail,
      profile,
      styles: { ...detail.styles, available: availableAfter(detail, profile) },
    });
    current.push(detailKey);
  }
  const cached = queryClient.getQueryData<BrandProfileView>(profileKey);
  if (cached && cached.revision <= profile.revision) {
    queryClient.setQueryData(profileKey, profile);
    current.push(profileKey);
  }
  return Promise.all([
    markBrandStale(queryClient, scope, current),
    reconcile ? queryClient.invalidateQueries({ queryKey: detailKey, exact: true }) : undefined,
    rereadInFlight(queryClient, readInFlight),
    // Editing a kit makes it the most recent, which can lock another one.
    invalidateKitLists(queryClient, scope),
  ]).then(() => undefined);
}

/** The keys whose read is in flight now: it began before the write it would answer for, so its answer may predate it. */
function readsInFlight(queryClient: QueryClient, keys: readonly QueryKey[]): QueryKey[] {
  return keys.filter((queryKey) => queryClient.isFetching({ queryKey, exact: true }) > 0);
}

/**
 * A read already in flight when a write's response is adopted can answer with the state before that write and
 * would put it back on screen. Read those keys again: the new read cancels the old one, so its answer is never
 * adopted. Only this rare overlap costs a read.
 */
function rereadInFlight(queryClient: QueryClient, keys: readonly QueryKey[]): Promise<void> {
  return Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey, exact: true }))).then(() => undefined);
}

/**
 * Whether a kit is editable (`editable`) is computed from the owner's whole set of kits (the default, then
 * the most recently edited), so a write that can move it reads the owner's lists again: the kit read and
 * every page of profiles. Mounted lists refetch now; the rest are marked stale.
 */
function invalidateKitLists(queryClient: QueryClient, scope: WorkspaceScope): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: scopedKey(scope, "brand", "kit") as unknown[], exact: true }),
    queryClient.invalidateQueries({ queryKey: scopedKey(scope, "brand", "profiles") as unknown[] }),
  ]).then(() => undefined);
}

/** Looks no brand uses: the ones before, plus those this profile let go, minus those it took. */
function availableAfter(detail: BrandProfileDetail, profile: BrandProfileView) {
  const after = new Set(profile.templates.map(({ id }) => id));
  const free = new Set(detail.styles.available.map(({ id }) => id));
  for (const { id } of detail.profile.templates) if (!after.has(id)) free.add(id);
  for (const id of after) free.delete(id);
  return detail.styles.templates.mine.filter(({ id }) => free.has(id)).map(({ id, name }) => ({ id, name }));
}

/**
 * A saved look. An update returns the canonical look: it replaces the look
 * (and its name and colours on the profile's list) in the mounted studio at
 * once. Either way the write made the brand the most recently edited and may
 * have changed its revision (a default look), neither of which the look's
 * response carries: that studio and the owner's kit lists are read again, so
 * `editable` and the revision never stay behind. A create also joins the brand
 * and changes the plan's room for more looks. Every other brand read is
 * marked stale.
 */
export function applyBrandLook(
  queryClient: QueryClient,
  scope: WorkspaceScope,
  profileId: string,
  look: BrandLookView,
  { created }: { created: boolean },
): Promise<void> {
  const detailKey = scopedKey(scope, "brand", "profile-detail", profileId) as unknown[];
  const templateKey = scopedKey(scope, "brand", "template", look.id) as unknown[];
  const profileKey = scopedKey(scope, "brand", "profile", profileId) as unknown[];
  const reread = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: detailKey, exact: true }),
      queryClient.invalidateQueries({ queryKey: profileKey, exact: true }),
      invalidateKitLists(queryClient, scope),
    ]);
  if (created) {
    return Promise.all([markBrandStale(queryClient, scope, [detailKey]), reread()]).then(() => undefined);
  }
  const current: QueryKey[] = [];
  const readInFlight = readsInFlight(queryClient, [templateKey]);
  const detail = queryClient.getQueryData<BrandProfileDetail>(detailKey);
  if (detail) {
    const listed = { name: look.name, primaryColor: look.primaryColor, secondaryColor: look.secondaryColor, accentColor: look.accentColor };
    queryClient.setQueryData<BrandProfileDetail>(detailKey, {
      ...detail,
      profile: {
        ...detail.profile,
        templates: detail.profile.templates.map((member) => (member.id === look.id ? { ...member, ...listed } : member)),
      },
      styles: {
        ...detail.styles,
        templates: {
          ...detail.styles.templates,
          mine: detail.styles.templates.mine.map((item) => (item.id === look.id ? look : item)),
        },
        available: detail.styles.available.map((item) => (item.id === look.id ? { ...item, name: look.name } : item)),
      },
    });
  }
  if (queryClient.getQueryData(templateKey)) {
    queryClient.setQueryData(templateKey, look);
    current.push(templateKey);
  }
  // The detail is not marked current: its profile fields (`editable`, revision) are not in the look's response.
  return Promise.all([markBrandStale(queryClient, scope, current), rereadInFlight(queryClient, readInFlight), reread()]).then(
    () => undefined,
  );
}
