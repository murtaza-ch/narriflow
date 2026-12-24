import { describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/query-core";
import { scopedKey } from "../core";
import { errorResponse, fakeFetch, jsonResponse, USER, WORKSPACE_A } from "../core/test-helpers";
import { EXPORT_ATTACHMENT_MAX_BYTES, createExportsClient, exportCommands, exportQueries, fetchSubtitleFile, invalidateAfterExportChange, invalidateAfterExportDeleted, rendersActive } from "./index";

const PROJECT = "40000000-0000-4000-8000-000000000001";
const CLIP = "40000000-0000-4000-8000-000000000002";
const EXPORT = "40000000-0000-4000-8000-000000000003";
const VARIANT = "40000000-0000-4000-8000-000000000004";
const BASE = "https://api.example.test/api";
const scope = { userId: USER, workspaceId: WORKSPACE_A };

function clientWith(...handlers: Parameters<typeof fakeFetch>) {
  const recorded = fakeFetch(...handlers);
  const client = createExportsClient({
    baseUrl: "https://api.example.test",
    fetch: (input, init) => recorded.fetch(input as string, init),
  });
  return { client, calls: recorded.calls };
}

describe("exports reads", () => {
  test("the Workspace list sends its filters as the query and keys by them", async () => {
    const { client, calls } = clientWith(() => jsonResponse({ items: [], nextCursor: null }));
    const filters = { status: "failed", q: "launch", ratio: "ratio_9_16", cursor: "abc" } as const;
    const options = exportQueries.workspaceList(client, scope, filters);
    const controller = new AbortController();
    await options.queryFn?.({ signal: controller.signal } as never);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/api/workspace/exports");
    expect(Object.fromEntries(url.searchParams)).toEqual({ status: "failed", q: "launch", ratio: "ratio_9_16", cursor: "abc" });
    expect(calls[0]?.init.signal).toBeDefined();
    expect(options.queryKey).toEqual(scopedKey(scope, "exports", "workspace-list", filters));
    expect(options.queryKey).not.toEqual(exportQueries.workspaceList(client, scope, {}).queryKey);
  });

  test("the Workspace list never polls: Workspace progress re-reads it", () => {
    const { client } = clientWith(() => jsonResponse({}));
    expect(exportQueries.workspaceList(client, scope)).not.toHaveProperty("refetchInterval");
  });

  test("render states read every status for the Project and never poll: progress events and clip notices re-read them", async () => {
    const { client, calls } = clientWith(() => jsonResponse({ exports: [] }));
    const options = exportQueries.renderStates(client, scope, PROJECT);
    await options.queryFn?.({ signal: new AbortController().signal } as never);
    expect(calls[0]?.url).toBe(`${BASE}/projects/${PROJECT}/exports/render-states`);
    expect(options.queryKey).toEqual(scopedKey(scope, "exports", "render-states", PROJECT));
    expect(options).not.toHaveProperty("refetchInterval");
    const states = (...statuses: string[]) => ({ exports: statuses.map((status) => ({ status })) });
    expect(rendersActive(states("ready", "rendering"))).toBe(true);
    expect(rendersActive(states("queued"))).toBe(true);
    expect(rendersActive(states("ready", "failed"))).toBe(false);
    expect(rendersActive(undefined)).toBe(false);
  });

  test("the detail read carries the workflow cursor", async () => {
    const { client, calls } = clientWith(() => jsonResponse({ id: EXPORT, lastSeq: 12 }));
    const detail = await exportQueries.detail(client, scope, PROJECT, CLIP, EXPORT).queryFn?.({ signal: new AbortController().signal } as never);
    expect(detail).toMatchObject({ lastSeq: 12 });
    expect(calls[0]?.url).toBe(`${BASE}/projects/${PROJECT}/clips/${CLIP}/exports/${EXPORT}`);
  });
});

describe("download grants", () => {
  test("a Workspace grant asks for one variant and returns the expiring URL", async () => {
    const grant = { exportId: EXPORT, variantId: VARIANT, fileName: "a.mp4", sizeBytes: 1, downloadUrl: "https://files.example/a?sig=1", expiresAt: "2026-10-29T00:15:00.000Z" };
    const { client, calls } = clientWith(() => jsonResponse(grant));
    expect(await exportCommands.workspaceDownloadGrant(client, EXPORT, VARIANT)).toEqual(grant);
    expect(calls[0]?.url).toBe(`${BASE}/workspace/exports/${EXPORT}/download?variant=${VARIANT}`);
    expect(calls[0]?.init.method).toBe("GET");
  });

  test("a bundle grant is JSON and the grant call is never cached by a query", async () => {
    const { client, calls } = clientWith(() => jsonResponse({ downloadUrl: "https://files.example/b.zip?sig=2" }));
    expect(await exportCommands.bundleDownloadGrant(client, PROJECT, "bundle-1")).toEqual({ downloadUrl: "https://files.example/b.zip?sig=2" });
    expect(calls[0]?.url).toBe(`${BASE}/projects/${PROJECT}/export-bundles/bundle-1/download`);
    expect("downloadGrant" in exportQueries).toBe(false);
  });
});

describe("editor packages", () => {
  const path = `${BASE}/projects/${PROJECT}/clips/${CLIP}/exports/${EXPORT}/editor-package`;

  test("creating posts the asked format and unwraps the package", async () => {
    const view = { id: PROJECT, variantId: VARIANT, aspectRatio: "9:16", status: "preparing", progress: 0, sizeBytes: null, expiresAt: null, failure: null };
    const { client, calls } = clientWith(() => jsonResponse({ package: view }, { status: 202 }));
    expect(await exportCommands.createEditorPackage(client, PROJECT, CLIP, EXPORT, VARIANT)).toEqual(view as never);
    expect(calls[0]?.url).toBe(path);
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ variantId: VARIANT });
    await exportCommands.createEditorPackage(client, PROJECT, CLIP, EXPORT);
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({});
  });

  test("a download is a fresh grant from a POST", async () => {
    const grant = { downloadUrl: "https://files.example/p.zip?sig=3", fileName: "clip-editor-package.zip", linkExpiresAt: "2026-12-23T11:00:00.000Z", packageExpiresAt: "2026-12-24T10:00:00.000Z" };
    const { client, calls } = clientWith(() => jsonResponse(grant));
    expect(await exportCommands.editorPackageDownload(client, PROJECT, CLIP, EXPORT, VARIANT)).toEqual(grant);
    expect(calls[0]?.url).toBe(`${path}/download`);
    expect(calls[0]?.init.method).toBe("POST");
  });
});

