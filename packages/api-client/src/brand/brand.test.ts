import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { QueryClient, QueryObserver, environmentManager, focusManager } from "@tanstack/query-core";
import { type ApiTransport, scopedKey, type WorkspaceScope } from "../core";
import { brandMutations } from "./mutations";
import { workspaceNoticeReads } from "../progress/notices";
import { applyBrandLook, applyBrandProfile, brandQueries, generatedJobsFollowQuery, invalidateBrand, markBrandStale } from "./queries";
import { studioQueries } from "../studio/queries";

const scope: WorkspaceScope = { userId: "user-1", workspaceId: "workspace-1" };
const ID = "11111111-1111-4111-8111-111111111111";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function recording(respond: (call: Call) => unknown = () => ({ ok: true })) {
  const calls: Call[] = [];
  const bound = {
    baseUrl: "https://api.example.test",
    async fetch(input: string | URL, init?: RequestInit) {
      const call: Call = {
        url: String(input),
        method: init?.method ?? "GET",
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      return Response.json(respond(call));
    },
  };
  const scopes: WorkspaceScope[] = [];
  const transport = {
    baseUrl: bound.baseUrl,
    scoped(target: WorkspaceScope) {
      scopes.push(target);
      return bound;
    },
  } as unknown as ApiTransport;
  return { calls, scopes, api: { transport, scope } };
}

async function run<T>(options: { queryFn?: unknown }): Promise<T> {
  const queryFn = options.queryFn as (context: { signal: AbortSignal }) => Promise<T>;
  return queryFn({ signal: new AbortController().signal });
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let turn = 0; turn < 200; turn += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("condition never held");
}

describe("brand queries", () => {
  test("every key starts with the identity and Workspace, then the brand domain", () => {
    const { api } = recording();
    const queries = brandQueries(api);
    const keys = [
      queries.kit(),
      queries.profiles({ limit: 10 }),
      queries.defaultProfile({ applicable: true }),
      queries.profileDetail(ID),
      queries.profileUsage(ID),
      queries.templateEditorAssets(ID),
      queries.audioAssets({ kind: "music" }),
      queries.generatedJobs(ID),
    ].map((options) => options.queryKey as unknown[]);
    for (const key of keys) expect(key.slice(0, 4)).toEqual(["nf", "user-1", "workspace-1", "brand"]);
    expect(new Set(keys.map((key) => JSON.stringify(key))).size).toBe(keys.length);
  });

  test("reads call the intended endpoints through the Workspace-bound transport", async () => {
    const { api, calls, scopes } = recording();
    const queries = brandQueries(api);
    await run(queries.kit());
    await run(queries.defaultProfile({ applicable: true }));
    await run(queries.profileDetail(ID));
    await run(queries.profileUsage(ID));
    await run(queries.templateEditorAssets(ID));
    await run(queries.profiles({ limit: 50, query: "ac" }));
    await run(queries.audioAssets({ kind: "sfx", favorited: true, offset: 30 }));
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}${new URL(call.url).search}`)).toEqual([
      "GET /api/brand-kit",
      "GET /api/brand-profiles/default?applicable=1",
      `GET /api/brand-profiles/${ID}/detail`,
      `GET /api/brand-profiles/${ID}/usage`,
      `GET /api/brand-templates/${ID}/editor-assets`,
      "GET /api/brand-profiles?limit=50&query=ac",
      "GET /api/audio-assets?kind=sfx&favorited=true&offset=30",
    ]);
    expect(scopes.every((bound) => bound === scope)).toBe(true);
  });

  test("the default read without `applicable` asks for the stored default", async () => {
    const { api, calls } = recording();
    await run(brandQueries(api).defaultProfile());
    expect(new URL(calls[0]!.url).search).toBe("");
  });

  test("signed links are never kept for reuse", () => {
    const { api } = recording();
    const queries = brandQueries(api);
    for (const options of [queries.audioPlaybackUrl(ID)]) {
      expect(options.staleTime).toBe(0);
      expect(options.gcTime).toBeLessThanOrEqual(30_000);
    }
  });

  test("generated image jobs never poll: their Project's generated_media notice re-reads them, and only them", async () => {
    const { api } = recording();
    const OTHER = "00000000-0000-4000-8000-0000000000ff";
    const queries = brandQueries(api);
    const queryClient = new QueryClient();
    const reads = [queries.generatedJobs(ID), queries.generatedJob(ID, ID), queries.generatedJobs(OTHER)];
    for (const options of reads) {
      expect(options).not.toHaveProperty("refetchInterval");
      queryClient.setQueryData(options.queryKey, { jobs: [] } as never);
    }
    await Promise.all(workspaceNoticeReads(api.scope, "generated_media", ID).map((filters) => queryClient.invalidateQueries(filters)));
    expect(reads.map((options) => queryClient.getQueryState(options.queryKey)?.isInvalidated)).toEqual([true, true, false]);
  });
});

describe("brand mutations", () => {
  test("a retryable create sends the intent's key and body unchanged on every attempt", async () => {
    const { api, calls } = recording();
    const mutations = brandMutations(api);
    await mutations.createProfile({ name: "Acme", slug: "acme" }, "intent-1");
    await mutations.createProfile({ name: "Acme", slug: "acme" }, "intent-1");
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.method).toBe("POST");
      expect(call.headers["idempotency-key"]).toBe("intent-1");
      expect(call.body).toEqual({ name: "Acme", slug: "acme" });
    }
  });

  test.each([
    ["style", (m: ReturnType<typeof brandMutations>) => m.createTemplate({ name: "S", captionPreset: {} } as never, "k"), "/api/brand-templates"],
    ["duplicate", (m: ReturnType<typeof brandMutations>) => m.duplicateTemplate(ID, {}, "k"), `/api/brand-templates/${ID}/duplicate`],
    ["scene", (m: ReturnType<typeof brandMutations>) => m.createScene(ID, {} as never, "k"), `/api/brand-profiles/${ID}/scene-templates`],
  ])("a %s create carries its key", async (_name, call, path) => {
    const { api, calls } = recording();
    await call(brandMutations(api));
    expect(new URL(calls[0]!.url).pathname).toBe(path);
    expect(calls[0]!.headers["idempotency-key"]).toBe("k");
  });

  test("a confirmed font delete reads the Asset Library and every font list again; a refused one changes nothing", async () => {
    const queryClient = new QueryClient();
    const other: WorkspaceScope = { userId: "user-1", workspaceId: "workspace-2" };
    const seed = (target: WorkspaceScope, domain: Parameters<typeof scopedKey>[1], resource: string) =>
      queryClient.setQueryData(scopedKey(target, domain, resource) as unknown[], { seeded: true });
    const stale = (target: WorkspaceScope, domain: Parameters<typeof scopedKey>[1], resource: string) =>
      queryClient.getQueryState(scopedKey(target, domain, resource) as unknown[])?.isInvalidated;
    const seedAll = () => {
      seed(scope, "asset-library", "summary");
      seed(scope, "brand", "fonts");
      seed(scope, "brand", "kit");
      seed(other, "asset-library", "summary");
    };
    seedAll();
    const refused = recording(() => {
      throw new Error("in use");
    });
    await expect(brandMutations(refused.api).deleteFont(ID, {}, queryClient)).rejects.toThrow();
    expect(stale(scope, "asset-library", "summary")).toBe(false);
    expect(stale(scope, "brand", "fonts")).toBe(false);

    const { api, calls } = recording();
    await brandMutations(api).deleteFont(ID, { replacementId: ID }, queryClient);
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([`DELETE /api/brand-fonts/${ID}`]);
    expect(calls[0]!.body).toEqual({ replacementId: ID });
    expect(stale(scope, "asset-library", "summary")).toBe(true);
    expect(stale(scope, "brand", "fonts")).toBe(true);
    expect(stale(scope, "brand", "kit")).toBe(true);
    expect(stale(other, "asset-library", "summary")).toBe(false);
  });

  test("the old upload and delete commands are gone", () => {
    const { api } = recording();
    const names = Object.keys(brandMutations(api));
    for (const removed of ["presignVisualUpload", "finalizeVisualUpload", "deleteVisualAsset", "presignFontUpload", "finalizeFontUpload", "presignAudioUpload", "finalizeAudioUpload", "deleteAudio"]) {
      expect(names).not.toContain(removed);
    }
  });

  test("a revision-guarded edit carries no idempotency key", async () => {
    const { api, calls } = recording();
    await brandMutations(api).updateProfile(ID, { revision: 2, name: "New" });
    expect(calls[0]!.method).toBe("PATCH");
    expect(calls[0]!.headers["idempotency-key"]).toBeUndefined();
    expect(calls[0]!.body).toEqual({ revision: 2, name: "New" });
  });

  test("a logo is presigned on the profile and set through the revision-guarded edit", async () => {
    const { api, calls } = recording();
    const mutations = brandMutations(api);
    await mutations.presignLogoUpload({ contentType: "image/svg+xml", sizeBytes: 2048 });
    const logo = { storageKey: "workspaces/w/brand-logos/k.svg", position: "top-left" as const, opacity: 80, scalePct: 15 };
    await mutations.updateProfile(ID, { revision: 2, identity: { primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: null, logo } });
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "POST /api/brand-profiles/logo/presign",
      `PATCH /api/brand-profiles/${ID}`,
    ]);
    expect(calls[0]!.body).toEqual({ contentType: "image/svg+xml", sizeBytes: 2048 });
    expect(calls[1]!.body).toMatchObject({ identity: { logo } });
  });

  test("making a music track the default is one POST naming the profile and track, with no body", async () => {
    const { api, calls } = recording();
    const TRACK = "22222222-2222-4222-8222-222222222222";
    await brandMutations(api).makeDefaultMusic(ID, TRACK);
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([`POST /api/brand-profiles/${ID}/audio/${TRACK}/make-default`]);
    expect(calls[0]!.body).toBeUndefined();
  });

  test("deleting a profile sends its revision and replacement as the body", async () => {
    const { api, calls } = recording();
    await brandMutations(api).deleteProfile(ID, { revision: 3, replacementProfileId: ID });
    expect(calls[0]).toMatchObject({ method: "DELETE", body: { revision: 3, replacementProfileId: ID } });
  });

  test("applying a scene names its campaign retry identity", async () => {
    const { api, calls } = recording();
    await brandMutations(api).applySceneTemplate(
      { projectId: ID, profileId: ID, templateId: ID },
      { templateFingerprint: "a".repeat(64), placement: "start", clips: [] } as never,
      { idempotencyKey: "apply-1", retryOfId: ID },
    );
    expect(calls[0]!.headers["idempotency-key"]).toBe("apply-1");
    expect(calls[0]!.headers["campaign-retry-of"]).toBe(ID);
  });

  test("a generated image keeps its own key in the body, with no header added", async () => {
    const { api, calls } = recording();
    await brandMutations(api).createGeneratedImage(ID, { projectId: ID, idempotencyKey: "job-key-1" } as never);
    expect(calls[0]!.headers["idempotency-key"]).toBeUndefined();
    expect(calls[0]!.body).toMatchObject({ idempotencyKey: "job-key-1" });
  });
});

describe("the project brand snapshot (Studio)", () => {
  test("reads GET /projects/:id/brand-snapshot and a brand edit marks it stale", async () => {
    const { api, calls } = recording(() => ({ snapshot: null, brandLogo: null, audio: [] }));
    const options = studioQueries(api.transport, scope).brandSnapshot(ID);
    await run(options);
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([`GET /api/projects/${ID}/brand-snapshot`]);
    const queryClient = new QueryClient();
    queryClient.setQueryData(options.queryKey, { snapshot: null, brandLogo: null, audio: [] });
    await invalidateBrand(queryClient, scope);
    expect(queryClient.getQueryState(options.queryKey)?.isInvalidated).toBe(true);
  });
});

describe("invalidateBrand", () => {
  test("marks brand reads and dependent aggregates stale inside one Workspace only", async () => {
    const queryClient = new QueryClient();
    const other: WorkspaceScope = { userId: "user-1", workspaceId: "workspace-2" };
    const seed = (target: WorkspaceScope, domain: Parameters<typeof scopedKey>[1], resource: string) =>
      queryClient.setQueryData(scopedKey(target, domain, resource) as unknown[], { seeded: true });
    seed(scope, "brand", "kit");
    seed(scope, "recipes", "list");
    seed(scope, "ingest", "configuration");
    seed(scope, "ingest", "resume");
    seed(scope, "studio", "editor-assets");
    seed(scope, "studio", "bootstrap");
    seed(other, "brand", "kit");
    await invalidateBrand(queryClient, scope);
    const stale = (target: WorkspaceScope, domain: Parameters<typeof scopedKey>[1], resource: string) =>
      queryClient.getQueryState(scopedKey(target, domain, resource) as unknown[])?.isInvalidated;
    expect(stale(scope, "brand", "kit")).toBe(true);
    expect(stale(scope, "recipes", "list")).toBe(true);
    expect(stale(scope, "ingest", "configuration")).toBe(true);
    expect(stale(scope, "studio", "editor-assets")).toBe(true);
    // A Studio working document is never refetched by a brand edit.
    expect(stale(scope, "studio", "bootstrap")).toBe(false);
    expect(stale(scope, "ingest", "resume")).toBe(false);
    expect(stale(other, "brand", "kit")).toBe(false);
  });
});

describe("writing a confirmed response into the cache", () => {
  const look = (id: string, name: string) => ({ id, name, primaryColor: "#111111", secondaryColor: "#FFFFFF", accentColor: null });
  const member = (id: string, name: string, position: number) => ({ ...look(id, name), position, isBuiltIn: false });
  const profileAt = (revision: number, overrides: Record<string, unknown> = {}) => ({
    id: ID,
    name: "Acme",
    revision,
    identity: { primaryColor: "#111111" },
    templates: [member("t1", "One", 0)],
    fonts: [],
    ...overrides,
  });
  const detailOf = (profile: ReturnType<typeof profileAt>) => ({
    profile,
    isDefault: true,
    usage: { isDefault: true, recipes: [] },
    styles: {
      templates: { builtIns: [], mine: [look("t3", "Three"), look("t2", "Two"), look("t1", "One")], defaultId: null, effectiveDefaultId: null },
      available: [look("t3", "Three"), look("t2", "Two")].map(({ id, name }) => ({ id, name })),
      createRequirement: null,
    },
  });

  function setup() {
    const queryClient = new QueryClient();
    const queries = brandQueries(recording().api);
    const detailKey = queries.profileDetail(ID).queryKey;
    const fetches: string[] = [];
    // A mounted read (as on screen): an invalidation that refetches it records its name.
    const observe = (queryKey: readonly unknown[], name: string) =>
      new QueryObserver(queryClient, {
        queryKey: queryKey as unknown[],
        staleTime: 60_000,
        queryFn: async () => {
          fetches.push(name);
          return queryClient.getQueryData(queryKey as unknown[]);
        },
      }).subscribe(() => {});
    return { queryClient, queries, detailKey, fetches, observe };
  }
  const seed = (queryClient: QueryClient, target: WorkspaceScope, domain: Parameters<typeof scopedKey>[1], resource: string) =>
    queryClient.setQueryData(scopedKey(target, domain, resource) as unknown[], { seeded: true });
  const stale = (queryClient: QueryClient, domain: Parameters<typeof scopedKey>[1], resource: string) =>
    queryClient.getQueryState(scopedKey(scope, domain, resource) as unknown[])?.isInvalidated;

  test("a profile PATCH response replaces the studio's profile, keeps it fresh and refetches nothing", async () => {
    const { queryClient, detailKey, fetches, observe } = setup();
    queryClient.setQueryData(detailKey, detailOf(profileAt(4)) as never);
    observe(detailKey, "detail");
    seed(queryClient, scope, "brand", "kit");
    observe(scopedKey(scope, "brand", "kit"), "kit");
    seed(queryClient, scope, "recipes", "list");
    seed(queryClient, scope, "studio", "brand-snapshot");
    await applyBrandProfile(queryClient, scope, profileAt(5, { name: "Acme Studio" }) as never);
    const detail = queryClient.getQueryData(detailKey) as unknown as ReturnType<typeof detailOf>;
    expect(detail.profile).toMatchObject({ revision: 5, name: "Acme Studio" });
    expect(detail.isDefault).toBe(true);
    expect(detail.usage).toEqual({ isDefault: true, recipes: [] });
    expect(queryClient.getQueryState(detailKey)?.isInvalidated).toBe(false);
    expect(stale(queryClient, "recipes", "list")).toBe(true);
    expect(stale(queryClient, "studio", "brand-snapshot")).toBe(true);
    // The studio is not read again, but the mounted kit list is: the write moved which kits are editable.
    expect(fetches).toEqual(["kit"]);
  });

  test("a profile write reads the owner's kit read and every page of profiles again, so `editable` refreshes", async () => {
    const { queryClient, queries, fetches, observe } = setup();
    for (const [resource, queryKey] of [
      ["kit", queries.kit().queryKey],
      ["profiles", queries.profiles({ limit: 24 }).queryKey],
      ["profiles-search", queries.profiles({ query: "acme" }).queryKey],
    ] as const) {
      queryClient.setQueryData(queryKey as unknown[], { seeded: true });
      observe(queryKey, resource);
    }
    await applyBrandProfile(queryClient, scope, profileAt(2) as never);
    expect([...fetches].sort()).toEqual(["kit", "profiles", "profiles-search"]);
  });

  test("a response older than the cached revision is never adopted; the studio is read again", async () => {
    const { queryClient, detailKey, fetches, observe } = setup();
    queryClient.setQueryData(detailKey, detailOf(profileAt(7, { name: "Newer" })) as never);
    observe(detailKey, "detail");
    await applyBrandProfile(queryClient, scope, profileAt(6, { name: "Older" }) as never);
    const detail = queryClient.getQueryData(detailKey) as unknown as ReturnType<typeof detailOf>;
    expect(detail.profile.name).toBe("Newer");
    expect(fetches).toEqual(["detail"]);
  });

  /** A mounted studio whose first read is held and answers `older`; every later read answers what the server now holds. */
  function heldRead(queryClient: QueryClient, detailKey: readonly unknown[], older: unknown, server: () => unknown) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    new QueryObserver(queryClient, {
      queryKey: detailKey as unknown[],
      staleTime: 60_000,
      queryFn: async () => {
        reads += 1;
        if (reads === 1) {
          await held;
          return older;
        }
        return server();
      },
    }).subscribe(() => {});
    return { release, reads: () => reads };
  }

  test("a read already in flight when a profile write lands never puts the older profile back (Sol review 1)", async () => {
    const { queryClient, detailKey } = setup();
    queryClient.setQueryData(detailKey, detailOf(profileAt(4)) as never);
    queryClient.invalidateQueries({ queryKey: detailKey, refetchType: "none" });
    const saved = profileAt(5, { name: "Saved" });
    const read = heldRead(queryClient, detailKey, detailOf(profileAt(4, { name: "Old" })), () => detailOf(saved));
    await waitFor(() => read.reads() === 1);
    await applyBrandProfile(queryClient, scope, saved as never);
    read.release();
    await waitFor(() => queryClient.getQueryState(detailKey)?.fetchStatus === "idle");
    const detail = queryClient.getQueryData(detailKey) as unknown as ReturnType<typeof detailOf>;
    expect(detail.profile).toMatchObject({ revision: 5, name: "Saved" });
  });

  test("a read already in flight when a look update lands never puts the older look back (Sol review 1)", async () => {
    const { queryClient, detailKey } = setup();
    queryClient.setQueryData(detailKey, detailOf(profileAt(3)) as never);
    queryClient.invalidateQueries({ queryKey: detailKey, refetchType: "none" });
    const saved = { ...look("t1", "Renamed"), captionPreset: { id: "x" } };
    const afterSave = detailOf(profileAt(3));
    afterSave.styles.templates.mine[2] = saved as never;
    const read = heldRead(queryClient, detailKey, detailOf(profileAt(3)), () => afterSave);
    await waitFor(() => read.reads() === 1);
    await applyBrandLook(queryClient, scope, ID, saved as never, { created: false });
    read.release();
    await waitFor(() => queryClient.getQueryState(detailKey)?.fetchStatus === "idle");
    const detail = queryClient.getQueryData(detailKey) as unknown as ReturnType<typeof detailOf>;
    expect(detail.styles.templates.mine[2]).toMatchObject({ id: "t1", name: "Renamed" });
  });

  test("a look attached or removed by membership moves in or out of the looks no brand uses", async () => {
    const { queryClient, detailKey } = setup();
    queryClient.setQueryData(detailKey, detailOf(profileAt(3)) as never);
    // t2 joins; t1 leaves.
    await applyBrandProfile(queryClient, scope, profileAt(3, { templates: [member("t2", "Two", 1)] }) as never);
    const detail = queryClient.getQueryData(detailKey) as unknown as ReturnType<typeof detailOf>;
    expect(detail.styles.available).toEqual([{ id: "t3", name: "Three" }, { id: "t1", name: "One" }]);
    expect(detail.profile.templates.map(({ id }) => id)).toEqual(["t2"]);
  });

  test("without a mounted studio only staleness is recorded", async () => {
    const { queryClient, detailKey } = setup();
    seed(queryClient, scope, "brand", "kit");
    await applyBrandProfile(queryClient, scope, profileAt(2) as never);
    expect(queryClient.getQueryData(detailKey)).toBeUndefined();
    expect(stale(queryClient, "brand", "kit")).toBe(true);
  });

  test("a saved look replaces itself in the studio's styles and the profile's list", async () => {
    const { queryClient, detailKey, fetches, observe } = setup();
    queryClient.setQueryData(detailKey, detailOf(profileAt(3)) as never);
    observe(detailKey, "detail");
    const saved = { ...look("t1", "Renamed"), primaryColor: "#FF0000", captionPreset: { id: "x" } };
    await applyBrandLook(queryClient, scope, ID, saved as never, { created: false });
    const detail = queryClient.getQueryData(detailKey) as unknown as ReturnType<typeof detailOf>;
    expect(detail.styles.templates.mine[2]).toEqual(saved as never);
    expect(detail.profile.templates[0]).toMatchObject({ id: "t1", name: "Renamed", primaryColor: "#FF0000", position: 0 });
    // The look's response carries no profile fields, so the studio is read again rather than marked current.
    expect(fetches).toEqual(["detail"]);
  });

  test("a saved look never hides a changed `editable` or revision: the studio and the kit lists are read again", async () => {
    const { queryClient, detailKey, queries } = setup();
    const kitKey = queries.kit().queryKey as unknown[];
    queryClient.setQueryData(detailKey, detailOf(profileAt(3, { editable: true })) as never);
    queryClient.setQueryData(kitKey, { profiles: [{ id: ID, editable: true }] });
    // What the server holds after the save: the look made another kit the default, so this one is locked and its revision moved.
    const server = detailOf(profileAt(4, { editable: false }));
    const reads: string[] = [];
    for (const [name, queryKey, answer] of [
      ["detail", detailKey, server],
      ["kit", kitKey, { profiles: [{ id: ID, editable: false }] }],
    ] as const) {
      new QueryObserver(queryClient, {
        queryKey: queryKey as unknown[],
        staleTime: 60_000,
        queryFn: async () => {
          reads.push(name);
          return answer;
        },
      }).subscribe(() => {});
    }
    await applyBrandLook(queryClient, scope, ID, look("t1", "Renamed") as never, { created: false });
    const detail = queryClient.getQueryData(detailKey) as unknown as ReturnType<typeof detailOf>;
    expect(detail.profile).toMatchObject({ revision: 4, editable: false });
    expect(queryClient.getQueryData(kitKey)).toEqual({ profiles: [{ id: ID, editable: false }] });
    expect([...reads].sort()).toEqual(["detail", "kit"]);
  });

  test("a created or updated look also marks the profile's own read stale", async () => {
    const { queryClient } = setup();
    const profileKey = scopedKey(scope, "brand", "profile", ID) as unknown[];
    queryClient.setQueryData(profileKey, { seeded: true });
    await applyBrandLook(queryClient, scope, ID, look("t9", "New") as never, { created: true });
    expect(queryClient.getQueryState(profileKey)?.isInvalidated).toBe(true);
    queryClient.setQueryData(profileKey, { seeded: true });
    await applyBrandLook(queryClient, scope, ID, look("t1", "Same") as never, { created: false });
    expect(queryClient.getQueryState(profileKey)?.isInvalidated).toBe(true);
  });

  test("switching the default or deleting a kit (invalidateBrand) reads the owner's kit list again", async () => {
    const { queryClient, queries, fetches, observe } = setup();
    queryClient.setQueryData(queries.kit().queryKey as unknown[], { seeded: true });
    observe(queries.kit().queryKey, "kit");
    await invalidateBrand(queryClient, scope);
    expect(fetches).toEqual(["kit"]);
  });

  test("a created look reads that studio and the kit list again (membership, default, plan room and `editable` are not in its response), and nothing else", async () => {
    const { queryClient, detailKey, fetches, observe } = setup();
    queryClient.setQueryData(detailKey, detailOf(profileAt(3)) as never);
    queryClient.setQueryData(scopedKey(scope, "brand", "kit") as unknown[], { seeded: true });
    observe(detailKey, "detail");
    observe(scopedKey(scope, "brand", "kit"), "kit");
    await applyBrandLook(queryClient, scope, ID, look("t9", "New") as never, { created: true });
    // The studio (membership, default, plan room) and the kit list (`editable`) are read again; nothing else is.
    expect([...fetches].sort()).toEqual(["detail", "kit"]);
  });

  test("marking stale keeps named entries fresh and stays inside the Workspace", async () => {
    const queryClient = new QueryClient();
    const other: WorkspaceScope = { userId: "user-1", workspaceId: "workspace-2" };
    seed(queryClient, scope, "brand", "kit");
    seed(queryClient, scope, "brand", "fonts");
    seed(queryClient, other, "brand", "kit");
    await markBrandStale(queryClient, scope, [scopedKey(scope, "brand", "fonts") as unknown[]]);
    expect(stale(queryClient, "brand", "kit")).toBe(true);
    expect(stale(queryClient, "brand", "fonts")).toBe(false);
    expect(queryClient.getQueryState(scopedKey(other, "brand", "kit") as unknown[])?.isInvalidated).toBe(false);
  });
});

describe("a panel that reads its own generated jobs", () => {
  const OTHER_PROJECT = "22222222-2222-4222-8222-222222222222";
  const CLIP = "33333333-3333-4333-8333-333333333333";
  beforeEach(() => { jest.useFakeTimers(); environmentManager.setIsServer(() => false); focusManager.setFocused(true); });
  afterEach(() => { jest.useRealTimers(); environmentManager.setIsServer(() => typeof window === "undefined"); focusManager.setFocused(undefined); });

  async function advance(ms: number) {
    for (let step = 0; step < ms; step += 100) {
      jest.advanceTimersByTime(100);
      for (let round = 0; round < 6; round += 1) await new Promise((resolve) => setImmediate(resolve));
    }
  }

  function panel(queryClient: QueryClient, active: boolean, projectId = ID) {
    const reads = { count: 0 };
    const options = (activeNow: boolean) => generatedJobsFollowQuery(scope, projectId, CLIP, async () => { reads.count += 1; }, { active: activeNow, down: false });
    const observer = new QueryObserver(queryClient, options(active));
    return { reads, observer, options, stop: observer.subscribe(() => {}) };
  }

  test("mounting reads nothing (the panel's own first read does); 0 GETs with nothing active", async () => {
    const queryClient = new QueryClient();
    const idle = panel(queryClient, false);
    await advance(10 * 60_000);
    expect(idle.reads.count).toBe(0);
    idle.stop();
  });

  test("while a job is active, at most 1 GET a minute plus 1 per notice (was 24 a minute at 2.5 s)", async () => {
    const queryClient = new QueryClient();
    const busy = panel(queryClient, true);
    const other = panel(queryClient, true, OTHER_PROJECT);
    await advance(10 * 60_000);
    // One read every 60–90 s.
    expect(busy.reads.count).toBeGreaterThanOrEqual(6);
    expect(busy.reads.count).toBeLessThanOrEqual(10);
    const before = { busy: busy.reads.count, other: other.reads.count };
    await Promise.all(workspaceNoticeReads(scope, "generated_media", ID).map((filters) => queryClient.invalidateQueries(filters)));
    await advance(100);
    expect(busy.reads.count).toBe(before.busy + 1);
    expect(other.reads.count).toBe(before.other);
    busy.stop(); other.stop();
  });

  test("a hidden tab reads nothing", async () => {
    const queryClient = new QueryClient();
    const busy = panel(queryClient, true);
    focusManager.setFocused(false);
    await advance(10 * 60_000);
    expect(busy.reads.count).toBe(0);
    busy.stop();
  });
});
