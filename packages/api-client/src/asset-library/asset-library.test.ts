import { describe, expect, test } from "bun:test";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/query-core";
import { type ApiTransport, ApiError, scopedKey, type WorkspaceScope } from "../core";
import { assetLibraryMutations, assetLibraryQueries, invalidateAssetLibrary } from "./index";

const scope: WorkspaceScope = { userId: "user-1", workspaceId: "workspace-1" };
const ID = "11111111-1111-4111-8111-111111111111";
const UPLOAD_ID = "22222222-2222-4222-8222-222222222222";

interface Call {
  url: URL;
  method: string;
  body: unknown;
}

function recording(respond: (call: Call) => Response | unknown = () => ({ ok: true })) {
  const calls: Call[] = [];
  const bound = {
    baseUrl: "https://api.example.test",
    async fetch(input: string | URL, init?: RequestInit) {
      const call: Call = {
        url: new URL(String(input)),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      };
      calls.push(call);
      const answer = respond(call);
      return answer instanceof Response ? answer : Response.json(answer);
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

async function run<T>(options: { queryFn?: unknown }, pageParam?: unknown): Promise<T> {
  const queryFn = options.queryFn as (context: { signal: AbortSignal; pageParam?: unknown }) => Promise<T>;
  return queryFn({ signal: new AbortController().signal, pageParam });
}

const path = (call: Call) => `${call.method} ${call.url.pathname}${call.url.search}`;

/** A client with a cached entry under every key the invalidation could reach, to read back which went stale. */
function seeded() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const seed = (domain: Parameters<typeof scopedKey>[1], resource: string, filters?: unknown) => {
    const queryKey = scopedKey(scope, domain, resource, filters) as unknown[];
    queryClient.setQueryData(queryKey, { seeded: true });
    return queryKey;
  };
  const keys = {
    summary: seed("asset-library", "summary"),
    mediaAll: seed("asset-library", "media", { kind: "all" }),
    mediaAudio: seed("asset-library", "media", { kind: "audio" }),
    mediaItem: seed("asset-library", "media-item", { id: ID, kind: "visual" }),
    usage: seed("asset-library", "media-usage", { id: ID, kind: "visual" }),
    fontUsage: seed("asset-library", "font-usage", ID),
    brandFonts: seed("brand", "fonts"),
    brandKit: seed("brand", "kit"),
    brandVisuals: seed("brand", "visual-assets"),
    brandAudio: seed("brand", "audio-assets", { kind: "music" }),
    studioEditorAssets: seed("studio", "editor-assets", ID),
    otherWorkspace: (() => {
      const queryKey = scopedKey({ ...scope, workspaceId: "workspace-2" }, "asset-library", "summary") as unknown[];
      queryClient.setQueryData(queryKey, { seeded: true });
      return queryKey;
    })(),
    projects: seed("projects", "list"),
  };
  const stale = (name: keyof typeof keys) => queryClient.getQueryState(keys[name])?.isInvalidated === true;
  return { queryClient, keys, stale };
}

describe("asset library queries", () => {
  test("every key starts with the identity and Workspace, then the asset-library domain", () => {
    const { api } = recording();
    const queries = assetLibraryQueries(api);
    const keys = [
      queries.summary(),
      queries.media(),
      queries.media({ kind: "video" }),
      queries.media({ kind: "video", limit: 12 }),
      queries.mediaItem({ id: ID, kind: "visual" }),
      queries.mediaItem({ id: ID, kind: "audio" }),
      queries.mediaUsage({ id: ID, kind: "visual" }),
      queries.fontUsage(ID),
    ].map((options) => options.queryKey as unknown[]);
    for (const key of keys) expect(key.slice(0, 4)).toEqual(["nf", "user-1", "workspace-1", "asset-library"]);
    expect(new Set(keys.map((key) => JSON.stringify(key))).size).toBe(keys.length);
  });

  test("reads call the intended GET endpoints through the Workspace-bound transport", async () => {
    const { api, calls, scopes } = recording();
    const queries = assetLibraryQueries(api);
    await run(queries.summary());
    await run(queries.media({ kind: "image", limit: 24 }), null);
    await run(queries.mediaItem({ id: ID, kind: "visual" }));
    await run(queries.mediaUsage({ id: ID, kind: "audio" }));
    await run(queries.fontUsage(ID));
    expect(calls.map(path)).toEqual([
      "GET /api/asset-library/summary",
      "GET /api/asset-library/media?kind=image&limit=24",
      `GET /api/asset-library/media/${ID}?kind=visual`,
      `GET /api/asset-library/media/${ID}/usage?kind=audio`,
      `GET /api/asset-library/fonts/${ID}/usage`,
    ]);
    expect(scopes.every((target) => target === scope)).toBe(true);
  });

  test("access URLs are fetched on demand, never as cached queries", async () => {
    const { api, calls } = recording(() => ({ url: "https://signed.test/file", expiresAt: "2026-12-07T10:15:00.000Z" }));
    const queries = assetLibraryQueries(api);
    expect(await queries.mediaAccess({ id: ID, kind: "visual", download: true })).toEqual({
      url: "https://signed.test/file",
      expiresAt: "2026-12-07T10:15:00.000Z",
    });
    await queries.mediaAccess({ id: ID, kind: "audio" });
    await queries.fontAccess(ID);
    expect(calls.map(path)).toEqual([
      `GET /api/asset-library/media/${ID}/access?kind=visual&download=1`,
      `GET /api/asset-library/media/${ID}/access?kind=audio`,
      `GET /api/asset-library/fonts/${ID}/access`,
    ]);
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(queries.mediaAccess).not.toHaveProperty("queryKey");
  });

  test("the media list pages on the cursor until it is null", async () => {
    const pages: Record<string, { items: unknown[]; nextCursor: string | null }> = {
      "": { items: [{ id: "a" }], nextCursor: "cursor-2" },
      "cursor-2": { items: [{ id: "b" }], nextCursor: null },
    };
    const { api, calls } = recording((call) => pages[call.url.searchParams.get("cursor") ?? ""]);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const observer = new InfiniteQueryObserver(queryClient, assetLibraryQueries(api).media({ kind: "audio" }));
    const unsubscribe = observer.subscribe(() => undefined);
    await observer.refetch();
    expect(observer.getCurrentResult().hasNextPage).toBe(true);
    await observer.fetchNextPage();
    const result = observer.getCurrentResult();
    unsubscribe();
    expect(result.data?.pages.flatMap((page) => page.items)).toEqual([{ id: "a" }, { id: "b" }]);
    expect(result.hasNextPage).toBe(false);
    expect(calls.map(path)).toEqual([
      "GET /api/asset-library/media?kind=audio",
      "GET /api/asset-library/media?kind=audio&cursor=cursor-2",
    ]);
  });
});

describe("asset library mutations", () => {
  const offer = { filename: "logo.png", contentType: "image/png", sizeBytes: 10, fingerprint: "a".repeat(64) };

  test("an upload offer posts the body and re-reads only the meter", async () => {
    const { api, calls } = recording(() => ({ status: "upload", uploadId: UPLOAD_ID, uploadUrl: "https://put.test", contentType: "image/png", expiresAt: "x" }));
    const { queryClient, stale } = seeded();
    const answer = await assetLibraryMutations({ ...api, queryClient }).offerUpload(offer);
    expect(answer).toMatchObject({ status: "upload", uploadId: UPLOAD_ID });
    expect(calls.map(path)).toEqual(["POST /api/asset-library/uploads"]);
    expect(calls[0]?.body).toEqual(offer);
    expect(stale("summary")).toBe(true);
    expect(stale("mediaAll")).toBe(false);
    expect(stale("brandFonts")).toBe(false);
  });

  test("a duplicate offer changes nothing", async () => {
    const { api } = recording(() => ({ status: "duplicate", kind: "image", asset: { id: ID } }));
    const { queryClient, stale } = seeded();
    await assetLibraryMutations({ ...api, queryClient }).offerUpload(offer);
    expect(stale("summary")).toBe(false);
  });

  test("complete posts once; a pending job invalidates nothing, a ready one the library", async () => {
    let status = "pending";
    const { api, calls } = recording(() => ({ jobId: "job", kind: "visual", status, result: null, errorCode: null, replayed: false }));
    const pending = seeded();
    const mutations = assetLibraryMutations({ ...api, queryClient: pending.queryClient });
    expect(await mutations.completeUpload(UPLOAD_ID)).toMatchObject({ status: "pending" });
    expect(calls.map(path)).toEqual([`POST /api/asset-library/uploads/${UPLOAD_ID}/complete`]);
    expect(pending.stale("summary")).toBe(false);

    status = "ready";
    const ready = seeded();
    await assetLibraryMutations({ ...api, queryClient: ready.queryClient }).completeUpload(UPLOAD_ID);
    for (const name of ["summary", "mediaAll", "mediaAudio", "mediaItem", "usage", "brandVisuals", "brandAudio"] as const) {
      expect({ name, stale: ready.stale(name) }).toEqual({ name, stale: true });
    }
    expect(ready.stale("brandFonts")).toBe(false);
    expect(ready.stale("otherWorkspace")).toBe(false);
  });

  test("a ready font upload also invalidates the brand font list and the reads that show fonts", async () => {
    const { api } = recording(() => ({ jobId: "job", kind: "font", status: "ready", result: null, errorCode: null, replayed: true }));
    const { queryClient, stale } = seeded();
    await assetLibraryMutations({ ...api, queryClient }).completeUpload(UPLOAD_ID);
    for (const name of ["summary", "brandFonts", "brandKit", "studioEditorAssets"] as const) {
      expect({ name, stale: stale(name) }).toEqual({ name, stale: true });
    }
    expect(stale("projects")).toBe(false);
  });

  test("cancel deletes the upload and re-reads the meter", async () => {
    const { api, calls } = recording(() => new Response(null, { status: 204 }));
    const { queryClient, stale } = seeded();
    await assetLibraryMutations({ ...api, queryClient }).cancelUpload(UPLOAD_ID);
    expect(calls.map(path)).toEqual([`DELETE /api/asset-library/uploads/${UPLOAD_ID}`]);
    expect(stale("summary")).toBe(true);
    expect(stale("mediaAll")).toBe(false);
  });

  test("delete names the table and invalidates every library read of this Workspace only", async () => {
    const { api, calls } = recording(() => new Response(null, { status: 204 }));
    const { queryClient, stale } = seeded();
    await assetLibraryMutations({ ...api, queryClient }).deleteMedia({ id: ID, kind: "audio" });
    expect(calls.map(path)).toEqual([`DELETE /api/asset-library/media/${ID}?kind=audio`]);
    for (const name of ["summary", "mediaAll", "mediaAudio", "mediaItem", "usage", "fontUsage", "brandVisuals", "brandAudio"] as const) {
      expect({ name, stale: stale(name) }).toEqual({ name, stale: true });
    }
    for (const name of ["brandFonts", "brandKit", "otherWorkspace", "projects"] as const) {
      expect({ name, stale: stale(name) }).toEqual({ name, stale: false });
    }
  });

  test("a refused delete surfaces the error and invalidates nothing", async () => {
    const failure = new ApiError({ code: "asset_library_asset_in_use", status: 409, message: "in use" } as never);
    const { api } = recording(() => {
      throw failure;
    });
    const { queryClient, stale } = seeded();
    await expect(assetLibraryMutations({ ...api, queryClient }).deleteMedia({ id: ID, kind: "visual" })).rejects.toBe(failure);
    expect(stale("summary")).toBe(false);
  });

  test("invalidateAssetLibrary is what the upload engine and the font delete call", async () => {
    const { queryClient, stale } = seeded();
    await invalidateAssetLibrary(queryClient, scope, { fonts: true });
    for (const name of ["summary", "mediaAll", "brandFonts", "brandKit"] as const) {
      expect({ name, stale: stale(name) }).toEqual({ name, stale: true });
    }
    expect(stale("otherWorkspace")).toBe(false);
  });
});