describe("commands", () => {
  test("a Workspace retry posts to the Workspace route", async () => {
    const { client, calls } = clientWith(() => jsonResponse({ id: EXPORT }, { status: 202 }));
    await exportCommands.retryWorkspaceExport(client, EXPORT);
    expect(calls[0]?.url).toBe(`${BASE}/workspace/exports/${EXPORT}/retry`);
    expect(calls[0]?.init.method).toBe("POST");
  });

  test("a delete names only the export", async () => {
    const { client, calls } = clientWith(() => jsonResponse({ ok: true }));
    await exportCommands.remove(client, EXPORT);
    expect(calls[0]?.url).toBe(`${BASE}/workspace/exports/${EXPORT}`);
    expect(calls[0]?.init.method).toBe("DELETE");
  });

  test("a deleted export refreshes what listed it, never its own read", async () => {
    const queryClient = new QueryClient();
    const own = scopedKey(scope, "exports", "detail", { id: PROJECT, clipId: CLIP, exportId: EXPORT });
    const others = [
      scopedKey(scope, "exports", "workspace-list", {}),
      scopedKey(scope, "exports", "render-states", PROJECT),
      scopedKey(scope, "exports", "detail", { id: PROJECT, clipId: CLIP, exportId: VARIANT }),
      scopedKey(scope, "projects", "detail", PROJECT),
    ];
    for (const key of [own, ...others]) queryClient.setQueryData(key as unknown[], 1);
    await invalidateAfterExportDeleted(queryClient, scope, PROJECT, EXPORT);
    const stale = (key: unknown) => queryClient.getQueryState(key as unknown[])?.isInvalidated;
    expect([stale(own), ...others.map(stale)]).toEqual([false, true, true, true, true]);
  });

  test("starting an export and a bundle send the intent's Idempotency-Key", async () => {
    const { client, calls } = clientWith(() => jsonResponse({}, { status: 202 }));
    await exportCommands.create(client, PROJECT, CLIP, { expectedRevision: 2 }, "intent-1");
    expect(calls[0]?.headers.get("idempotency-key")).toBe("intent-1");
    expect(calls[0]?.url).toBe(`${BASE}/projects/${PROJECT}/clips/${CLIP}/exports`);
    await exportCommands.retryBundle(client, PROJECT, "bundle-1", "intent-2");
    expect(calls[1]?.headers.get("idempotency-key")).toBe("intent-2");
  });

  test("a change invalidates the export reads, the Project and credits", async () => {
    const queryClient = new QueryClient();
    const keys = [
      scopedKey(scope, "exports", "workspace-list", {}),
      scopedKey(scope, "workspace", "usage"),
      scopedKey(scope, "workspace", "bootstrap"),
      scopedKey(scope, "projects", "detail", PROJECT),
      scopedKey(scope, "brand", "list"),
    ];
    for (const key of keys) queryClient.setQueryData(key as unknown[], 1);
    await invalidateAfterExportChange(queryClient, scope, PROJECT);
    const stale = keys.map((key) => queryClient.getQueryState(key as unknown[])?.isInvalidated);
    expect(stale).toEqual([true, true, true, true, false]);
  });
});

