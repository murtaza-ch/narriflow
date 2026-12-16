import { describe, expect, jest, test } from "bun:test";
import { ApiError, apiErrorFromResponse } from "@narriflow/api-client/core";
import {
  createUploadSessionBrowserAdapter as createAdapterWithControls,
  type UploadSessionBrowserAdapter,
  type UploadSessionBrowserAdapterDependencies,
  type UploadSessionControls,
  type UploadSessionBrowserSnapshot,
  type UploadSessionBrowserStartInput,
  uploadRetryDelayMs,
} from "./upload-session-browser";
import {
  clearUploadResume,
  createPendingUploadResume,
  createUploadFileFingerprint,
  loadUploadResume,
  parseStoredUploadResumes,
  savedUploadSetup,
  saveUploadResume,
  UPLOAD_ACTIVE_WINDOW_MS,
  UPLOAD_RESUME_STORAGE_KEY,
  UPLOAD_RESUME_VERSION,
  type UploadResumeRecord,
  type UploadResumeStorage,
} from "./upload-resume";

function memoryStorage(): UploadResumeStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

/**
 * The five commands over a fake server that speaks HTTP, the way the API client's ingest
 * actions do: a 2xx body resolves, any other status rejects with the `ApiError` its error
 * envelope describes. The same `fetcher` also plays presigned storage for the byte PUTs.
 */
function controlsFromFetcher(fetcher: typeof fetch): UploadSessionControls {
  const command = (action: string) => async (input: unknown, signal?: AbortSignal) => {
    const response = await fetcher(`/api/upload-sessions/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal,
    });
    if (!response.ok) throw await apiErrorFromResponse(response);
    return (await response.json().catch(() => null)) as unknown;
  };
  return {
    open: command("open"),
    status: command("status"),
    grants: command("grants"),
    finalize: command("finalize"),
    discard: command("discard"),
  };
}

type LegacyAdapterDependencies = Omit<UploadSessionBrowserAdapterDependencies, "controls"> & {
  fetcher: typeof fetch;
};

function createUploadSessionBrowserAdapter(dependencies: LegacyAdapterDependencies): UploadSessionBrowserAdapter {
  return createAdapterWithControls({ ...dependencies, controls: controlsFromFetcher(dependencies.fetcher) });
}

type AdapterTransferTestInput = UploadSessionBrowserStartInput &
  Pick<
    UploadSessionBrowserAdapterDependencies,
    | "fetcher"
    | "createClientKey"
    | "waitBeforeRetry"
    | "now"
    | "progressClock"
    | "random"
    | "uploadTransport"
  > & {
    storage?: UploadResumeStorage | null;
    signal?: AbortSignal;
    onProgress?: (progress: {
      stage: "prepare" | "upload" | "finalize";
      percent: number;
      transferredBytes: number;
      totalBytes: number;
      bytesPerSecond?: number;
      etaSeconds?: number | null;
    }) => void;
  };

async function runAdapterTransfer(input: AdapterTransferTestInput) {
  const storage = input.storage ?? null;
  const navigations: string[] = [];
  let reconciliationOutcome: Record<string, unknown> | null = null;
  const fetcher: typeof fetch | undefined = input.fetcher
    ? async (request, init) => {
        const response = await input.fetcher!(request, init);
        if (String(request) === "/api/upload-sessions/finalize") {
          const payload = await response.clone().json().catch(() => null);
          if (
            payload &&
            typeof payload === "object" &&
            "outcome" in payload &&
            payload.outcome === "reconciling"
          ) {
            reconciliationOutcome = payload as Record<string, unknown>;
          }
        }
        return response;
      }
    : undefined;
  const adapter = createUploadSessionBrowserAdapter({
    storage,
    fetcher,
    createClientKey: input.createClientKey,
    waitBeforeRetry: input.waitBeforeRetry,
    waitBeforePoll: async () => {
      if (reconciliationOutcome) {
        throw new Error("test harness stops after accepted reconciliation");
      }
    },
    now: input.now,
    progressClock: input.progressClock,
    random: input.random,
    uploadTransport: input.uploadTransport,
    navigate: (projectId) => navigations.push(projectId),
  });
  const reportProgress = (snapshot: UploadSessionBrowserSnapshot) => {
    if (!input.onProgress) return;
    const stage =
      snapshot.phase === "preparing"
        ? "prepare"
        : snapshot.phase === "uploading" || snapshot.phase === "paused"
          ? "upload"
          : "finalize";
    input.onProgress({
      stage,
      percent: snapshot.progressPercent,
      transferredBytes: snapshot.transferredBytes,
      totalBytes: snapshot.totalBytes,
      ...(snapshot.bytesPerSecond
        ? { bytesPerSecond: snapshot.bytesPerSecond }
        : {}),
      etaSeconds: snapshot.etaSeconds,
    });
  };
  const unsubscribe = adapter.subscribe(() => reportProgress(adapter.snapshot()));
  const abort = () => adapter.dispose();
  input.signal?.addEventListener("abort", abort, { once: true });
  await adapter.start({
    file: input.file,
    title: input.title,
    brandTemplateId: input.brandTemplateId,
    generationContext: input.generationContext,
  });
  unsubscribe();
  input.signal?.removeEventListener("abort", abort);
  if (input.signal?.aborted) {
    throw new DOMException("Upload paused", "AbortError");
  }
  if (reconciliationOutcome) {
    const saved = storage?.getItem(UPLOAD_RESUME_STORAGE_KEY);
    const projectId = saved
      ? parseStoredUploadResumes(saved)[0]?.projectId ?? undefined
      : undefined;
    return { ...reconciliationOutcome, projectId };
  }
  if (navigations[0]) return { projectId: navigations[0] };
  throw new Error(adapter.snapshot().message);
}

const runUploadSessionTransfer = runAdapterTransfer;

describe("Upload Session browser adapter", () => {
  test("uses bounded exponential retry delays with full jitter bands", () => {
    expect(uploadRetryDelayMs(1, () => 0)).toBe(250);
    expect(uploadRetryDelayMs(1, () => 1)).toBe(750);
    expect(uploadRetryDelayMs(2, () => 0)).toBe(500);
    expect(uploadRetryDelayMs(2, () => 1)).toBe(1_500);
  });

  test("persists intent before open and sends a small file through one typed PUT", async () => {
    const storage = memoryStorage();
    const requests: Array<{ url: string; method: string; contentType: string | null }> = [];
    const source = new File([new Uint8Array([1, 2, 3, 4])], "short.wav", {
      type: "audio/wav",
      lastModified: 42,
    });
    const fetcher: typeof fetch = async (request, init) => {
      const url = String(request);
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      requests.push({ url, method, contentType: headers.get("Content-Type") });
      if (url === "/api/upload-sessions/open") {
        const saved = storage.values.get(UPLOAD_RESUME_STORAGE_KEY);
        expect(saved).toBeDefined();
        expect(parseStoredUploadResumes(saved!)).toMatchObject([{
          sessionId: null,
          projectId: null,
        }]);
        return Response.json({
          outcome: "uploading",
          sessionId: "11111111-1111-4111-8111-111111111111",
          projectId: "22222222-2222-4222-8222-222222222222",
          expiresAt: "2026-08-28T00:00:00.000Z",
          transfer: {
            kind: "single",
            contentType: "audio/wav",
            grant: {
              url: "https://upload.invalid/single",
              contentType: "audio/wav",
            },
          },
        });
      }
      if (url === "https://upload.invalid/single") {
        expect(init?.body).toBe(source);
        return new Response(null, { status: 200 });
      }
      if (url === "/api/upload-sessions/finalize") {
        expect(JSON.parse(String(init?.body))).toEqual({
          sessionId: "11111111-1111-4111-8111-111111111111",
          parts: [],
        });
        return Response.json({
          outcome: "queued_for_ingest",
          sessionId: "11111111-1111-4111-8111-111111111111",
          projectId: "22222222-2222-4222-8222-222222222222",
          queuedJobId: "33333333-3333-4333-8333-333333333333",
        });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    };

    const result = await runUploadSessionTransfer({
      file: source,
      title: "Short audio",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
      storage,
      fetcher,
      createClientKey: () => "44444444-4444-4444-8444-444444444444",
    });

    expect(result).toEqual({
      projectId: "22222222-2222-4222-8222-222222222222",
    });
    expect(requests).toEqual([
      {
        url: "/api/upload-sessions/open",
        method: "POST",
        contentType: "application/json",
      },
      {
        url: "https://upload.invalid/single",
        method: "PUT",
        contentType: "audio/wav",
      },
      {
        url: "/api/upload-sessions/finalize",
        method: "POST",
        contentType: "application/json",
      },
    ]);
    expect(storage.values.has(UPLOAD_RESUME_STORAGE_KEY)).toBe(false);
  });

  test("slices multipart bytes from the server plan and finalizes opaque-free parts", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1, 2, 3, 4, 5, 6, 7])], "large.mp4", {
      type: "video/mp4",
      lastModified: 77,
    });
    const uploadedSizes: number[] = [];
    const fetcher: typeof fetch = async (request, init) => {
      const url = String(request);
      if (url === "/api/upload-sessions/open") {
        return Response.json({
          outcome: "uploading",
          sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          transfer: {
            kind: "multipart",
            partSizeBytes: 4,
            partCount: 2,
            concurrency: 2,
            grantExpiresAt: "2099-08-27T00:15:00.000Z",
            grants: [
              { partNumber: 1, url: "https://upload.invalid/part/1" },
              { partNumber: 2, url: "https://upload.invalid/part/2" },
            ],
            completedParts: [],
          },
        });
      }
      if (url.startsWith("https://upload.invalid/part/")) {
        const body = init?.body;
        if (!(body instanceof Blob)) throw new Error("expected Blob part");
        uploadedSizes.push(body.size);
        return new Response(null, {
          status: 200,
          headers: { ETag: `"etag-${url.at(-1)}"` },
        });
      }
      if (url === "/api/upload-sessions/finalize") {
        expect(JSON.parse(String(init?.body))).toEqual({
          sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          parts: [
            { partNumber: 1, etag: "etag-1" },
            { partNumber: 2, etag: "etag-2" },
          ],
        });
        return Response.json({
          outcome: "queued_for_ingest",
          sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          queuedJobId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    await runUploadSessionTransfer({
      file: source,
      title: "Large source",
      brandTemplateId: null,
      generationContext: { languageCode: "auto", contentPack: {} },
      storage,
      fetcher,
      createClientKey: () => "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    });

    expect(uploadedSizes.sort((left, right) => right - left)).toEqual([4, 3]);
  });

  test("requests multipart grants in windows until every planned byte is stored", async () => {
    const source = new File(
      [new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])],
      "windowed.mp4",
      { type: "video/mp4", lastModified: 78 },
    );
    const requestedWindows: number[][] = [];
    const uploadedParts: number[] = [];
    const fetcher: typeof fetch = async (request, init) => {
      const url = String(request);
      if (url === "/api/upload-sessions/open") {
        return Response.json({
          outcome: "uploading",
          sessionId: "abababab-abab-4bab-8bab-abababababab",
          projectId: "bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbcbc",
          transfer: {
            kind: "multipart",
            partSizeBytes: 2,
            partCount: 5,
            concurrency: 2,
            grantExpiresAt: "2099-08-27T00:15:00.000Z",
            grants: [
              { partNumber: 1, url: "https://upload.invalid/part/1" },
              { partNumber: 2, url: "https://upload.invalid/part/2" },
            ],
            completedParts: [],
          },
        });
      }
      if (url === "/api/upload-sessions/grants") {
        const partNumbers = JSON.parse(String(init?.body)).partNumbers as number[];
        requestedWindows.push(partNumbers);
        return Response.json({
          outcome: "granted",
          sessionId: "abababab-abab-4bab-8bab-abababababab",
          expiresAt: "2099-08-27T00:15:00.000Z",
          grants: partNumbers.map((partNumber) => ({
            partNumber,
            url: `https://upload.invalid/part/${partNumber}`,
          })),
        });
      }
      if (url.startsWith("https://upload.invalid/part/")) {
        const partNumber = Number(url.slice(url.lastIndexOf("/") + 1));
        uploadedParts.push(partNumber);
        return new Response(null, {
          status: 200,
          headers: { ETag: `"etag-${partNumber}"` },
        });
      }
      if (url === "/api/upload-sessions/finalize") {
        return Response.json({
          outcome: "queued_for_ingest",
          sessionId: "abababab-abab-4bab-8bab-abababababab",
          projectId: "bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbcbc",
          queuedJobId: "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd",
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    await runUploadSessionTransfer({
      file: source,
      title: "Windowed source",
      brandTemplateId: null,
      generationContext: { languageCode: "auto", contentPack: {} },
      storage: null,
      fetcher,
      createClientKey: () => "dededede-dede-4ede-8ede-dededededede",
    });

    expect(requestedWindows).toEqual([[3, 4, 5]]);
    expect(uploadedParts.sort((left, right) => left - right)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  test("never exceeds the server-declared multipart concurrency", async () => {
    const source = new File([new Uint8Array(8)], "bounded.mp4", {
      type: "video/mp4",
      lastModified: 781,
    });
    let active = 0;
    let maximumActive = 0;
    const fetcher: typeof fetch = async (request) => {
      const url = String(request);
      if (url === "/api/upload-sessions/open") {
        return Response.json({
          outcome: "uploading",
          sessionId: "abababab-abab-4bab-8bab-abababababac",
          projectId: "bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbccd",
          transfer: {
            kind: "multipart",
            partSizeBytes: 1,
            partCount: 8,
            concurrency: 4,
            grantExpiresAt: "2099-08-27T00:15:00.000Z",
            grants: Array.from({ length: 8 }, (_, index) => ({
              partNumber: index + 1,
              url: `https://upload.invalid/bounded/${index + 1}`,
            })),
            completedParts: [],
          },
        });
      }
      if (url === "/api/upload-sessions/finalize") {
        return Response.json({
          outcome: "queued_for_ingest",
          sessionId: "abababab-abab-4bab-8bab-abababababac",
          projectId: "bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbccd",
          queuedJobId: "cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdce",
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    await runUploadSessionTransfer({
      file: source,
      title: "Bounded source",
      brandTemplateId: null,
      generationContext: { languageCode: "auto", contentPack: {} },
      storage: null,
      fetcher,
      uploadTransport: async ({ url }) => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await new Promise((resolve) => setTimeout(resolve, 2));
        active -= 1;
        return { etag: `etag-${url.slice(url.lastIndexOf("/") + 1)}` };
      },
      createClientKey: () => "dededede-dede-4ede-8ede-dedededededf",
    });

    expect(maximumActive).toBe(4);
  });

  test("reports resumed and active multipart bytes before requests settle", async () => {
    const source = new File(
      [new Uint8Array([1, 2, 3, 4, 5, 6, 7])],
      "progress.mp4",
      { type: "video/mp4", lastModified: 79 },
    );
    const transferred: number[] = [];
    const throughput: Array<{ bytesPerSecond: number; etaSeconds: number | null }> = [];
    let clock = 0;
    const fetcher: typeof fetch = async (request) => {
      const url = String(request);
      if (url === "/api/upload-sessions/open") {
        return Response.json({
          outcome: "uploading",
          sessionId: "acacacac-acac-4cac-8cac-acacacacacac",
          projectId: "bdbdbdbd-bdbd-4dbd-8dbd-bdbdbdbdbdbd",
          transfer: {
            kind: "multipart",
            partSizeBytes: 3,
            partCount: 3,
            concurrency: 2,
            grantExpiresAt: "2099-08-27T00:15:00.000Z",
            grants: [
              { partNumber: 2, url: "https://upload.invalid/part/2" },
              { partNumber: 3, url: "https://upload.invalid/part/3" },
            ],
            completedParts: [{ partNumber: 1, etag: "etag-1" }],
          },
        });
      }
      if (url === "/api/upload-sessions/finalize") {
        return Response.json({
          outcome: "queued_for_ingest",
          sessionId: "acacacac-acac-4cac-8cac-acacacacacac",
          projectId: "bdbdbdbd-bdbd-4dbd-8dbd-bdbdbdbdbdbd",
          queuedJobId: "cececece-cece-4ece-8ece-cececececece",
        });
      }
      throw new Error(`Unexpected fetch request: ${url}`);
    };

    await runUploadSessionTransfer({
      file: source,
      title: "Progress source",
      brandTemplateId: null,
      generationContext: { languageCode: "auto", contentPack: {} },
      storage: null,
      fetcher,
      uploadTransport: async ({ body, onProgress, url }) => {
        onProgress(body.size);
        return { etag: `etag-${url.at(-1)}` };
      },
      onProgress: (progress) => {
        if (progress.stage === "upload") {
          transferred.push(progress.transferredBytes);
          if (progress.bytesPerSecond) {
            throughput.push({
              bytesPerSecond: progress.bytesPerSecond,
              etaSeconds: progress.etaSeconds ?? null,
            });
          }
        }
      },
      progressClock: () => {
        clock += 1_000;
        return clock;
      },
      createClientKey: () => "dfdfdfdf-dfdf-4fdf-8fdf-dfdfdfdfdfdf",
    });

    expect(transferred[0]).toBe(3);
    expect(transferred).toContain(6);
    expect(transferred.at(-1)).toBe(7);
    expect(throughput.length).toBeGreaterThan(0);
    expect(throughput.every((sample) => sample.bytesPerSecond > 0)).toBe(true);
    expect(throughput.at(-1)?.etaSeconds).toBe(0);
  });

  test("keeps the resume record and returns Verifying after an ambiguous finalize", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1, 2, 3])], "verify.mp4", {
      type: "video/mp4",
      lastModified: 80,
    });
    const fetcher: typeof fetch = async (request) => {
      const url = String(request);
      if (url === "/api/upload-sessions/open") {
        return Response.json({
          outcome: "uploading",
          sessionId: "adadadad-adad-4dad-8dad-adadadadadad",
          projectId: "bebebebe-bebe-4ebe-8ebe-bebebebebebe",
          transfer: {
            kind: "single",
            contentType: "video/mp4",
            grant: {
              url: "https://upload.invalid/verify",
              contentType: "video/mp4",
            },
          },
        });
      }
      if (url === "https://upload.invalid/verify") {
        return new Response(null, { status: 200 });
      }
      if (url === "/api/upload-sessions/finalize") {
        return Response.json(
          {
            outcome: "reconciling",
            sessionId: "adadadad-adad-4dad-8dad-adadadadadad",
            retryAfterSeconds: 5,
          },
          { status: 202, headers: { "Retry-After": "5" } },
        );
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const result = await runUploadSessionTransfer({
      file: source,
      title: "Verify source",
      brandTemplateId: null,
      generationContext: { languageCode: "auto", contentPack: {} },
      storage,
      fetcher,
      createClientKey: () => "efefefef-efef-4fef-8fef-efefefefefef",
    });

    expect(result).toEqual({
      outcome: "reconciling",
      projectId: "bebebebe-bebe-4ebe-8ebe-bebebebebebe",
      sessionId: "adadadad-adad-4dad-8dad-adadadadadad",
      retryAfterSeconds: 5,
    });
    expect(storage.values.has(UPLOAD_RESUME_STORAGE_KEY)).toBe(true);
  });

  test("refreshes a multipart grant window before near-expiry URLs are used", async () => {
    const source = new File([new Uint8Array([1, 2, 3])], "expiring.mp4", {
      type: "video/mp4",
      lastModified: 81,
    });
    const requests: string[] = [];
    const fetcher: typeof fetch = async (request, init) => {
      const url = String(request);
      requests.push(url);
      if (url === "/api/upload-sessions/open") {
        return Response.json({
          outcome: "uploading",
          sessionId: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae",
          projectId: "bfbfbfbf-bfbf-4fbf-8fbf-bfbfbfbfbfbf",
          transfer: {
            kind: "multipart",
            partSizeBytes: 3,
            partCount: 1,
            concurrency: 1,
            grantExpiresAt: "2026-08-27T00:00:30.000Z",
            grants: [
              { partNumber: 1, url: "https://upload.invalid/part/old-1" },
            ],
            completedParts: [],
          },
        });
      }
      if (url === "/api/upload-sessions/grants") {
        expect(JSON.parse(String(init?.body))).toEqual({
          sessionId: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae",
          partNumbers: [1],
        });
        return Response.json({
          outcome: "granted",
          sessionId: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae",
          expiresAt: "2026-08-27T00:15:00.000Z",
          grants: [
            { partNumber: 1, url: "https://upload.invalid/part/fresh-1" },
          ],
        });
      }
      if (url === "https://upload.invalid/part/fresh-1") {
        return new Response(null, { status: 200, headers: { ETag: "etag-1" } });
      }
      if (url === "/api/upload-sessions/finalize") {
        return Response.json({
          outcome: "queued_for_ingest",
          sessionId: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeae",
          projectId: "bfbfbfbf-bfbf-4fbf-8fbf-bfbfbfbfbfbf",
          queuedJobId: "cfcfcfcf-cfcf-4fcf-8fcf-cfcfcfcfcfcf",
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    await runUploadSessionTransfer({
      file: source,
      title: "Expiring grant",
      brandTemplateId: null,
      generationContext: { languageCode: "auto", contentPack: {} },
      storage: null,
      fetcher,
      now: () => Date.parse("2026-08-27T00:00:00.000Z"),
      createClientKey: () => "f0f0f0f0-f0f0-40f0-80f0-f0f0f0f0f0f0",
    });

    expect(requests).not.toContain("https://upload.invalid/part/old-1");
    expect(requests).toContain("https://upload.invalid/part/fresh-1");
  });

  test("refreshes a grant that expires while an earlier part is still uploading", async () => {
    const source = new File([new Uint8Array([1, 2])], "slow-window.mp4", {
      type: "video/mp4",
      lastModified: 811,
    });
    let now = Date.parse("2026-08-27T00:00:00.000Z");
    const uploadedUrls: string[] = [];
    const refreshedParts: number[][] = [];
    const fetcher: typeof fetch = async (request, init) => {
      const url = String(request);
      if (url === "/api/upload-sessions/open") {
        return Response.json({
          outcome: "uploading",
          sessionId: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeaf",
          projectId: "bfbfbfbf-bfbf-4fbf-8fbf-bfbfbfbfbfc0",
          transfer: {
            kind: "multipart",
            partSizeBytes: 1,
            partCount: 2,
            concurrency: 1,
            grantExpiresAt: "2026-08-27T00:02:00.000Z",
            grants: [
              { partNumber: 1, url: "https://upload.invalid/slow/old-1" },
              { partNumber: 2, url: "https://upload.invalid/slow/old-2" },
            ],
            completedParts: [],
          },
        });
      }
      if (url === "/api/upload-sessions/grants") {
        const partNumbers = JSON.parse(String(init?.body)).partNumbers as number[];
        refreshedParts.push(partNumbers);
        return Response.json({
          outcome: "granted",
          sessionId: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeaf",
          expiresAt: "2026-08-27T00:17:00.000Z",
          grants: partNumbers.map((partNumber) => ({
            partNumber,
            url: `https://upload.invalid/slow/fresh-${partNumber}`,
          })),
        });
      }
      if (url === "/api/upload-sessions/finalize") {
        return Response.json({
          outcome: "queued_for_ingest",
          sessionId: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeaf",
          projectId: "bfbfbfbf-bfbf-4fbf-8fbf-bfbfbfbfbfc0",
          queuedJobId: "cfcfcfcf-cfcf-4fcf-8fcf-cfcfcfcfcfd0",
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    await runUploadSessionTransfer({
      file: source,
      title: "Slow window",
      brandTemplateId: null,
      generationContext: { languageCode: "auto", contentPack: {} },
      storage: null,
      fetcher,
      now: () => now,
      uploadTransport: async ({ url }) => {
        uploadedUrls.push(url);
        if (url.endsWith("old-1")) {
          now = Date.parse("2026-08-27T00:01:10.000Z");
        }
        return { etag: `etag-${uploadedUrls.length}` };
      },
      createClientKey: () => "f0f0f0f0-f0f0-40f0-80f0-f0f0f0f0f0f1",
    });

    expect(uploadedUrls).toEqual([
      "https://upload.invalid/slow/old-1",
      "https://upload.invalid/slow/fresh-2",
    ]);
    expect(refreshedParts).toEqual([[2]]);
  });

  test("keeps expiry attached to each URL when concurrent workers refresh", async () => {
    const source = new File([new Uint8Array([1, 2, 3])], "concurrent-expiry.mp4", {
      type: "video/mp4",
      lastModified: 813,
    });
    let now = Date.parse("2026-08-27T00:00:00.000Z");
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const uploadedUrls: string[] = [];
    const refreshedParts: number[][] = [];
    const fetcher: typeof fetch = async (request, init) => {
      const url = String(request);
      if (url === "/api/upload-sessions/open") {
        return Response.json({
          outcome: "uploading",
          sessionId: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeb0",
          projectId: "bfbfbfbf-bfbf-4fbf-8fbf-bfbfbfbfbfc1",
          transfer: {
            kind: "multipart",
            partSizeBytes: 1,
            partCount: 3,
            concurrency: 2,
            grantExpiresAt: "2026-08-27T00:02:00.000Z",
            grants: [1, 2, 3].map((partNumber) => ({
              partNumber,
              url: `https://upload.invalid/concurrent/old-${partNumber}`,
            })),
            completedParts: [],
          },
        });
      }
      if (url === "/api/upload-sessions/grants") {
        const partNumbers = JSON.parse(String(init?.body)).partNumbers as number[];
        refreshedParts.push(partNumbers);
        return Response.json({
          outcome: "granted",
          sessionId: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeb0",
          expiresAt: "2026-08-27T00:17:00.000Z",
          grants: partNumbers.map((partNumber) => ({
            partNumber,
            url: `https://upload.invalid/concurrent/fresh-${partNumber}`,
          })),
        });
      }
      if (url === "/api/upload-sessions/finalize") {
        return Response.json({
          outcome: "queued_for_ingest",
          sessionId: "aeaeaeae-aeae-4eae-8eae-aeaeaeaeaeb0",
          projectId: "bfbfbfbf-bfbf-4fbf-8fbf-bfbfbfbfbfc1",
          queuedJobId: "cfcfcfcf-cfcf-4fcf-8fcf-cfcfcfcfcfd1",
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    let failedSecond = false;

    await runUploadSessionTransfer({
      file: source,
      title: "Concurrent expiry",
      brandTemplateId: null,
      generationContext: { languageCode: "auto", contentPack: {} },
      storage: null,
      fetcher,
      now: () => now,
      uploadTransport: async ({ url }) => {
        uploadedUrls.push(url);
        if (url.endsWith("old-1")) await firstBlocked;
        if (url.endsWith("old-2") && !failedSecond) {
          failedSecond = true;
          now = Date.parse("2026-08-27T00:01:10.000Z");
          throw new TypeError("opaque expiry failure");
        }
        if (url.endsWith("fresh-2")) releaseFirst();
        return { etag: `etag-${url.slice(url.lastIndexOf("-") + 1)}` };
      },
      createClientKey: () => "f0f0f0f0-f0f0-40f0-80f0-f0f0f0f0f0f2",
    });

    expect(refreshedParts).toEqual([[2], [3]]);
    expect(uploadedUrls).toContain(
      "https://upload.invalid/concurrent/fresh-3",
    );
    expect(uploadedUrls).not.toContain(
      "https://upload.invalid/concurrent/old-3",
    );
  });

  test("refreshes once after an opaque failure near grant expiry", async () => {
    const source = new File([new Uint8Array([1, 2, 3])], "opaque.mp4", {
      type: "video/mp4",
      lastModified: 82,
    });
    let now = Date.parse("2026-08-27T00:00:00.000Z");
    let oldAttempts = 0;
    let ordinaryWaits = 0;
    const fetcher: typeof fetch = async (request) => {
      const url = String(request);
      if (url === "/api/upload-sessions/open") {
        return Response.json({
          outcome: "uploading",
          sessionId: "afafafaf-afaf-4faf-8faf-afafafafafaf",
          projectId: "b0b0b0b0-b0b0-40b0-80b0-b0b0b0b0b0b0",
          transfer: {
            kind: "multipart",
            partSizeBytes: 3,
            partCount: 1,
            concurrency: 1,
            grantExpiresAt: "2026-08-27T00:02:00.000Z",
            grants: [
              { partNumber: 1, url: "https://upload.invalid/part/opaque-old" },
            ],
            completedParts: [],
          },
        });
      }
      if (url === "https://upload.invalid/part/opaque-old") {
        oldAttempts += 1;
        now = Date.parse("2026-08-27T00:01:30.000Z");
        throw new TypeError("Failed to fetch");
      }
      if (url === "/api/upload-sessions/grants") {
        return Response.json({
          outcome: "granted",
          sessionId: "afafafaf-afaf-4faf-8faf-afafafafafaf",
          expiresAt: "2026-08-27T00:16:30.000Z",
          grants: [
            { partNumber: 1, url: "https://upload.invalid/part/opaque-fresh" },
          ],
        });
      }
      if (url === "https://upload.invalid/part/opaque-fresh") {
        return new Response(null, { status: 200, headers: { ETag: "etag-1" } });
      }
      if (url === "/api/upload-sessions/finalize") {
        return Response.json({
          outcome: "queued_for_ingest",
          sessionId: "afafafaf-afaf-4faf-8faf-afafafafafaf",
          projectId: "b0b0b0b0-b0b0-40b0-80b0-b0b0b0b0b0b0",
          queuedJobId: "c0c0c0c0-c0c0-40c0-80c0-c0c0c0c0c0c0",
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    await runUploadSessionTransfer({
      file: source,
      title: "Opaque expiry",
      brandTemplateId: null,
      generationContext: { languageCode: "auto", contentPack: {} },
      storage: null,
      fetcher,
      now: () => now,
      waitBeforeRetry: async () => {
        ordinaryWaits += 1;
      },
      createClientKey: () => "f1f1f1f1-f1f1-41f1-81f1-f1f1f1f1f1f1",
    });

    expect(oldAttempts).toBe(1);
    expect(ordinaryWaits).toBe(0);
  });

  test("retries the complete direct source only within the bounded policy", async () => {
    const source = new File([new Uint8Array([1, 2, 3])], "retry.mp4", {
      type: "video/mp4",
      lastModified: 88,
    });
    const putBodies: BodyInit[] = [];
    const fetcher: typeof fetch = async (request, init) => {
      const url = String(request);
      if (url === "/api/upload-sessions/open") {
        return Response.json({
          outcome: "uploading",
          sessionId: "12121212-1212-4212-8212-121212121212",
          projectId: "34343434-3434-4434-8434-343434343434",
          transfer: {
            kind: "single",
            contentType: "video/mp4",
            grant: {
              url: "https://upload.invalid/retry",
              contentType: "video/mp4",
            },
          },
        });
      }
      if (url === "https://upload.invalid/retry") {
        if (!init?.body) throw new Error("missing PUT body");
        putBodies.push(init.body);
        return new Response(null, { status: putBodies.length < 3 ? 503 : 200 });
      }
      if (url === "/api/upload-sessions/finalize") {
        return Response.json({
          outcome: "queued_for_ingest",
          sessionId: "12121212-1212-4212-8212-121212121212",
          projectId: "34343434-3434-4434-8434-343434343434",
          queuedJobId: "56565656-5656-4565-8565-565656565656",
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    await runUploadSessionTransfer({
      file: source,
      title: "Retry source",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
      fetcher,
      waitBeforeRetry: async () => {},
      createClientKey: () => "78787878-7878-4878-8878-787878787878",
    });

    expect(putBodies).toEqual([source, source, source]);
  });

  test("does not retry permanent upload authorization or input failures", async () => {
    const source = new File([new Uint8Array([1, 2, 3])], "permanent.mp4", {
      type: "video/mp4",
      lastModified: 89,
    });
    let attempts = 0;
    const fetcher: typeof fetch = async (request) => {
      const url = String(request);
      if (url === "/api/upload-sessions/open") {
        return Response.json({
          outcome: "uploading",
          sessionId: "13131313-1313-4313-8313-131313131313",
          projectId: "35353535-3535-4535-8535-353535353535",
          transfer: {
            kind: "single",
            contentType: "video/mp4",
            grant: {
              url: "https://upload.invalid/permanent",
              contentType: "video/mp4",
            },
          },
        });
      }
      if (url === "https://upload.invalid/permanent") {
        attempts += 1;
        return new Response(null, { status: 400 });
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    await expect(
      runUploadSessionTransfer({
        file: source,
        title: "Permanent failure",
        brandTemplateId: null,
        generationContext: { languageCode: "en", contentPack: {} },
        storage: null,
        fetcher,
        waitBeforeRetry: async () => {},
        createClientKey: () => "79797979-7979-4979-8979-797979797979",
      }),
    ).rejects.toThrow("Secure storage rejected this transfer");
    expect(attempts).toBe(1);
  });

  test("records bounded multipart performance facts for medium, 1 GiB, and 5 GiB sources", async () => {
    const fixtureSizes = [
      256 * 1024 * 1024,
      1024 * 1024 * 1024,
      5 * 1024 * 1024 * 1024,
    ];
    const metrics: Array<{
      sourceBytes: number;
      firstGrantLatencyMs: number;
      grantResponseBytes: number;
      uploadDurationMs: number;
      throughputBytesPerSecond: number;
      retryBytes: number;
      maxConcurrentBodyBytes: number;
    }> = [];

    for (const sourceBytes of fixtureSizes) {
      let clockMs = 0;
      let grantResponseBytes = 0;
      let attemptedBytes = 0;
      let activeBytes = 0;
      let maxConcurrentBodyBytes = 0;
      let injectedRetry = false;
      let finalThroughput = 0;
      const partSizeBytes = 16 * 1024 * 1024;
      const partCount = Math.ceil(sourceBytes / partSizeBytes);
      const source = {
        name: `fixture-${sourceBytes}.mp4`,
        type: "video/mp4",
        size: sourceBytes,
        lastModified: 812,
        slice(start: number, end: number) {
          return { size: end - start } as Blob;
        },
      } as File;
      const grantPayload = (partNumbers: number[]) => ({
        outcome: "granted",
        sessionId: "11111111-1111-4111-8111-111111111119",
        expiresAt: "2099-08-27T00:15:00.000Z",
        grants: partNumbers.map((partNumber) => ({
          partNumber,
          url: `https://upload.invalid/perf/${partNumber}`,
        })),
      });
      const fetcher: typeof fetch = async (request, init) => {
        const url = String(request);
        if (url === "/api/upload-sessions/open") {
          clockMs += 8;
          const payload = {
            outcome: "uploading",
            sessionId: "11111111-1111-4111-8111-111111111119",
            projectId: "22222222-2222-4222-8222-222222222229",
            transfer: {
              kind: "multipart",
              partSizeBytes,
              partCount,
              concurrency: 4,
              grantExpiresAt: "2099-08-27T00:15:00.000Z",
              grants: grantPayload(
                Array.from(
                  { length: Math.min(16, partCount) },
                  (_, index) => index + 1,
                ),
              ).grants,
              completedParts: [],
            },
          };
          grantResponseBytes += new TextEncoder().encode(
            JSON.stringify(payload),
          ).byteLength;
          return Response.json(payload);
        }
        if (url === "/api/upload-sessions/grants") {
          clockMs += 5;
          const partNumbers = JSON.parse(String(init?.body))
            .partNumbers as number[];
          const payload = grantPayload(partNumbers);
          grantResponseBytes += new TextEncoder().encode(
            JSON.stringify(payload),
          ).byteLength;
          return Response.json(payload);
        }
        if (url === "/api/upload-sessions/finalize") {
          return Response.json({
            outcome: "queued_for_ingest",
            sessionId: "11111111-1111-4111-8111-111111111119",
            projectId: "22222222-2222-4222-8222-222222222229",
            queuedJobId: "33333333-3333-4333-8333-333333333339",
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      };
      const uploadStartedAtMs = clockMs;

      await runUploadSessionTransfer({
        file: source,
        title: "Performance fixture",
        brandTemplateId: null,
        generationContext: { languageCode: "auto", contentPack: {} },
        storage: null,
        fetcher,
        now: () => Date.parse("2026-08-27T00:00:00.000Z") + clockMs,
        progressClock: () => clockMs,
        waitBeforeRetry: async () => {},
        uploadTransport: async ({ body, onProgress, url }) => {
          attemptedBytes += body.size;
          activeBytes += body.size;
          maxConcurrentBodyBytes = Math.max(maxConcurrentBodyBytes, activeBytes);
          await Promise.resolve();
          if (!injectedRetry && url.endsWith("/1")) {
            injectedRetry = true;
            activeBytes -= body.size;
            throw new TypeError("opaque transient failure");
          }
          clockMs += Math.ceil((body.size / (64 * 1024 * 1024)) * 1_000);
          onProgress(body.size);
          activeBytes -= body.size;
          return { etag: `etag-${url.slice(url.lastIndexOf("/") + 1)}` };
        },
        onProgress: (progress) => {
          if (progress.stage === "upload" && progress.bytesPerSecond) {
            finalThroughput = progress.bytesPerSecond;
          }
        },
        createClientKey: () => "44444444-4444-4444-8444-444444444449",
      });

      metrics.push({
        sourceBytes,
        firstGrantLatencyMs: 8,
        grantResponseBytes,
        uploadDurationMs: clockMs - uploadStartedAtMs,
        throughputBytesPerSecond: finalThroughput,
        retryBytes: attemptedBytes - sourceBytes,
        maxConcurrentBodyBytes,
      });
    }

    expect(metrics.map((metric) => metric.sourceBytes)).toEqual(fixtureSizes);
    expect(metrics.every((metric) => metric.firstGrantLatencyMs === 8)).toBe(
      true,
    );
    expect(metrics.every((metric) => metric.grantResponseBytes > 0)).toBe(true);
    expect(metrics.every((metric) => metric.uploadDurationMs > 0)).toBe(true);
    expect(
      metrics.every((metric) => metric.throughputBytesPerSecond > 0),
    ).toBe(true);
    expect(
      metrics.every((metric) => metric.retryBytes === 16 * 1024 * 1024),
    ).toBe(true);
    expect(
      metrics.every(
        (metric) => metric.maxConcurrentBodyBytes <= 4 * 16 * 1024 * 1024,
      ),
    ).toBe(true);
  });

  test("accounts for small-through-5-GiB adapter work with a deterministic transport", async () => {
    const fixtureSizes = [
      8 * 1024 * 1024,
      256 * 1024 * 1024,
      1024 * 1024 * 1024,
      5 * 1024 * 1024 * 1024,
    ];
    const measurements: Array<{
      sourceBytes: number;
      firstGrantLatencyMs: number;
      grantResponseBytes: number;
      throughputBytesPerSecond: number;
      retryBytes: number;
      maxConcurrentBodyBytes: number;
      finalizeLatencyMs: number;
      reconciliationLatencyMs: number;
      providerOperations: Record<string, number>;
    }> = [];

    for (const [fixtureIndex, sourceBytes] of fixtureSizes.entries()) {
      const isSingle = fixtureIndex === 0;
      const partSizeBytes = 16 * 1024 * 1024;
      const partCount = isSingle ? 1 : Math.ceil(sourceBytes / partSizeBytes);
      const source = {
        name: `measured-${sourceBytes}.mp4`,
        type: "video/mp4",
        size: sourceBytes,
        lastModified: 814,
        slice(start: number, end: number) {
          return { size: end - start } as Blob;
        },
      } as File;
      const sessionId = `11111111-1111-4111-8111-11111111111${fixtureIndex}`;
      const projectId = `22222222-2222-4222-8222-22222222222${fixtureIndex}`;
      let firstGrantLatencyMs = 0;
      let grantResponseBytes = 0;
      let finalizeLatencyMs = 0;
      let reconciliationLatencyMs = 0;
      let reconciliationStartedAt = 0;
      let attemptedBytes = 0;
      let successfulBytes = 0;
      let activeBytes = 0;
      let maxConcurrentBodyBytes = 0;
      let transferStartedAt = 0;
      let transferCompletedAt = 0;
      let injectedRetry = false;
      let measuredThroughput = 0;
      const providerOperations: Record<string, number> = {
        putObject: 0,
        createMultipartUpload: isSingle ? 0 : 1,
        uploadPart: 0,
        completeMultipartUpload: isSingle ? 0 : 1,
        headObject: 1,
        listParts: 0,
      };
      const scenarioStartedAt = performance.now();
      const grantsFor = (partNumbers: number[]) =>
        partNumbers.map((partNumber) => ({
          partNumber,
          url: `https://upload.invalid/measured/${fixtureIndex}/${partNumber}`,
        }));
      const fetcher: typeof fetch = async (request, init) => {
        const url = String(request);
        if (url === "/api/upload-sessions/open") {
          await new Promise((resolve) => setTimeout(resolve, 1));
          const payload = {
            outcome: "uploading",
            sessionId,
            projectId,
            transfer: isSingle
              ? {
                  kind: "single",
                  contentType: "video/mp4",
                  grant: {
                    url: `https://upload.invalid/measured/${fixtureIndex}/direct`,
                    contentType: "video/mp4",
                  },
                }
              : {
                  kind: "multipart",
                  partSizeBytes,
                  partCount,
                  concurrency: 4,
                  grantExpiresAt: "2099-08-27T00:15:00.000Z",
                  grants: grantsFor(
                    Array.from(
                      { length: Math.min(16, partCount) },
                      (_, index) => index + 1,
                    ),
                  ),
                  completedParts: [],
                },
          };
          firstGrantLatencyMs = performance.now() - scenarioStartedAt;
          grantResponseBytes += new TextEncoder().encode(
            JSON.stringify(payload),
          ).byteLength;
          return Response.json(payload);
        }
        if (url === "/api/upload-sessions/grants") {
          const partNumbers = JSON.parse(String(init?.body))
            .partNumbers as number[];
          const payload = {
            outcome: "granted",
            sessionId,
            expiresAt: "2099-08-27T00:15:00.000Z",
            grants: grantsFor(partNumbers),
          };
          grantResponseBytes += new TextEncoder().encode(
            JSON.stringify(payload),
          ).byteLength;
          return Response.json(payload);
        }
        if (url === "/api/upload-sessions/finalize") {
          const finalizeStartedAt = performance.now();
          await new Promise((resolve) => setTimeout(resolve, 1));
          finalizeLatencyMs = performance.now() - finalizeStartedAt;
          if (fixtureIndex === 1) {
            reconciliationStartedAt = performance.now();
            return Response.json(
              { outcome: "reconciling", sessionId, retryAfterSeconds: 1 },
              { status: 202 },
            );
          }
          return Response.json({
            outcome: "queued_for_ingest",
            sessionId,
            projectId,
            queuedJobId: `33333333-3333-4333-8333-33333333333${fixtureIndex}`,
          });
        }
        if (url === "/api/upload-sessions/status" && fixtureIndex === 1) {
          await new Promise((resolve) => setTimeout(resolve, 1));
          reconciliationLatencyMs = performance.now() - reconciliationStartedAt;
          return Response.json({
            outcome: "queued_for_ingest",
            sessionId,
            projectId,
            queuedJobId: "33333333-3333-4333-8333-333333333331",
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      };
      const navigations: string[] = [];
      const adapter = createUploadSessionBrowserAdapter({
        storage: memoryStorage(),
        fetcher,
        random: () => 0.5,
        waitBeforeRetry: async () => {},
        waitBeforePoll: async () => {},
        navigate: (queuedProjectId) => navigations.push(queuedProjectId),
        uploadTransport: async ({ body, onProgress, url }) => {
          if (transferStartedAt === 0) transferStartedAt = performance.now();
          attemptedBytes += body.size;
          activeBytes += body.size;
          maxConcurrentBodyBytes = Math.max(maxConcurrentBodyBytes, activeBytes);
          if (isSingle) providerOperations.putObject += 1;
          else providerOperations.uploadPart += 1;
          await new Promise((resolve) => setTimeout(resolve, 1));
          if (!isSingle && !injectedRetry && url.endsWith("/1")) {
            injectedRetry = true;
            activeBytes -= body.size;
            throw new TypeError("measured transient retry");
          }
          onProgress(body.size);
          successfulBytes += body.size;
          activeBytes -= body.size;
          if (successfulBytes === sourceBytes) {
            transferCompletedAt = performance.now();
          }
          return { etag: `etag-${url.slice(url.lastIndexOf("/") + 1)}` };
        },
      });
      const unsubscribe = adapter.subscribe(() => {
        measuredThroughput = Math.max(
          measuredThroughput,
          adapter.snapshot().bytesPerSecond ?? 0,
        );
      });

      await adapter.start({
        file: source,
        title: "Measured performance fixture",
        brandTemplateId: null,
        generationContext: { languageCode: "auto", contentPack: {} },
      });
      unsubscribe();
      adapter.dispose();

      expect(transferCompletedAt).toBeGreaterThan(transferStartedAt);
      const observedTransportThroughput =
        sourceBytes /
        Math.max(0.001, (transferCompletedAt - transferStartedAt) / 1_000);
      measurements.push({
        sourceBytes,
        firstGrantLatencyMs,
        grantResponseBytes,
        throughputBytesPerSecond: Math.max(
          measuredThroughput,
          observedTransportThroughput,
        ),
        retryBytes: attemptedBytes - sourceBytes,
        maxConcurrentBodyBytes,
        finalizeLatencyMs,
        reconciliationLatencyMs,
        providerOperations,
      });
      expect(navigations).toEqual([projectId]);
    }

    expect(measurements.map((measurement) => measurement.sourceBytes)).toEqual(
      fixtureSizes,
    );
    expect(
      measurements.every(
        (measurement) =>
          measurement.firstGrantLatencyMs > 0 &&
          measurement.grantResponseBytes > 0 &&
          measurement.finalizeLatencyMs > 0 &&
          measurement.throughputBytesPerSecond > 0,
      ),
    ).toBe(true);
    expect(measurements[0]?.retryBytes).toBe(0);
    expect(measurements.slice(1).every((value) => value.retryBytes === 16 * 1024 * 1024))
      .toBe(true);
    expect(
      measurements.every(
        (measurement) =>
          measurement.maxConcurrentBodyBytes <= 64 * 1024 * 1024,
      ),
    ).toBe(true);
    expect(measurements[1]?.reconciliationLatencyMs).toBeGreaterThan(0);
    expect(measurements[0]?.providerOperations).toEqual({
      putObject: 1,
      createMultipartUpload: 0,
      uploadPart: 0,
      completeMultipartUpload: 0,
      headObject: 1,
      listParts: 0,
    });
    expect(
      measurements.slice(1).every(
        (measurement) =>
          measurement.providerOperations.createMultipartUpload === 1 &&
          measurement.providerOperations.completeMultipartUpload === 1 &&
          measurement.providerOperations.headObject === 1 &&
          measurement.providerOperations.listParts === 0,
      ),
    ).toBe(true);
  });

  test("pause waits for active part requests to settle and preserves resume intent", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1, 2, 3, 4])], "pause.mp4", {
      type: "video/mp4",
      lastModified: 90,
    });
    const controller = new AbortController();
    let active = 0;
    let signalReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      signalReady = resolve;
    });
    const fetcher: typeof fetch = async (request) => {
      const url = String(request);
      if (url === "/api/upload-sessions/open") {
        return Response.json({
          outcome: "uploading",
          sessionId: "14141414-1414-4414-8414-141414141414",
          projectId: "36363636-3636-4636-8636-363636363636",
          transfer: {
            kind: "multipart",
            partSizeBytes: 2,
            partCount: 2,
            concurrency: 2,
            grantExpiresAt: "2099-08-27T00:15:00.000Z",
            grants: [
              { partNumber: 1, url: "https://upload.invalid/part/pause-1" },
              { partNumber: 2, url: "https://upload.invalid/part/pause-2" },
            ],
            completedParts: [],
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    const transfer = runUploadSessionTransfer({
      file: source,
      title: "Pause source",
      brandTemplateId: null,
      generationContext: { languageCode: "auto", contentPack: {} },
      storage,
      fetcher,
      signal: controller.signal,
      uploadTransport: ({ url, signal }) =>
        new Promise((_, reject) => {
          active += 1;
          if (active === 2) signalReady();
          signal?.addEventListener(
            "abort",
            () => {
              setTimeout(
                () => {
                  active -= 1;
                  reject(new DOMException("Paused", "AbortError"));
                },
                url.endsWith("1") ? 0 : 10,
              );
            },
            { once: true },
          );
        }),
      createClientKey: () => "80808080-8080-4080-8080-808080808080",
    });
    await ready;
    controller.abort();

    await expect(transfer).rejects.toMatchObject({ name: "AbortError" });
    expect(active).toBe(0);
    expect(storage.values.has(UPLOAD_RESUME_STORAGE_KEY)).toBe(true);
  });

  test("owns Pause as an intent and publishes a paused snapshot after transfers settle", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1, 2, 3, 4])], "pause.mp4", {
      type: "video/mp4",
      lastModified: 91,
    });
    let activeTransfers = 0;
    let settledTransfers = 0;
    let releaseStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      releaseStarted = resolve;
    });
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      createClientKey: () => "11111111-2222-4333-8444-555555555555",
      navigate: () => {
        throw new Error("paused upload must not navigate");
      },
      fetcher: async (request) => {
        if (String(request) === "/api/upload-sessions/open") {
          return Response.json({
            outcome: "uploading",
            sessionId: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
            projectId: "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb",
            transfer: {
              kind: "multipart",
              partSizeBytes: 2,
              partCount: 2,
              concurrency: 2,
              grantExpiresAt: "2099-08-27T00:15:00.000Z",
              grants: [
                { partNumber: 1, url: "https://upload.invalid/pause/1" },
                { partNumber: 2, url: "https://upload.invalid/pause/2" },
              ],
              completedParts: [],
            },
          });
        }
        throw new Error(`Unexpected request: ${String(request)}`);
      },
      uploadTransport: ({ signal }) =>
        new Promise((_resolve, reject) => {
          activeTransfers += 1;
          if (activeTransfers === 2) releaseStarted();
          signal?.addEventListener(
            "abort",
            () => {
              queueMicrotask(() => {
                settledTransfers += 1;
                reject(new DOMException("Upload paused", "AbortError"));
              });
            },
            { once: true },
          );
        }),
    });

    const transfer = adapter.start({
      file: source,
      title: "Pause upload",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
    });
    await started;
    expect(adapter.shouldConfirmUnload()).toBe(true);
    await adapter.pause();
    await transfer;

    expect(settledTransfers).toBe(2);
    expect(adapter.shouldConfirmUnload()).toBe(false);
    expect(adapter.snapshot()).toMatchObject({
      phase: "paused",
      canResume: true,
      canDiscard: true,
    });
    expect(storage.values.has(UPLOAD_RESUME_STORAGE_KEY)).toBe(true);
  });

  test("converges when one part finishes as Pause stops the remaining request", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1, 2, 3, 4])], "pause-race.mp4", {
      type: "video/mp4",
      lastModified: 911,
    });
    let completedPart = false;
    let releaseSecondStarted!: () => void;
    const secondStarted = new Promise<void>((resolve) => {
      releaseSecondStarted = resolve;
    });
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      createClientKey: () => "10101010-2020-4030-8040-505050505050",
      navigate: () => {
        throw new Error("paused upload must not navigate");
      },
      fetcher: async (request) => {
        if (String(request) === "/api/upload-sessions/open") {
          return Response.json({
            outcome: "uploading",
            sessionId: "aaaaaaaa-1010-4010-8010-aaaaaaaaaaaa",
            projectId: "bbbbbbbb-2020-4020-8020-bbbbbbbbbbbb",
            transfer: {
              kind: "multipart",
              partSizeBytes: 2,
              partCount: 2,
              concurrency: 2,
              grantExpiresAt: "2099-08-27T00:15:00.000Z",
              grants: [
                { partNumber: 1, url: "https://upload.invalid/pause-race/1" },
                { partNumber: 2, url: "https://upload.invalid/pause-race/2" },
              ],
              completedParts: [],
            },
          });
        }
        throw new Error(`Unexpected request: ${String(request)}`);
      },
      uploadTransport: ({ url, body, signal, onProgress }) => {
        if (url.endsWith("/1")) {
          completedPart = true;
          onProgress(body.size);
          return Promise.resolve({ etag: "etag-1" });
        }
        releaseSecondStarted();
        return new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Paused", "AbortError")),
            { once: true },
          );
        });
      },
    });

    const transfer = adapter.start({
      file: source,
      title: "Pause race",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
    });
    await secondStarted;
    await adapter.pause();
    await transfer;

    expect(completedPart).toBe(true);
    expect(adapter.snapshot()).toMatchObject({
      phase: "paused",
      canResume: true,
      canDiscard: true,
    });
    expect(storage.values.has(UPLOAD_RESUME_STORAGE_KEY)).toBe(true);
  });

  test("checks the saved session before mutable form settings can drift", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1, 2, 3])], "resume.mp4", {
      type: "video/mp4",
      lastModified: 92,
    });
    saveUploadResume(storage, {
        version: UPLOAD_RESUME_VERSION,
        openRequest: null,
        transferActiveAt: null,
        clientIdempotencyKey: "22222222-3333-4444-8555-666666666666",
        sessionId: "aaaaaaaa-3333-4333-8333-aaaaaaaaaaaa",
        projectId: "bbbbbbbb-4444-4444-8444-bbbbbbbbbbbb",
        fingerprint: JSON.stringify([
          source.name,
          source.size,
          source.type,
          source.lastModified,
        ]),
        fileName: source.name,
        title: "Frozen title",
    });
    const requests: string[] = [];
    const navigations: string[] = [];
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      navigate: (projectId) => navigations.push(projectId),
      fetcher: async (request, init) => {
        const url = String(request);
        requests.push(url);
        expect(JSON.parse(String(init?.body))).toEqual({
          clientIdempotencyKey: "22222222-3333-4444-8555-666666666666",
          sessionId: "aaaaaaaa-3333-4333-8333-aaaaaaaaaaaa",
          browserFingerprint: JSON.stringify([
            source.name,
            source.size,
            source.type,
            source.lastModified,
          ]),
        });
        return Response.json({
          outcome: "queued_for_ingest",
          sessionId: "aaaaaaaa-3333-4333-8333-aaaaaaaaaaaa",
          projectId: "bbbbbbbb-4444-4444-8444-bbbbbbbbbbbb",
          queuedJobId: "cccccccc-5555-4555-8555-cccccccccccc",
        });
      },
    });

    await adapter.start({
      file: source,
      title: "Changed form title",
      brandTemplateId: null,
      generationContext: { languageCode: "fr", contentPack: { changed: true } },
    });

    expect(requests).toEqual(["/api/upload-sessions/status"]);
    expect(navigations).toEqual(["bbbbbbbb-4444-4444-8444-bbbbbbbbbbbb"]);
    expect(storage.values.has(UPLOAD_RESUME_STORAGE_KEY)).toBe(false);
  });

  test("stops browser writes before accepting server-side Discard compensation", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1, 2])], "discard.mp4", {
      type: "video/mp4",
      lastModified: 93,
    });
    let transferSettled = false;
    let releaseStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      releaseStarted = resolve;
    });
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      createClientKey: () => "33333333-4444-4555-8666-777777777777",
      navigate: () => {
        throw new Error("discarded upload must not navigate");
      },
      random: () => 0.5,
      waitBeforePoll: async () => {
        expect(storage.values.has(UPLOAD_RESUME_STORAGE_KEY)).toBe(true);
      },
      fetcher: async (request, init) => {
        const url = String(request);
        if (url === "/api/upload-sessions/open") {
          return Response.json({
            outcome: "uploading",
            sessionId: "aaaaaaaa-5555-4555-8555-aaaaaaaaaaaa",
            projectId: "bbbbbbbb-6666-4666-8666-bbbbbbbbbbbb",
            transfer: {
              kind: "multipart",
              partSizeBytes: 2,
              partCount: 1,
              concurrency: 1,
              grantExpiresAt: "2099-08-27T00:15:00.000Z",
              grants: [
                { partNumber: 1, url: "https://upload.invalid/discard/1" },
              ],
              completedParts: [],
            },
          });
        }
        if (url === "/api/upload-sessions/discard") {
          expect(transferSettled).toBe(true);
          expect(JSON.parse(String(init?.body))).toEqual({
            sessionId: "aaaaaaaa-5555-4555-8555-aaaaaaaaaaaa",
          });
          return Response.json(
            {
              outcome: "compensating",
              sessionId: "aaaaaaaa-5555-4555-8555-aaaaaaaaaaaa",
              retryAfterSeconds: 5,
            },
            { status: 202 },
          );
        }
        if (url === "/api/upload-sessions/status") {
          expect(storage.values.has(UPLOAD_RESUME_STORAGE_KEY)).toBe(true);
          return Response.json({
            outcome: "terminal",
            sessionId: "aaaaaaaa-5555-4555-8555-aaaaaaaaaaaa",
            state: "aborted",
            failureCode: "user_discarded",
            freshUploadAllowed: true,
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      },
      uploadTransport: ({ signal }) =>
        new Promise((_resolve, reject) => {
          releaseStarted();
          signal?.addEventListener(
            "abort",
            () => {
              queueMicrotask(() => {
                transferSettled = true;
                reject(new DOMException("Upload stopped", "AbortError"));
              });
            },
            { once: true },
          );
        }),
    });

    const transfer = adapter.start({
      file: source,
      title: "Discard upload",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
    });
    await started;
    await adapter.discard();
    await transfer;

    expect(storage.values.has(UPLOAD_RESUME_STORAGE_KEY)).toBe(false);
    expect(adapter.snapshot()).toMatchObject({
      phase: "idle",
      canDiscard: false,
      message: "Upload discarded. Choose a file when you are ready.",
    });
  });

  test("polls Verifying through repeated 202 and transient status failure", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "verify.wav", {
      type: "audio/wav",
      lastModified: 94,
    });
    const delays: number[] = [];
    let statusAttempt = 0;
    const navigations: string[] = [];
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      createClientKey: () => "44444444-5555-4666-8777-888888888888",
      random: () => 0.5,
      waitBeforePoll: async (delayMs) => {
        delays.push(delayMs);
      },
      navigate: (projectId) => navigations.push(projectId),
      uploadTransport: async ({ body, onProgress }) => {
        onProgress(body.size);
        return { etag: null };
      },
      fetcher: async (request) => {
        const url = String(request);
        if (url === "/api/upload-sessions/open") {
          return Response.json({
            outcome: "uploading",
            sessionId: "aaaaaaaa-7777-4777-8777-aaaaaaaaaaaa",
            projectId: "bbbbbbbb-8888-4888-8888-bbbbbbbbbbbb",
            transfer: {
              kind: "single",
              contentType: "audio/wav",
              grant: {
                url: "https://upload.invalid/verify",
                contentType: "audio/wav",
              },
            },
          });
        }
        if (url === "/api/upload-sessions/finalize") {
          return Response.json(
            {
              outcome: "reconciling",
              sessionId: "aaaaaaaa-7777-4777-8777-aaaaaaaaaaaa",
              retryAfterSeconds: 4,
            },
            { status: 202, headers: { "Retry-After": "4" } },
          );
        }
        if (url === "/api/upload-sessions/status") {
          statusAttempt += 1;
          if (statusAttempt === 1) {
            return Response.json(
              {
                outcome: "reconciling",
                sessionId: "aaaaaaaa-7777-4777-8777-aaaaaaaaaaaa",
                projectId: "bbbbbbbb-8888-4888-8888-bbbbbbbbbbbb",
                retryAfterSeconds: 7,
              },
              { status: 202, headers: { "Retry-After": "7" } },
            );
          }
          if (statusAttempt === 2) {
            return Response.json(
              { error: "upload_session_unavailable" },
              { status: 503 },
            );
          }
          return Response.json({
            outcome: "queued_for_ingest",
            sessionId: "aaaaaaaa-7777-4777-8777-aaaaaaaaaaaa",
            projectId: "bbbbbbbb-8888-4888-8888-bbbbbbbbbbbb",
            queuedJobId: "cccccccc-9999-4999-8999-cccccccccccc",
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      },
    });

    await adapter.start({
      file: source,
      title: "Verify upload",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
    });

    expect(statusAttempt).toBe(3);
    expect(delays).toEqual([4_000, 7_000, 1_000]);
    expect(navigations).toEqual(["bbbbbbbb-8888-4888-8888-bbbbbbbbbbbb"]);
    expect(adapter.snapshot().phase).toBe("queued");
  });

  test("turns a terminal verification poll into a server-proven fresh action", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "terminal-poll.wav", {
      type: "audio/wav",
      lastModified: 942,
    });
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      createClientKey: () => "42424242-5252-4626-8727-828282828282",
      random: () => 0.5,
      waitBeforePoll: async () => {},
      navigate: () => {
        throw new Error("terminal verification must not navigate");
      },
      uploadTransport: async ({ body, onProgress }) => {
        onProgress(body.size);
        return { etag: null };
      },
      fetcher: async (request) => {
        const url = String(request);
        if (url === "/api/upload-sessions/open") {
          return Response.json({
            outcome: "uploading",
            sessionId: "aaaaaaaa-3232-4323-8323-aaaaaaaaaaaa",
            projectId: "bbbbbbbb-4242-4424-8424-bbbbbbbbbbbb",
            transfer: {
              kind: "single",
              contentType: "audio/wav",
              grant: {
                url: "https://upload.invalid/terminal-poll",
                contentType: "audio/wav",
              },
            },
          });
        }
        if (url === "/api/upload-sessions/finalize") {
          return Response.json(
            {
              outcome: "reconciling",
              sessionId: "aaaaaaaa-3232-4323-8323-aaaaaaaaaaaa",
              retryAfterSeconds: 1,
            },
            { status: 202 },
          );
        }
        if (url === "/api/upload-sessions/status") {
          return Response.json({
            outcome: "terminal",
            sessionId: "aaaaaaaa-3232-4323-8323-aaaaaaaaaaaa",
            state: "failed",
            failureCode: "multipart_completion_invalid_parts",
            freshUploadAllowed: true,
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      },
    });

    await adapter.start({
      file: source,
      title: "Terminal poll",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
    });

    expect(adapter.snapshot()).toMatchObject({
      phase: "failed",
      failureCode: "multipart_completion_invalid_parts",
      canStartFresh: true,
      canDiscard: false,
    });
  });

  test("never renders raw provider failures", async () => {
    const source = new File([new Uint8Array([1])], "private-error.wav", {
      type: "audio/wav",
      lastModified: 943,
    });
    const adapter = createUploadSessionBrowserAdapter({
      storage: null,
      createClientKey: () => "43434343-5353-4636-8737-838383838383",
      navigate: () => {
        throw new Error("failed upload must not navigate");
      },
      fetcher: async (request) => {
        if (String(request) === "/api/upload-sessions/open") {
          return Response.json({
            outcome: "uploading",
            sessionId: "aaaaaaaa-3333-4333-8333-aaaaaaaaaaaa",
            projectId: "bbbbbbbb-4343-4434-8434-bbbbbbbbbbbb",
            transfer: {
              kind: "single",
              contentType: "audio/wav",
              grant: {
                url: "https://upload.invalid/private-error",
                contentType: "audio/wav",
              },
            },
          });
        }
        throw new Error(`Unexpected request: ${String(request)}`);
      },
      uploadTransport: async () => {
        throw new Error("provider credential and signed URL detail");
      },
      waitBeforeRetry: async () => {},
    });

    await adapter.start({
      file: source,
      title: "Private error",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
    });

    expect(adapter.snapshot()).toMatchObject({
      phase: "failed",
      failureCode: "upload_failed",
      message:
        "Narriflow could not continue this upload. Your saved session is unchanged.",
    });
    expect(adapter.snapshot().message).not.toContain("credential");
    expect(adapter.snapshot().message).not.toContain("signed URL");
  });

  test("removes Discard and unload confirmation once finalization starts", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "finalizing.wav", {
      type: "audio/wav",
      lastModified: 941,
    });
    let releaseFinalize!: () => void;
    let announceFinalize!: () => void;
    const finalizeStarted = new Promise<void>((resolve) => {
      announceFinalize = resolve;
    });
    const finalizeGate = new Promise<void>((resolve) => {
      releaseFinalize = resolve;
    });
    const requests: string[] = [];
    const navigations: string[] = [];
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      createClientKey: () => "41414141-5151-4616-8717-818181818181",
      navigate: (projectId) => navigations.push(projectId),
      uploadTransport: async ({ body, onProgress }) => {
        onProgress(body.size);
        return { etag: null };
      },
      fetcher: async (request) => {
        const url = String(request);
        requests.push(url);
        if (url === "/api/upload-sessions/open") {
          return Response.json({
            outcome: "uploading",
            sessionId: "aaaaaaaa-3131-4313-8313-aaaaaaaaaaaa",
            projectId: "bbbbbbbb-4141-4414-8414-bbbbbbbbbbbb",
            transfer: {
              kind: "single",
              contentType: "audio/wav",
              grant: {
                url: "https://upload.invalid/finalizing",
                contentType: "audio/wav",
              },
            },
          });
        }
        if (url === "/api/upload-sessions/finalize") {
          announceFinalize();
          await finalizeGate;
          return Response.json({
            outcome: "queued_for_ingest",
            sessionId: "aaaaaaaa-3131-4313-8313-aaaaaaaaaaaa",
            projectId: "bbbbbbbb-4141-4414-8414-bbbbbbbbbbbb",
            queuedJobId: "cccccccc-5151-4515-8515-cccccccccccc",
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      },
    });

    const transfer = adapter.start({
      file: source,
      title: "Finalizing upload",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
    });
    await finalizeStarted;

    expect(adapter.snapshot()).toMatchObject({
      phase: "verifying",
      canDiscard: false,
      canPause: false,
    });
    expect(adapter.shouldConfirmUnload()).toBe(false);
    await adapter.discard();
    expect(requests).not.toContain("/api/upload-sessions/discard");

    releaseFinalize();
    await transfer;
    expect(navigations).toEqual(["bbbbbbbb-4141-4414-8414-bbbbbbbbbbbb"]);
  });

  test("offers a fresh upload only after a terminal status proves cutover safety", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "expired.wav", {
      type: "audio/wav",
      lastModified: 95,
    });
    const fingerprint = JSON.stringify([
      source.name,
      source.size,
      source.type,
      source.lastModified,
    ]);
    saveUploadResume(storage, {
        version: UPLOAD_RESUME_VERSION,
        openRequest: null,
        transferActiveAt: null,
        clientIdempotencyKey: "55555555-6666-4777-8888-999999999999",
        sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        fingerprint,
        fileName: source.name,
        title: "Expired source",
    });
    const requests: string[] = [];
    const navigations: string[] = [];
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      createClientKey: () => "66666666-7777-4888-8999-000000000000",
      navigate: (projectId) => navigations.push(projectId),
      fetcher: async (request) => {
        const url = String(request);
        requests.push(url);
        if (url === "/api/upload-sessions/status") {
          return Response.json({
            outcome: "terminal",
            sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            state: "expired",
            failureCode: "upload_session_expired",
            freshUploadAllowed: true,
          });
        }
        if (url === "/api/upload-sessions/open") {
          return Response.json({
            outcome: "queued_for_ingest",
            sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            projectId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            queuedJobId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      },
    });
    const input = {
      file: source,
      title: "Expired source",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
    };

    await adapter.start(input);
    expect(adapter.snapshot()).toMatchObject({
      phase: "failed",
      failureCode: "upload_session_expired",
      canStartFresh: true,
    });

    await adapter.startFresh(input);
    expect(requests).toEqual([
      "/api/upload-sessions/status",
      "/api/upload-sessions/open",
    ]);
    expect(navigations).toEqual(["dddddddd-dddd-4ddd-8ddd-dddddddddddd"]);
  });

  test("a file another tab already uploaded again is not uploaded a second time", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "expired.wav", { type: "audio/wav", lastModified: 95 });
    const record = (clientIdempotencyKey: string, sessionId: string) => ({
      version: UPLOAD_RESUME_VERSION,
      openRequest: null,
      setup: null,
      transferActiveAt: null,
      clientIdempotencyKey,
      sessionId,
      projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      fingerprint: JSON.stringify([source.name, source.size, source.type, source.lastModified]),
      fileName: source.name,
      title: "Expired source",
    }) as const;
    const CLOSED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const REPLACEMENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    saveUploadResume(storage, record("55555555-6666-4777-8888-999999999999", CLOSED));
    const requests: string[] = [];
    const open = () => createUploadSessionBrowserAdapter({
      storage,
      navigate: () => {
        throw new Error("nothing was uploaded here");
      },
      fetcher: async (request) => {
        requests.push(String(request));
        return Response.json({ outcome: "terminal", sessionId: CLOSED, state: "expired", failureCode: "upload_session_expired", freshUploadAllowed: true });
      },
    });
    const input = { file: source, title: "Expired source", brandTemplateId: null, generationContext: { languageCode: "en", contentPack: {} } };
    const [during, after] = [open(), open()];
    await during.start(input);
    await after.start(input);
    // The other tab's upload is running, then done, when its record is gone.
    saveUploadResume(storage, record("77777777-8888-4999-8aaa-bbbbbbbbbbbb", REPLACEMENT));
    await during.startFresh(input);
    clearUploadResume(storage, record("77777777-8888-4999-8aaa-bbbbbbbbbbbb", REPLACEMENT).fingerprint);
    await after.startFresh(input);
    expect(requests).toEqual(["/api/upload-sessions/status", "/api/upload-sessions/status"]);
    for (const adapter of [during, after]) expect(adapter.snapshot()).toMatchObject({ phase: "failed", canStartFresh: false, message: "This file may already be uploaded from another tab. Check Projects first, then try again if it isn't there." });
  });

  test("a late answer never brings back an upload another tab has finished", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "late.wav", { type: "audio/wav", lastModified: 97 });
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      navigate: () => {},
      fetcher: async () => {
        clearUploadResume(storage, JSON.stringify([source.name, source.size, source.type, source.lastModified]));
        queueMicrotask(() => adapter.dispose());
        return Response.json({ outcome: "reconciling", sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", retryAfterSeconds: 1 });
      },
    });
    await adapter.start({ file: source, title: "Late source", brandTemplateId: null, generationContext: { languageCode: "en", contentPack: {} } });
    expect(parseStoredUploadResumes(storage.getItem(UPLOAD_RESUME_STORAGE_KEY))).toEqual([]);
  });

  test("a late closed answer does not offer a second upload of a file another tab finished", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "slow.wav", { type: "audio/wav", lastModified: 98 });
    const fingerprint = JSON.stringify([source.name, source.size, source.type, source.lastModified]);
    saveUploadResume(storage, {
      version: UPLOAD_RESUME_VERSION, openRequest: null, setup: null, transferActiveAt: null, fingerprint, fileName: source.name, title: "Slow source",
      clientIdempotencyKey: "55555555-6666-4777-8888-999999999999", sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });
    const requests: string[] = [];
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      navigate: () => {},
      fetcher: async (request) => {
        requests.push(String(request));
        clearUploadResume(storage, fingerprint);
        return Response.json({ outcome: "terminal", sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", state: "expired", failureCode: "upload_session_expired", freshUploadAllowed: true });
      },
    });
    const input = { file: source, title: "Slow source", brandTemplateId: null, generationContext: { languageCode: "en", contentPack: {} } };
    await adapter.start(input);
    await adapter.startFresh(input);
    expect(requests).toEqual(["/api/upload-sessions/status"]);
  });

  test("a browser that cannot save uploads can still replace a closed one", async () => {
    const source = new File([new Uint8Array([1])], "unsaved.wav", { type: "audio/wav", lastModified: 96 });
    const navigations: string[] = [];
    const answers = [
      { outcome: "terminal", sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", state: "expired", failureCode: "upload_session_expired", freshUploadAllowed: true },
      { outcome: "queued_for_ingest", sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", projectId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", queuedJobId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" },
    ];
    const full = () => {
      throw new Error("storage is full");
    };
    const adapter = createUploadSessionBrowserAdapter({
      storage: { getItem: () => null, setItem: full, removeItem: full },
      navigate: (projectId) => navigations.push(projectId),
      fetcher: async () => Response.json(answers.shift()),
    });
    const input = { file: source, title: "Unsaved source", brandTemplateId: null, generationContext: { languageCode: "en", contentPack: {} } };
    await adapter.start(input);
    expect(adapter.snapshot().canStartFresh).toBe(true);
    await adapter.startFresh(input);
    expect(navigations).toEqual(["dddddddd-dddd-4ddd-8ddd-dddddddddddd"]);
  });

  test("a session that closes while its unanswered open is checked can still be replaced", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "unanswered.wav", { type: "audio/wav", lastModified: 97 });
    const session = { sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };
    const keys: string[] = [];
    const navigations: string[] = [];
    let next = 0;
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      createClientKey: () => `${++next}6666666-7777-4888-8999-000000000000`,
      waitBeforePoll: async () => undefined,
      navigate: (projectId) => navigations.push(projectId),
      fetcher: async (request, init) => {
        if (String(request) === "/api/upload-sessions/status")
          return Response.json({ outcome: "terminal", sessionId: session.sessionId, state: "expired", failureCode: "upload_session_expired", freshUploadAllowed: true });
        keys.push((JSON.parse(String(init?.body)) as { clientIdempotencyKey: string }).clientIdempotencyKey);
        return Response.json(keys.length === 1
          ? { outcome: "reconciling", ...session, retryAfterSeconds: 1 }
          : { outcome: "queued_for_ingest", sessionId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", projectId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", queuedJobId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" });
      },
    });
    const input = { file: source, title: "Unanswered", brandTemplateId: null, generationContext: { languageCode: "en", contentPack: {} } };
    await adapter.start(input);
    expect(adapter.snapshot()).toMatchObject({ phase: "failed", canStartFresh: true });
    await adapter.startFresh(input);
    expect(new Set(keys).size).toBe(2);
    expect(navigations).toEqual(["dddddddd-dddd-4ddd-8ddd-dddddddddddd"]);
  });

  test("keeps fresh start disabled when terminal cleanup was not proven", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "unsafe.wav", {
      type: "audio/wav",
      lastModified: 96,
    });
    saveUploadResume(storage, {
        version: UPLOAD_RESUME_VERSION,
        openRequest: null,
        transferActiveAt: null,
        clientIdempotencyKey: "77777777-8888-4999-8aaa-bbbbbbbbbbbb",
        sessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        projectId: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
        fingerprint: JSON.stringify([
          source.name,
          source.size,
          source.type,
          source.lastModified,
        ]),
        fileName: source.name,
        title: "Unsafe cleanup",
    });
    const requests: string[] = [];
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      navigate: () => {
        throw new Error("unsafe terminal session must not navigate");
      },
      fetcher: async (request) => {
        requests.push(String(request));
        return Response.json({
          outcome: "terminal",
          sessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
          state: "failed",
          failureCode: "upload_cleanup_access_denied",
          freshUploadAllowed: false,
        });
      },
    });
    const input = {
      file: source,
      title: "Unsafe cleanup",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
    };

    await adapter.start(input);
    await adapter.startFresh(input);

    expect(requests).toEqual(["/api/upload-sessions/status"]);
    expect(adapter.snapshot()).toMatchObject({
      phase: "failed",
      failureCode: "upload_cleanup_access_denied",
      canStartFresh: false,
      message:
        "Narriflow could not prove storage cleanup. Do not start a fresh upload yet; contact support if this persists.",
    });
    expect(storage.values.has(UPLOAD_RESUME_STORAGE_KEY)).toBe(true);
  });

  test("does not turn a saved-session 404 into client-authored cleanup proof", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "missing-session.wav", {
      type: "audio/wav",
      lastModified: 98,
    });
    saveUploadResume(storage, {
        version: UPLOAD_RESUME_VERSION,
        openRequest: null,
        transferActiveAt: null,
        clientIdempotencyKey: "89898989-9999-4aaa-8bbb-cccccccccccc",
        sessionId: "aaaaaaaa-dddd-4eee-8fff-bbbbbbbbbbbb",
        projectId: "bbbbbbbb-eeee-4fff-8aaa-cccccccccccc",
        fingerprint: JSON.stringify([
          source.name,
          source.size,
          source.type,
          source.lastModified,
        ]),
        fileName: source.name,
        title: "Missing saved session",
    });
    const requests: string[] = [];
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      navigate: () => {
        throw new Error("a missing saved session must not navigate");
      },
      fetcher: async (request) => {
        requests.push(String(request));
        return Response.json(
          { error: "upload_session_not_found" },
          { status: 404 },
        );
      },
    });
    const input = {
      file: source,
      title: "Missing saved session",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
    };

    await adapter.start(input);
    await adapter.startFresh(input);

    expect(requests).toEqual(["/api/upload-sessions/status"]);
    expect(adapter.snapshot()).toMatchObject({
      phase: "failed",
      failureCode: "upload_session_not_found",
      canResume: true,
      canStartFresh: false,
    });
    expect(storage.values.has(UPLOAD_RESUME_STORAGE_KEY)).toBe(true);
  });

  test("keeps the selection and offers an upgrade when intake is refused for credits", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "refused.wav", {
      type: "audio/wav",
      lastModified: 98,
    });
    const requests: string[] = [];
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      navigate: () => {
        throw new Error("a refused upload must not navigate");
      },
      fetcher: async (request) => {
        requests.push(String(request));
        return Response.json(
          {
            error: "credits_exhausted",
            message: "This video needs 40 credits, but the workspace has 10 of 60 Free credits left this month.",
            requestId: "request-credits-1",
            details: {
              tier: "free",
              limitCredits: 60,
              remainingCredits: 10,
              spentCredits: 50,
              requestedCredits: 40,
              renewsAt: "2026-11-01T00:00:00.000Z",
            },
          },
          { status: 402 },
        );
      },
    });

    await adapter.start({
      file: source,
      title: "Refused",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
    });

    expect(requests).toEqual(["/api/upload-sessions/open"]);
    expect(adapter.snapshot()).toMatchObject({
      phase: "failed",
      failureCode: "credits_exhausted",
      message: expect.stringContaining("needs 40 credits"),
      upgrade: { tier: "creator", highlight: "300 credits a month" },
    });
    // No automatic retry, and the record that lets the same file resume survives.
    expect(storage.values.has(UPLOAD_RESUME_STORAGE_KEY)).toBe(true);
  });

  test("offers no upgrade when no plan admits the source or the refusal is capacity", async () => {
    const source = new File([new Uint8Array([1])], "long.wav", {
      type: "audio/wav",
      lastModified: 99,
    });
    const refuse = async (status: number, body: Record<string, unknown>) => {
      const adapter = createUploadSessionBrowserAdapter({
        storage: memoryStorage(),
        navigate: () => {},
        fetcher: async () => Response.json(body, { status }),
      });
      await adapter.start({
        file: source,
        title: "Refused",
        brandTemplateId: null,
        generationContext: { languageCode: "en", contentPack: {} },
      });
      return adapter.snapshot();
    };

    expect(
      await refuse(422, {
        error: "upload_too_long",
        message: "This video is 181 min, over the 180-min per-video limit on the Pro plan. Choose a shorter video.",
        details: { tier: "pro", maxSeconds: 10_800, seconds: 181 * 60, spentCredits: 0, requestedCredits: 181 },
      }),
    ).toMatchObject({ failureCode: "upload_too_long", upgrade: null, message: expect.stringContaining("Choose a shorter video") });
    expect(
      await refuse(429, {
        error: "workspace_processing_capacity_reached",
        message: "busy",
        details: { tier: "free", inFlight: 2, inFlightLimit: 2 },
      }),
    ).toMatchObject({ failureCode: "workspace_processing_capacity_reached", upgrade: null });
    expect(
      await refuse(422, {
        error: "upload_too_long",
        details: { tier: "free", maxSeconds: 3600, seconds: 7200, spentCredits: 0, requestedCredits: 120 },
      }),
    ).toMatchObject({ upgrade: { tier: "creator", highlight: "Videos up to 2 hours" } });
  });

  describe("saved uploads and the first open", () => {
    const SESSION = "11111111-1111-4111-8111-111111111111", PROJECT = "22222222-2222-4222-8222-222222222222";
    const KEY = "44444444-4444-4444-8444-444444444444";
    const OTHER_SESSION = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa", OTHER_PROJECT = "bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb";
    function otherUpload(fingerprint: string, overrides: Partial<UploadResumeRecord> = {}): UploadResumeRecord {
      return { ...createPendingUploadResume({ clientIdempotencyKey: "55555555-5555-4555-8555-555555555555", fingerprint, fileName: "other.mp4", title: "Other" }),
        sessionId: OTHER_SESSION, projectId: OTHER_PROJECT, ...overrides };
    }
    function server(calls: Array<{ action: string; body: Record<string, unknown> }>, discard: () => Response = () => Response.json({ outcome: "discarded", sessionId: OTHER_SESSION })): typeof fetch {
      return async (request, init) => {
        const url = String(request), action = url.split("/").at(-1)!;
        if (url.startsWith("/api/upload-sessions/")) calls.push({ action, body: JSON.parse(String(init?.body)) });
        if (action === "discard") return discard();
        if (action === "open") return Response.json({ outcome: "uploading", sessionId: SESSION, projectId: PROJECT,
          transfer: { kind: "single", contentType: "video/mp4", grant: { url: "https://upload.invalid/single", contentType: "video/mp4" } } });
        if (action === "finalize") return Response.json({ outcome: "queued_for_ingest", sessionId: SESSION, projectId: PROJECT });
        if (url === "https://upload.invalid/single") return new Response(null, { status: 200 });
        throw new Error(`Unexpected request: ${url}`);
      };
    }
    const file = (name = "talk.mp4", type = "video/mp4") => new File([new Uint8Array([1, 2, 3, 4])], name, { type, lastModified: 42 });
    const transfer = (source: File, storage: UploadResumeStorage, fetcher: typeof fetch, extra: Partial<AdapterTransferTestInput> = {}) =>
      runUploadSessionTransfer({ file: source, title: "Talk", brandTemplateId: null, generationContext: {}, storage, fetcher, ...extra });

    test("a first open that never answered retries open with the saved key, not status", async () => {
      const storage = memoryStorage(), calls: Array<{ action: string; body: Record<string, unknown> }> = [];
      const source = file();
      saveUploadResume(storage, createPendingUploadResume({ clientIdempotencyKey: KEY, fingerprint: createUploadFileFingerprint(source), fileName: source.name, title: "Talk" }));
      expect(await transfer(source, storage, server(calls))).toEqual({ projectId: PROJECT });
      expect(calls.map((call) => call.action)).toEqual(["open", "finalize"]);
      expect(calls[0]?.body.clientIdempotencyKey).toBe(KEY);
    });

    test("the settings an upload opened with stay saved for the file, so picking it again shows them", async () => {
      const storage = memoryStorage();
      const source = file();
      const finalizing = Promise.withResolvers<Response>(), finalizeReached = Promise.withResolvers<void>();
      const slowFinalize: typeof fetch = async (request, init) => {
        if (String(request).endsWith("/finalize")) {
          finalizeReached.resolve();
          return finalizing.promise;
        }
        return server([])(request, init);
      };
      const generationContext = { contentPack: { defaultAspectRatio: "1:1" }, languageCode: "en" };
      const running = transfer(source, storage, slowFinalize, { generationContext });
      await finalizeReached.promise;
      expect(loadUploadResume(storage, createUploadFileFingerprint(source))?.sessionId).toBe(SESSION);
      expect(savedUploadSetup(storage, source)).toEqual({ brandTemplateId: null, generationContext });
      finalizing.resolve(Response.json({ outcome: "queued_for_ingest", sessionId: SESSION, projectId: PROJECT }));
      await running;
      expect(savedUploadSetup(storage, source)).toBeNull();
    });

    test("a first open of this file that never answered replays its saved settings, not today's form", async () => {
      const storage = memoryStorage(), calls: Array<{ action: string; body: Record<string, unknown> }> = [];
      const source = file();
      const first = { brandTemplateId: null, generationContext: { contentPack: { defaultAspectRatio: "1:1" }, languageCode: null } };
      const openRequest = { clientIdempotencyKey: KEY, title: "Talk", ...first };
      saveUploadResume(storage, createPendingUploadResume({ clientIdempotencyKey: KEY, fingerprint: createUploadFileFingerprint(source), fileName: source.name, title: "Talk", openRequest, setup: first }));
      await transfer(source, storage, server(calls), { generationContext: { contentPack: { defaultAspectRatio: "9:16" }, languageCode: null } });
      expect(calls[0]?.body).toEqual(openRequest);
    });

    test("choosing another file discards the abandoned session before opening, so its credits come back", async () => {
      const storage = memoryStorage(), calls: Array<{ action: string; body: Record<string, unknown> }> = [];
      saveUploadResume(storage, otherUpload("abandoned"));
      await transfer(file(), storage, server(calls));
      expect(calls.map((call) => call.action)).toEqual(["discard", "open", "finalize"]);
      expect(calls[0]?.body).toEqual({ sessionId: OTHER_SESSION });
      expect(loadUploadResume(storage, "abandoned")).toBeNull();
    });

    test("another tab's live transfer is left alone", async () => {
      const storage = memoryStorage(), calls: Array<{ action: string; body: Record<string, unknown> }> = [], now = Date.now();
      saveUploadResume(storage, otherUpload("live", { transferActiveAt: now - UPLOAD_ACTIVE_WINDOW_MS / 2 }));
      await transfer(file(), storage, server(calls), { now: () => now });
      expect(calls.map((call) => call.action)).toEqual(["open", "finalize"]);
      expect(loadUploadResume(storage, "live")?.sessionId).toBe(OTHER_SESSION);
    });

    test("a finalize that outlasts the active window is not abandoned by a second tab", async () => {
      jest.useFakeTimers();
      try {
        const storage = memoryStorage(), calls: Array<{ action: string; body: Record<string, unknown> }> = [];
        let clock = 5_000_000;
        const finalizing = Promise.withResolvers<Response>(), finalizeReached = Promise.withResolvers<void>();
        const slowFinalize: typeof fetch = async (request, init) => {
          const url = String(request);
          if (url.endsWith("/finalize")) {
            finalizeReached.resolve();
            return finalizing.promise;
          }
          return server(calls)(request, init);
        };
        const first = transfer(file("first.mp4"), storage, slowFinalize, { now: () => clock });
        await finalizeReached.promise;
        for (let step = 0; step < 6; step += 1) {
          clock += 30_000;
          jest.advanceTimersByTime(30_000);
          await Promise.resolve();
        }
        expect(clock - 5_000_000).toBeGreaterThan(UPLOAD_ACTIVE_WINDOW_MS);
        const secondCalls: Array<{ action: string; body: Record<string, unknown> }> = [];
        await transfer(file("second.mp4"), storage, server(secondCalls), { now: () => clock });
        expect(secondCalls.map((call) => call.action)).toEqual(["open", "finalize"]);
        finalizing.resolve(Response.json({ outcome: "queued_for_ingest", sessionId: SESSION, projectId: PROJECT }));
        await first;
      } finally {
        jest.useRealTimers();
      }
    });

    test("an unanswered first open of another file is replayed with its saved request, then discarded", async () => {
      const storage = memoryStorage(), calls: Array<{ action: string; body: Record<string, unknown> }> = [];
      const openRequest = { clientIdempotencyKey: "55555555-5555-4555-8555-555555555555", title: "Other" };
      saveUploadResume(storage, otherUpload("unanswered", { sessionId: null, projectId: null, openRequest }));
      await transfer(file(), storage, server(calls));
      expect(calls.map((call) => call.action)).toEqual(["open", "discard", "open", "finalize"]);
      expect(calls[0]?.body).toEqual(openRequest);
      expect(calls[1]?.body).toEqual({ sessionId: SESSION });
      expect(loadUploadResume(storage, "unanswered")).toBeNull();
    });

    test("an unanswered first open that still cannot be reached keeps its record", async () => {
      const storage = memoryStorage();
      const openRequest = { clientIdempotencyKey: "55555555-5555-4555-8555-555555555555", title: "Other" };
      saveUploadResume(storage, otherUpload("unanswered", { sessionId: null, projectId: null, openRequest }));
      const unreachable: typeof fetch = async (request, init) => {
        const url = String(request);
        if (url.endsWith("/open") && JSON.parse(String(init?.body)).title === "Other") {
          return Response.json({ error: { code: "upload_session_unavailable" } }, { status: 503 });
        }
        return server([])(request, init);
      };
      await transfer(file(), storage, unreachable);
      expect(loadUploadResume(storage, "unanswered")?.openRequest).toEqual(openRequest);
    });

    test("an outage keeps the record for the next start; a refusal ends it, and neither blocks this upload", async () => {
      const storage = memoryStorage();
      saveUploadResume(storage, otherUpload("abandoned"));
      await transfer(file(), storage, server([], () => Response.json({ error: { code: "upload_session_unavailable" } }, { status: 503 })));
      expect(loadUploadResume(storage, "abandoned")?.sessionId).toBe(OTHER_SESSION);
      await transfer(file("second.mp4"), storage, server([], () => Response.json({ error: { code: "upload_session_invalid_state" } }, { status: 409 })));
      expect(loadUploadResume(storage, "abandoned")).toBeNull();
    });

    test("a transfer marks its record active while it runs and idle once it stops", async () => {
      const storage = memoryStorage(), source = file(), seen: Array<number | null | undefined> = [];
      await transfer(source, storage, server([]), {
        now: () => 5_000_000,
        uploadTransport: async ({ onProgress }) => {
          onProgress(2);
          seen.push(loadUploadResume(storage, createUploadFileFingerprint(source))?.transferActiveAt);
          throw new DOMException("Upload paused", "AbortError");
        },
      }).catch(() => {});
      expect(seen).toEqual([5_000_000]);
      expect(loadUploadResume(storage, createUploadFileFingerprint(source))?.transferActiveAt).toBeNull();
    });

    test("a single PUT publishes the bytes it has sent", async () => {
      const storage = memoryStorage(), progress: number[] = [];
      await transfer(file(), storage, server([]), {
        uploadTransport: async ({ onProgress }) => {
          onProgress(1);
          onProgress(3);
          return { etag: '"etag"' };
        },
        onProgress: (update) => { if (update.stage === "upload") progress.push(update.transferredBytes); },
      });
      expect(progress).toEqual([0, 1, 3, 4]);
    });

    test("opens with the type the server accepts, and refuses one it never will before any request", async () => {
      const storage = memoryStorage(), calls: Array<{ action: string; body: Record<string, unknown> }> = [];
      await transfer(file("talk.m4v", "video/x-m4v"), storage, server(calls));
      expect((calls[0]?.body.source as { contentType: string }).contentType).toBe("video/mp4");

      calls.length = 0;
      const refused = await transfer(file("talk.avi", "video/x-msvideo"), storage, server(calls)).catch((error: unknown) => error);
      expect(refused).toMatchObject({ message: expect.stringContaining("Unsupported file type") });
      expect(calls).toEqual([]);
    });
  });

  test("dispose stops local verification polling and navigation", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "dispose.wav", {
      type: "audio/wav",
      lastModified: 97,
    });
    saveUploadResume(storage, {
        version: UPLOAD_RESUME_VERSION,
        openRequest: null,
        transferActiveAt: null,
        clientIdempotencyKey: "88888888-9999-4aaa-8bbb-cccccccccccc",
        sessionId: "aaaaaaaa-cccc-4ddd-8eee-ffffffffffff",
        projectId: "bbbbbbbb-dddd-4eee-8fff-aaaaaaaaaaaa",
        fingerprint: JSON.stringify([
          source.name,
          source.size,
          source.type,
          source.lastModified,
        ]),
        fileName: source.name,
        title: "Dispose polling",
    });
    let releasePoll!: () => void;
    let announcePoll!: () => void;
    const pollStarted = new Promise<void>((resolve) => {
      announcePoll = resolve;
    });
    const pollGate = new Promise<void>((resolve) => {
      releasePoll = resolve;
    });
    const requests: string[] = [];
    const navigations: string[] = [];
    const adapter = createUploadSessionBrowserAdapter({
      storage,
      random: () => 0.5,
      waitBeforePoll: async () => {
        announcePoll();
        await pollGate;
      },
      navigate: (projectId) => navigations.push(projectId),
      fetcher: async (request) => {
        requests.push(String(request));
        return Response.json(
          {
            outcome: "reconciling",
            sessionId: "aaaaaaaa-cccc-4ddd-8eee-ffffffffffff",
            projectId: "bbbbbbbb-dddd-4eee-8fff-aaaaaaaaaaaa",
            retryAfterSeconds: 1,
          },
          { status: 202 },
        );
      },
    });

    const transfer = adapter.start({
      file: source,
      title: "Dispose polling",
      brandTemplateId: null,
      generationContext: { languageCode: "en", contentPack: {} },
    });
    await pollStarted;
    adapter.dispose();
    releasePoll();
    await transfer;

    expect(requests).toEqual(["/api/upload-sessions/status"]);
    expect(navigations).toEqual([]);
  });
  test("byte transfers go straight to storage while the commands go through the controls", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1, 2, 3, 4])], "direct.wav", { type: "audio/wav", lastModified: 7 });
    const commands: string[] = [];
    const transfers: Array<{ url: string; body: Blob }> = [];
    const navigations: string[] = [];
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const projectId = "22222222-2222-4222-8222-222222222222";
    const adapter = createAdapterWithControls({
      storage,
      createClientKey: () => "44444444-4444-4444-8444-444444444444",
      navigate: (id) => navigations.push(id),
      controls: {
        async open() {
          commands.push("open");
          return {
            outcome: "uploading",
            sessionId,
            projectId,
            transfer: { kind: "single", contentType: "audio/wav", grant: { url: "https://upload.invalid/single", contentType: "audio/wav" } },
          };
        },
        async finalize() {
          commands.push("finalize");
          return { outcome: "queued_for_ingest", sessionId, projectId, queuedJobId: "33333333-3333-4333-8333-333333333333" };
        },
        async status() {
          throw new Error("status is for resume only");
        },
        async grants() {
          throw new Error("a single PUT needs no grant refresh");
        },
        async discard() {
          throw new Error("nothing to discard");
        },
      },
      // No fetcher: the bytes would use XHR in a browser; the injected transport stands in for it.
      uploadTransport: async ({ url, body }) => {
        transfers.push({ url, body });
        return { etag: null };
      },
    });

    await adapter.start({ file: source, title: "Direct", brandTemplateId: null, generationContext: { languageCode: "en", contentPack: {} } });

    expect(commands).toEqual(["open", "finalize"]);
    expect(transfers.map((transfer) => transfer.url)).toEqual(["https://upload.invalid/single"]);
    expect(navigations).toEqual([projectId]);
  });

  test("an unreachable API reads as unavailable storage and keeps the saved session", async () => {
    const storage = memoryStorage();
    const source = new File([new Uint8Array([1])], "offline.wav", { type: "audio/wav", lastModified: 9 });
    const adapter = createAdapterWithControls({
      storage,
      createClientKey: () => "44444444-4444-4444-8444-444444444444",
      navigate: () => {},
      controls: {
        open: async () => {
          throw new ApiError({ code: "network_error", message: "Could not reach the server.", status: 0 });
        },
        status: async () => ({}),
        grants: async () => ({}),
        finalize: async () => ({}),
        discard: async () => ({}),
      },
    });

    await adapter.start({ file: source, title: "Offline", brandTemplateId: null, generationContext: { languageCode: "en", contentPack: {} } });

    expect(adapter.snapshot().phase).toBe("failed");
    expect(adapter.snapshot().failureCode).toBe("upload_session_unavailable");
    expect(storage.values.get(UPLOAD_RESUME_STORAGE_KEY)).toBeDefined();
  });
});