describe("attachments", () => {
  test("subtitles keep their text, type and name", async () => {
    const { client, calls } = clientWith(
      () =>
        new Response("1\n00:00:00,000 --> 00:00:01,000\nHi\n", {
          headers: { "Content-Type": "application/x-subrip; charset=utf-8", "Content-Disposition": 'attachment; filename="clip.srt"' },
        }),
    );
    const file = await fetchSubtitleFile(client, PROJECT, CLIP, EXPORT, "srt");
    expect(calls[0]?.url).toBe(`${BASE}/projects/${PROJECT}/clips/${CLIP}/exports/${EXPORT}/subtitles/srt`);
    expect(file).toMatchObject({ fileName: "clip.srt", contentType: "application/x-subrip; charset=utf-8" });
    expect(await file.blob.text()).toContain("Hi");
  });

  test("a refusal throws its typed error instead of becoming a file", async () => {
    const { client } = clientWith(() => errorResponse(402, "plan_feature_required"));
    await expect(fetchSubtitleFile(client, PROJECT, CLIP, EXPORT, "srt")).rejects.toMatchObject({ code: "plan_feature_required", status: 402 });
  });

  test("an oversized body is refused, so media is never inflated into memory", async () => {
    const { client } = clientWith(
      () => new Response("x", { headers: { "Content-Length": String(EXPORT_ATTACHMENT_MAX_BYTES + 1) } }),
    );
    await expect(fetchSubtitleFile(client, PROJECT, CLIP, EXPORT, "vtt")).rejects.toBeInstanceOf(RangeError);
  });

  test("a body without a trustworthy length stops being read once it crosses the bound", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let pulled = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(chunk);
        if (pulled >= 40) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    const { client } = clientWith(() => new Response(stream, { headers: { "Content-Disposition": 'attachment; filename="t.srt"' } }));
    await expect(fetchSubtitleFile(client, PROJECT, CLIP, EXPORT, "srt")).rejects.toBeInstanceOf(RangeError);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(EXPORT_ATTACHMENT_MAX_BYTES / chunk.byteLength + 4);
  });

  test("a body within the bound keeps its type and name", async () => {
    const { client } = clientWith(
      () =>
        new Response(new Blob(["a", "b"]).stream(), {
          headers: { "Content-Type": "text/vtt", "Content-Disposition": 'attachment; filename="t.vtt"' },
        }),
    );
    const file = await fetchSubtitleFile(client, PROJECT, CLIP, EXPORT, "srt");
    expect(file).toMatchObject({ fileName: "t.vtt", contentType: "text/vtt" });
    expect(await file.blob.text()).toBe("ab");
    expect(file.blob.type).toBe("text/vtt");
  });
});