test("selected video thumbnail accompanies finalization before the queued project is opened", async () => {
  const sessionId = "11111111-1111-4111-8111-111111111111", projectId = "22222222-2222-4222-8222-222222222222";
  const order: string[] = [];
  let resolvePoster!: (value: string | null) => void;
  const poster = new Promise<string | null>(resolve => { resolvePoster = resolve; });
  const adapter = createAdapterWithControls({
    storage: null,
    controls: {
      open: async () => ({ outcome: "uploading", sessionId, projectId, transfer: { kind: "single", contentType: "video/mp4", grant: { url: "https://storage.example/upload", contentType: "video/mp4" } } }),
      finalize: async (input) => { order.push("finalize"); expect(input).toMatchObject({ sessionId, thumbnail: "encoded-frame", parts: [] }); return { outcome: "queued_for_ingest", sessionId, projectId }; },
      grants: async () => ({}), status: async () => ({}), discard: async () => ({}),
    },
    prepareThumbnail: async () => { order.push("extract"); return poster; },
    uploadTransport: async () => { order.push("upload"); resolvePoster("encoded-frame"); return { etag: null }; },
    navigate: id => { expect(id).toBe(projectId); order.push("navigate"); },
  });
  await adapter.start({ file: new File(["video"], "source.mp4", { type: "video/mp4" }), title: "Source", brandTemplateId: null, generationContext: {} });
  expect(order).toEqual(["extract", "upload", "finalize", "navigate"]);
  adapter.dispose();
});

test("an unavailable local poster never prevents source finalization", async () => {
  let finalized = false, navigated = false;
  const sessionId = "11111111-1111-4111-8111-111111111111", projectId = "22222222-2222-4222-8222-222222222222";
  const adapter = createAdapterWithControls({ storage:null, controls:{
    open:async()=>({outcome:"uploading",sessionId,projectId,transfer:{kind:"single",contentType:"video/mp4",grant:{url:"https://storage.example/upload",contentType:"video/mp4"}}}),
    finalize:async(input)=>{ expect(input).toEqual({sessionId,parts:[]}); finalized=true;return {outcome:"queued_for_ingest",sessionId,projectId};},
    status:async()=>({}),grants:async()=>({}),discard:async()=>({}),
  }, prepareThumbnail:async()=>{throw Error("unsupported codec");},uploadTransport:async()=>({etag:null}),navigate:()=>{navigated=true;} });
  await adapter.start({file:new File(["video"],"source.mp4",{type:"video/mp4"}),title:"Source",brandTemplateId:null,generationContext:{}});
  expect(finalized && navigated).toBe(true);adapter.dispose();
});
