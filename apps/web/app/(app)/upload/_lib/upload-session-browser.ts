import { extractLocalVideoThumbnail } from "./local-media-preview";
import { type ApiError, isApiError } from "@narriflow/api-client/core";
import { uploadMimeTypeForFile } from "@narriflow/validators";
import {
  abandonedUploadResumes,
  clearUploadResume,
  createPendingUploadResume,
  createUploadFileFingerprint,
  keepUploadResumeActive,
  loadUploadResume,
  markUploadResumeIdle,
  saveUploadResume,
  type UploadResumeRecord,
  type UploadResumeStorage,
} from "./upload-resume";
import {
  authenticatedRequestFailureMessage,
  upgradePromptFromFailure,
} from "@/lib/authenticated-request-browser";
import { failureFromApiError } from "./intake-failure";
import type { UpgradePrompt } from "@/app/(app)/_components/upgrade";

type UploadProgress = {
  stage: "prepare" | "upload" | "finalize";
  percent: number;
  transferredBytes: number;
  totalBytes: number;
  bytesPerSecond?: number;
  etaSeconds?: number | null;
};

export type UploadSessionBrowserPhase =
  | "idle"
  | "preparing"
  | "uploading"
  | "paused"
  | "verifying"
  | "queued"
  | "failed";

export interface UploadSessionBrowserSnapshot {
  phase: UploadSessionBrowserPhase;
  progressPercent: number;
  transferredBytes: number;
  totalBytes: number;
  bytesPerSecond: number | null;
  etaSeconds: number | null;
  message: string;
  failureCode: string | null;
  /** Set when a plan change would lift this refusal; the saved source and session stay as they are. */
  upgrade: UpgradePrompt | null;
  canPause: boolean;
  canResume: boolean;
  canDiscard: boolean;
  canStartFresh: boolean;
}

export interface UploadSessionBrowserStartInput {
  file: File;
  title: string;
  brandTemplateId: string | null;
  brandProfileId?: string | null;
  generationContext: unknown;
  /** An assistant handoff that names a Recipe sends it instead of the settings above. */
  recipeId?: string;
  /** Local media metadata, reserved before transfer and never trusted to settle. */
  declaredDurationSeconds?: number | null;
}

/**
 * The five Upload Session commands. Each resolves with the JSON body of a 2xx answer
 * (202 included) and rejects with `ApiError` for any other status, which is what the
 * API client's ingest actions do. The adapter validates every body itself.
 */
export interface UploadSessionControls {
  open(input: unknown, signal?: AbortSignal): Promise<unknown>;
  status(input: unknown, signal?: AbortSignal): Promise<unknown>;
  grants(input: unknown, signal?: AbortSignal): Promise<unknown>;
  finalize(input: unknown, signal?: AbortSignal): Promise<unknown>;
  discard(input: unknown, signal?: AbortSignal): Promise<unknown>;
}

export interface UploadSessionBrowserAdapterDependencies {
  storage: UploadResumeStorage | null;
  navigate(projectId: string): void;
  controls: UploadSessionControls;
  /** Presigned storage PUTs only; never carries Narriflow credentials. Defaults to XHR progress transport. */
  fetcher?: typeof fetch;
  createClientKey?: () => string;
  waitBeforeRetry?: (attempt: number) => Promise<void>;
  waitBeforePoll?: (delayMs: number) => Promise<void>;
  now?: () => number;
  progressClock?: () => number;
  random?: () => number;
  uploadTransport?: RunUploadSessionTransferInput["uploadTransport"];
  prepareThumbnail?: (file: File, signal?: AbortSignal) => Promise<string | null>;
}

export interface UploadSessionBrowserAdapter {
  snapshot(): UploadSessionBrowserSnapshot;
  subscribe(listener: () => void): () => void;
  start(input: UploadSessionBrowserStartInput): Promise<void>;
  pause(): Promise<void>;
  discard(): Promise<void>;
  /** Uploads the file again in place of a session that closed. */
  startFresh(input: UploadSessionBrowserStartInput): Promise<void>;
  shouldConfirmUnload(): boolean;
  dispose(): void;
}

interface RunUploadSessionTransferInput {
  prepareThumbnail?: (file: File, signal?: AbortSignal) => Promise<string | null>;
  file: File;
  title: string;
  brandTemplateId: string | null;
  brandProfileId?: string | null;
  generationContext: unknown;
  recipeId?: string;
  declaredDurationSeconds?: number | null;
  storage: UploadResumeStorage | null;
  controls: UploadSessionControls;
  fetcher?: typeof fetch;
  createClientKey?: () => string;
  signal?: AbortSignal;
  onProgress?: (progress: UploadProgress) => void;
  waitBeforeRetry?: (attempt: number) => Promise<void>;
  now?: () => number;
  progressClock?: () => number;
  random?: () => number;
  uploadTransport?: (input: {
    url: string;
    body: Blob;
    contentType?: string;
    signal?: AbortSignal;
    onProgress(loadedBytes: number): void;
  }) => Promise<{ etag: string | null }>;
}

type OpenOutcome =
  | {
      outcome: "terminal";
      sessionId: string;
      state: "aborted" | "expired" | "failed";
      failureCode: string | null;
      freshUploadAllowed: boolean;
    }
  | {
      outcome: "queued_for_ingest";
      sessionId: string;
      projectId: string;
    }
  | {
      outcome: "reconciling";
      sessionId: string;
      projectId: string;
      retryAfterSeconds: number;
    }
  | {
      outcome: "uploading";
      sessionId: string;
      projectId: string;
      transfer:
        | {
            kind: "single";
            contentType: string;
            grant: { url: string; contentType: string };
          }
        | {
            kind: "multipart";
            partSizeBytes: number;
            partCount: number;
            concurrency: number;
            grants: Array<{ partNumber: number; url: string }>;
            grantExpiresAt: string;
            completedParts: Array<{ partNumber: number; etag: string }>;
          };
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function uploadUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function parseParts(
  value: unknown,
  partCount: number,
  requireUrl: boolean,
): Array<{ partNumber: number; url?: string; etag?: string }> | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<number>();
  const parts: Array<{ partNumber: number; url?: string; etag?: string }> = [];
  for (const item of value) {
    if (
      !isRecord(item) ||
      typeof item.partNumber !== "number" ||
      !Number.isInteger(item.partNumber) ||
      item.partNumber < 1 ||
      item.partNumber > partCount ||
      seen.has(item.partNumber)
    ) {
      return null;
    }
    if (requireUrl && !uploadUrl(item.url)) return null;
    if (!requireUrl && typeof item.etag !== "string") return null;
    seen.add(item.partNumber);
    parts.push({
      partNumber: item.partNumber,
      ...(requireUrl ? { url: item.url as string } : { etag: item.etag as string }),
    });
  }
  return parts;
}

function parseOpenOutcome(value: unknown): OpenOutcome | null {
  if (!isRecord(value) || !isUuid(value.sessionId)) {
    return null;
  }
  if (
    value.outcome === "terminal" &&
    (value.state === "aborted" ||
      value.state === "expired" ||
      value.state === "failed") &&
    (value.failureCode === null || typeof value.failureCode === "string") &&
    typeof value.freshUploadAllowed === "boolean"
  ) {
    return {
      outcome: "terminal",
      sessionId: value.sessionId,
      state: value.state,
      failureCode: value.failureCode,
      freshUploadAllowed: value.freshUploadAllowed,
    };
  }
  if (!isUuid(value.projectId)) return null;
  if (value.outcome === "queued_for_ingest") {
    return {
      outcome: "queued_for_ingest",
      sessionId: value.sessionId,
      projectId: value.projectId,
    };
  }
  if (
    value.outcome === "reconciling" &&
    typeof value.retryAfterSeconds === "number" &&
    Number.isInteger(value.retryAfterSeconds) &&
    value.retryAfterSeconds > 0
  ) {
    return {
      outcome: "reconciling",
      sessionId: value.sessionId,
      projectId: value.projectId,
      retryAfterSeconds: value.retryAfterSeconds,
    };
  }
  if (value.outcome !== "uploading" || !isRecord(value.transfer)) return null;
  if (
    value.transfer.kind === "single" &&
    typeof value.transfer.contentType === "string" &&
    isRecord(value.transfer.grant) &&
    uploadUrl(value.transfer.grant.url) &&
    value.transfer.grant.contentType === value.transfer.contentType
  ) {
    return {
      outcome: "uploading",
      sessionId: value.sessionId,
      projectId: value.projectId,
      transfer: {
        kind: "single",
        contentType: value.transfer.contentType,
        grant: {
          url: value.transfer.grant.url,
          contentType: value.transfer.grant.contentType,
        },
      },
    };
  }
  const partCount = value.transfer.partCount;
  const partSizeBytes = value.transfer.partSizeBytes;
  const concurrency = value.transfer.concurrency;
  if (
    value.transfer.kind !== "multipart" ||
    typeof partCount !== "number" ||
    !Number.isInteger(partCount) ||
    partCount < 1 ||
    typeof partSizeBytes !== "number" ||
    !Number.isInteger(partSizeBytes) ||
    partSizeBytes < 1 ||
    typeof concurrency !== "number" ||
    !Number.isInteger(concurrency) ||
    concurrency < 1 ||
    concurrency > 16
    || typeof value.transfer.grantExpiresAt !== "string"
    || !Number.isFinite(Date.parse(value.transfer.grantExpiresAt))
  ) {
    return null;
  }
  const grants = parseParts(value.transfer.grants, partCount, true);
  const completed = parseParts(value.transfer.completedParts, partCount, false);
  if (!grants || !completed) return null;
  return {
    outcome: "uploading",
    sessionId: value.sessionId,
    projectId: value.projectId,
    transfer: {
      kind: "multipart",
      partSizeBytes,
      partCount,
      concurrency,
      grants: grants as Array<{ partNumber: number; url: string }>,
      grantExpiresAt: value.transfer.grantExpiresAt,
      completedParts: completed as Array<{ partNumber: number; etag: string }>,
    },
  };
}

class UploadSessionBrowserFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "UploadSessionBrowserFailure";
  }
}

const UPLOAD_FAILURE_MESSAGES: Record<string, string> = {
  credits_exhausted:
    "This video needs more credits than your workspace has left this month. Review usage before retrying.",
  upload_too_long:
    "This video is longer than your plan's per-video limit. Choose a shorter file.",
  workspace_processing_capacity_reached:
    "Your workspace is processing as many videos as your plan allows. Try again when one finishes.",
  upload_session_idempotency_conflict:
    "This saved upload belongs to different frozen settings. Discard it or re-select the original file.",
  upload_session_not_found:
    "Narriflow could not find this saved Upload Session.",
  upload_session_invalid_state:
    "This Upload Session changed state. Check its status before retrying.",
  upload_session_integrity_failed:
    "The stored object did not match the selected file. Start a fresh upload.",
  rate_limited: "Too many upload requests. Wait a moment, then retry.",
  upload_unsupported_type:
    "Unsupported file type. Upload an MP4, MOV, WebM, MKV, MP3, WAV, M4A or AAC file.",
  upload_session_unavailable:
    "Upload storage is temporarily unavailable. Your saved session is unchanged.",
};

/** A body that is not the API envelope keeps the old status-based reading. */
function failureCode(error: ApiError): string {
  if (error.code !== "unexpected_response") return error.code;
  return error.status === 401
    ? "authentication_required"
    : error.status === 403
      ? "capability_denied"
      : error.status === 429
        ? "rate_limited"
        : error.status >= 500
          ? "upload_session_unavailable"
          : "upload_failed";
}

function apiFailure(error: ApiError, fallback: string) {
  const code = failureCode(error);
  // The server states the exact credits or length it refused; the generic text is the fallback.
  const serverMessage =
    (code === "credits_exhausted" || code === "upload_too_long") && error.message
      ? error.message
      : null;
  const message =
    serverMessage ??
    UPLOAD_FAILURE_MESSAGES[code] ??
    authenticatedRequestFailureMessage(
      { ...failureFromApiError(error), error: code },
      typeof window === "undefined"
        ? "/upload"
        : `${window.location.pathname}${window.location.search}`,
      fallback,
    );
  return new UploadSessionBrowserFailure(
    code,
    message,
    error.details ? { ...error.details } : undefined,
  );
}

/** Not reaching the API at all, as opposed to the API refusing. */
function isNetworkFailure(error: unknown): boolean {
  return isApiError(error) && error.status === 0 && error.code === "network_error";
}

/**
 * Runs one Upload Session command. A refusal becomes a stable browser failure; an
 * unreachable API becomes the same `TypeError` a failed fetch used to be; an abort
 * passes through unchanged.
 */
async function control<T>(run: () => Promise<T>, fallback: string): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!isApiError(error)) throw error;
    if (isNetworkFailure(error)) throw new TypeError("The upload service could not be reached.");
    throw apiFailure(error, fallback);
  }
}

class UploadHttpError extends Error {
  constructor(readonly status: number) {
    super(`Upload failed with HTTP ${status}`);
    this.name = "UploadHttpError";
  }
}

function stableBrowserFailure(error: unknown) {
  if (error instanceof UploadSessionBrowserFailure) return error;
  if (error instanceof UploadHttpError) {
    return new UploadSessionBrowserFailure(
      "upload_transfer_rejected",
      "Secure storage rejected this transfer. Re-select the exact file and try again.",
    );
  }
  if (error instanceof TypeError) {
    return new UploadSessionBrowserFailure(
      "upload_session_unavailable",
      UPLOAD_FAILURE_MESSAGES.upload_session_unavailable!,
    );
  }
  return new UploadSessionBrowserFailure(
    "upload_failed",
    "Narriflow could not continue this upload. Your saved session is unchanged.",
  );
}

export function uploadRetryDelayMs(
  failedAttempt: number,
  random: () => number = Math.random,
) {
  const exponentialMs = 500 * 2 ** Math.max(0, failedAttempt - 1);
  return Math.round(exponentialMs * (0.5 + random()));
}

function browserUploadTransport(input: {
  url: string;
  body: Blob;
  contentType?: string;
  signal?: AbortSignal;
  onProgress(loadedBytes: number): void;
}) {
  return new Promise<{ etag: string | null }>((resolve, reject) => {
    const request = new XMLHttpRequest();
    const removeAbortListener = () =>
      input.signal?.removeEventListener("abort", abortRequest);
    const settle = (
      callback: () => void) => {
      removeAbortListener();
      callback();
    };
    const abortRequest = () => request.abort();
    request.open("PUT", input.url);
    if (input.contentType) {
      request.setRequestHeader("Content-Type", input.contentType);
    }
    request.upload.addEventListener("progress", (event) => {
      input.onProgress(event.loaded);
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        settle(() => resolve({ etag: request.getResponseHeader("ETag") }));
      } else {
        settle(() => reject(new UploadHttpError(request.status)));
      }
    });
    request.addEventListener("error", () => {
      settle(() => reject(new TypeError("Upload request failed")));
    });
    request.addEventListener("abort", () => {
      settle(() => reject(new DOMException("Upload paused", "AbortError")));
    });
    if (input.signal?.aborted) {
      request.abort();
      return;
    }
    input.signal?.addEventListener("abort", abortRequest, { once: true });
    request.send(input.body);
  });
}

async function putWithRetry(input: {
  fetcher: typeof fetch;
  url: string;
  body: Blob;
  contentType?: string;
  signal?: AbortSignal;
  waitBeforeRetry: (attempt: number) => Promise<void>;
  uploadTransport?: RunUploadSessionTransferInput["uploadTransport"];
  onProgress?: (loadedBytes: number) => void;
  refreshUrlAfterFailure?: (error: unknown) => Promise<string | null>;
}) {
  let lastError: unknown;
  let attempt = 1;
  let currentUrl = input.url;
  let refreshedAfterFailure = false;
  while (attempt <= 3) {
    try {
      if (input.uploadTransport) {
        return await input.uploadTransport({
          url: currentUrl,
          body: input.body,
          contentType: input.contentType,
          signal: input.signal,
          onProgress: input.onProgress ?? (() => {}),
        });
      }
      const response = await input.fetcher(currentUrl, {
        method: "PUT",
        ...(input.contentType
          ? { headers: { "Content-Type": input.contentType } }
          : {}),
        body: input.body,
        signal: input.signal,
      });
      if (!response.ok) throw new UploadHttpError(response.status);
      input.onProgress?.(input.body.size);
      return {
        etag: response.headers.get("ETag") ?? response.headers.get("etag"),
      };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      if (!refreshedAfterFailure && input.refreshUrlAfterFailure) {
        const refreshedUrl = await input.refreshUrlAfterFailure(error);
        if (refreshedUrl) {
          currentUrl = refreshedUrl;
          refreshedAfterFailure = true;
          continue;
        }
      }
      if (
        error instanceof UploadHttpError &&
        error.status !== 408 &&
        error.status !== 429 &&
        error.status < 500
      ) {
        throw error;
      }
      lastError = error;
      if (attempt < 3) await input.waitBeforeRetry(attempt);
      attempt += 1;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Upload failed");
}

/** The session an unanswered first open created, if it did. Open is idempotent on the saved key. */
async function sessionOfUnansweredOpen(record: UploadResumeRecord, controls: UploadSessionControls, signal?: AbortSignal) {
  if (!record.openRequest) return null;
  const opened = parseOpenOutcome(await controls.open(record.openRequest, signal));
  return opened?.outcome === "uploading" || opened?.outcome === "reconciling" ? opened.sessionId : null;
}

/** Releases what saved uploads of other files hold. A refusal ends the record; an outage leaves it for the next start. */
async function releaseAbandonedUploads(
  storage: UploadResumeStorage,
  controls: UploadSessionControls,
  fingerprint: string,
  now: number,
  signal?: AbortSignal,
) {
  for (const record of abandonedUploadResumes(storage, fingerprint, now)) {
    try {
      const sessionId = record.sessionId ?? (await sessionOfUnansweredOpen(record, controls, signal));
      if (sessionId) await controls.discard({ sessionId }, signal);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      if (!isApiError(error) || isNetworkFailure(error) || error.status === 429 || error.status >= 500) continue;
    }
    clearUploadResume(storage, record.fingerprint);
  }
}

async function runUploadSessionTransfer(input: RunUploadSessionTransferInput) {
  const fingerprint = createUploadFileFingerprint(input.file);
  let stopKeepingActive = () => {};
  try {
    return await transferUploadSession(input, (storage) => {
      stopKeepingActive = keepUploadResumeActive(storage, fingerprint, input.now ?? Date.now);
    });
  } finally {
    stopKeepingActive();
    if (input.storage) markUploadResumeIdle(input.storage, fingerprint);
  }
}

async function transferUploadSession(
  input: RunUploadSessionTransferInput,
  holdActive: (storage: UploadResumeStorage) => void,
) {
  const contentType = uploadMimeTypeForFile(input.file);
  if (!contentType) {
    throw new UploadSessionBrowserFailure("upload_unsupported_type", UPLOAD_FAILURE_MESSAGES.upload_unsupported_type!);
  }
  const fetcher = input.fetcher ?? fetch;
  const uploadTransport =
    input.uploadTransport ?? (input.fetcher ? undefined : browserUploadTransport);
  const waitBeforeRetry =
    input.waitBeforeRetry ??
    ((attempt: number) =>
      new Promise<void>((resolve) =>
        setTimeout(resolve, uploadRetryDelayMs(attempt, input.random)),
      ));
  const fingerprint = createUploadFileFingerprint(input.file);
  const existing = input.storage
    ? loadUploadResume(input.storage, fingerprint)
    : null;
  const clientIdempotencyKey = existing?.clientIdempotencyKey ?? input.createClientKey?.() ?? globalThis.crypto.randomUUID();
  const setup = input.recipeId
    ? { recipeId: input.recipeId }
    : {
        brandTemplateId: input.brandTemplateId,
        // Omitted (not null) lets an assistant handoff use the Workspace default.
        ...(input.brandProfileId === undefined ? {} : { brandProfileId: input.brandProfileId }),
        generationContext: input.generationContext,
      };
  const openRequest = {
    clientIdempotencyKey,
    title: input.title,
    source: {
      fileName: input.file.name,
      sizeBytes: input.file.size,
      contentType,
      browserFingerprint: fingerprint,
    },
    ...setup,
    ...(input.declaredDurationSeconds
      ? { declaredDurationSeconds: input.declaredDurationSeconds }
      : {}),
  };
  // A saved open under this key is replayed as it was, so the reselected file
  // continues with the settings it started with, which the form showed.
  let resume: UploadResumeRecord = existing?.sessionId
    ? existing
    : existing
      ? { ...existing, openRequest: existing.openRequest ?? openRequest, setup: existing.setup ?? setup }
      : {
          ...createPendingUploadResume({
            clientIdempotencyKey,
            fingerprint,
            fileName: input.file.name,
            title: input.title,
          }),
          openRequest,
          setup,
        };
  const clock = input.now ?? Date.now;
  if (input.storage) {
    saveUploadResume(input.storage, { ...resume, transferActiveAt: clock() });
    holdActive(input.storage);
  }
  input.onProgress?.({
    stage: "prepare",
    percent: 0,
    transferredBytes: 0,
    totalBytes: input.file.size,
  });
  if (input.storage) {
    await releaseAbandonedUploads(input.storage, input.controls, fingerprint, clock(), input.signal);
  }

  // A saved key without a session means the first open went unanswered. Open is
  // idempotent on that key, so it either replays the session or admits it now.
  const openedPayload = await control(
    () =>
      existing?.sessionId
        ? input.controls.status(
            {
              clientIdempotencyKey: resume.clientIdempotencyKey,
              sessionId: resume.sessionId,
              browserFingerprint: fingerprint,
            },
            input.signal,
          )
        : input.controls.open(resume.openRequest!, input.signal),
    "Failed to open Upload Session.",
  );
  const opened = parseOpenOutcome(openedPayload);
  if (!opened) throw new Error("The upload service returned an invalid contract.");
  if (opened.outcome === "terminal") return opened;
  if (opened.outcome === "queued_for_ingest") {
    if (input.storage) clearUploadResume(input.storage, fingerprint);
    return { projectId: opened.projectId };
  }
  resume = {
    ...resume,
    sessionId: opened.sessionId,
    projectId: opened.projectId,
    openRequest: null,
  };
  // Another tab may have replaced or finished this upload while the answer was on its way.
  if (input.storage && loadUploadResume(input.storage, fingerprint)?.clientIdempotencyKey === resume.clientIdempotencyKey) {
    saveUploadResume(input.storage, { ...resume, transferActiveAt: clock() });
  }
  if (opened.outcome === "reconciling") return opened;

  const thumbnail = (input.prepareThumbnail ?? prepareUploadThumbnail)(input.file, input.signal).catch(() => null);
  const progressClock = input.progressClock ?? Date.now;
  const progressStartedAt = progressClock();
  const reportTransfer = (transferredBytes: number, initialStoredBytes: number) => {
    const elapsedSeconds = Math.max(
      0,
      (progressClock() - progressStartedAt) / 1_000,
    );
    const bytesTransferredThisRun = Math.max(
      0,
      transferredBytes - initialStoredBytes,
    );
    const bytesPerSecond =
      elapsedSeconds > 0 ? bytesTransferredThisRun / elapsedSeconds : 0;
    input.onProgress?.({
      stage: "upload",
      percent: Math.round((transferredBytes / input.file.size) * 100),
      transferredBytes,
      totalBytes: input.file.size,
      ...(bytesPerSecond > 0
        ? {
            bytesPerSecond,
            etaSeconds: Math.max(
              0,
              Math.round(
                (input.file.size - transferredBytes) / bytesPerSecond,
              ),
            ),
          }
        : { etaSeconds: null }),
    });
  };

  let completedParts: Array<{ partNumber: number; etag: string }> = [];
  if (opened.transfer.kind === "single") {
    reportTransfer(0, 0);
    await putWithRetry({
      fetcher,
      url: opened.transfer.grant.url,
      body: input.file,
      contentType: opened.transfer.grant.contentType,
      signal: input.signal,
      waitBeforeRetry,
      uploadTransport,
      onProgress: (loadedBytes) => reportTransfer(Math.min(input.file.size, loadedBytes), 0),
    });
    reportTransfer(input.file.size, 0);
  } else {
    const transfer = opened.transfer;
    const completedByPartNumber = new Map(
      transfer.completedParts.map((part) => [part.partNumber, part.etag]),
    );
    const completedNumbers = new Set(
      completedByPartNumber.keys());
    let storedBytes = Array.from(completedNumbers).reduce(
      (total, partNumber) => {
        const start = (partNumber - 1) * transfer.partSizeBytes;
        return (
          total +
          Math.max(
            0,
            Math.min(start + transfer.partSizeBytes, input.file.size) -
              start,
          )
        );
      },
      0,
    );
    const activeBytes = new Map<number, number>();
    const initialStoredBytes = storedBytes;
    const reportProgress = () =>
      reportTransfer(
        Math.min(
          input.file.size,
          storedBytes +
            Array.from(activeBytes.values()).reduce(
              (total, loadedBytes) => total + loadedBytes,
              0,
            ),
        ),
        initialStoredBytes,
      );
    reportProgress();
    type ActiveGrant = {
      partNumber: number;
      url: string;
      expiresAtMs: number;
    };
    let pending: ActiveGrant[] = transfer.grants
      .filter((grant) => !completedNumbers.has(grant.partNumber))
      .map((grant) => ({
        ...grant,
        expiresAtMs: Date.parse(transfer.grantExpiresAt),
      }));
    const requestGrantWindow = async (partNumbers: number[]) => {
      const grantPayload = await control(
        () =>
          input.controls.grants(
            { sessionId: opened.sessionId, partNumbers },
            input.signal,
          ),
        "Failed to refresh upload grants.",
      );
      if (
        !isRecord(grantPayload) ||
        grantPayload.outcome !== "granted" ||
        grantPayload.sessionId !== opened.sessionId ||
        typeof grantPayload.expiresAt !== "string" ||
        !Number.isFinite(Date.parse(grantPayload.expiresAt))
      ) {
        throw new Error("The upload service returned an invalid grant contract.",
        );
      }
      const parsedGrants = parseParts(
        grantPayload.grants,
        transfer.partCount,
        true,
      );
      if (
        !parsedGrants ||
        parsedGrants.length !== partNumbers.length ||
        !partNumbers.every((partNumber) =>
          parsedGrants.some((grant) => grant.partNumber === partNumber),
        )
      ) {
        throw new Error("The upload service returned an invalid grant contract.",
        );
      }
      const expiresAtMs = Date.parse(grantPayload.expiresAt);
      return parsedGrants.map((grant) => ({ ...grant, expiresAtMs,
      })) as ActiveGrant[];
    };
    if (
      pending.length > 0 &&
      pending.some(
        (grant) =>
          grant.expiresAtMs - (input.now?.() ?? Date.now()) <= 60_000,
      )
    ) {
      pending = await requestGrantWindow(
        pending.map((grant) => grant.partNumber),
      );
    }
    while (completedByPartNumber.size < transfer.partCount) {
      let cursor = 0;
      const worker = async () => {
        while (cursor < pending.length) {
          let grant = pending[cursor++]!;
          if (grant.expiresAtMs - (input.now?.() ?? Date.now()) <= 60_000) {
            const [freshGrant] = await requestGrantWindow([grant.partNumber]);
            if (!freshGrant) {
              throw new Error(`Upload part ${grant.partNumber} omitted a grant.`,
              );
            }
            grant = freshGrant;
          }
        const start = (grant.partNumber - 1) * transfer.partSizeBytes;
        const end = Math.min(
          start + transfer.partSizeBytes,
          input.file.size);
        const blob = input.file.slice(start, end);
        const response = await putWithRetry({
          fetcher,
          url: grant.url,
          body: blob,
          signal: input.signal,
          waitBeforeRetry,
          uploadTransport,
          onProgress: (loadedBytes) => {
            activeBytes.set(
              grant.partNumber,
              Math.max(0, Math.min(blob.size, loadedBytes)),
            );
            reportProgress();
          },
          refreshUrlAfterFailure: async (error) => {
            if (
              !(
                error instanceof TypeError ||
                (error instanceof UploadHttpError && error.status === 403)
              ) ||
              grant.expiresAtMs - (input.now?.() ?? Date.now()) > 60_000
            ) {
              return null;
            }
            const [freshGrant] = await requestGrantWindow([grant.partNumber]);
            return freshGrant?.url ?? null;
          },
        });
        const etag = response.etag;
        if (!etag) throw new Error(`Upload part ${grant.partNumber} omitted ETag.`);
          completedByPartNumber.set(grant.partNumber, etag.replaceAll('"', ""));
          activeBytes.delete(grant.partNumber);
          storedBytes += blob.size;
          reportProgress();
        }
      };
      const workerResults = await Promise.allSettled(
        Array.from(
          { length: Math.min(transfer.concurrency, pending.length) },
          () => worker(),
        ),
      );
      const failedWorker = workerResults.find(
        (result): result is PromiseRejectedResult => result.status === "rejected",
      );
      if (failedWorker) throw failedWorker.reason;
      if (completedByPartNumber.size === transfer.partCount) break;
      const missingPartNumbers = Array.from(
        { length: transfer.partCount },
        (_, index) => index + 1,
      )
        .filter((partNumber) => !completedByPartNumber.has(partNumber))
        .slice(0, 16);
      pending = await requestGrantWindow(missingPartNumbers);
    }
    completedParts = Array.from(
      completedByPartNumber,
      ([partNumber, etag]) => ({ partNumber, etag }),
    ).sort((left, right) => left.partNumber - right.partNumber);
  }

  input.onProgress?.({
    stage: "finalize",
    percent: 100,
    transferredBytes: input.file.size,
    totalBytes: input.file.size,
  });
  const poster = await thumbnail;
  input.signal?.throwIfAborted();
  const finalized = await control(
    () =>
      input.controls.finalize(
        { sessionId: opened.sessionId, parts: completedParts, ...(poster ? { thumbnail: poster } : {}) },
        input.signal,
      ),
    "Failed to verify upload.",
  );
  if (
    isRecord(finalized) &&
    finalized.outcome === "reconciling" &&
    finalized.sessionId === opened.sessionId &&
    typeof finalized.retryAfterSeconds === "number" &&
    Number.isInteger(finalized.retryAfterSeconds) &&
    finalized.retryAfterSeconds > 0
  ) {
    return {
      outcome: "reconciling" as const,
      projectId: opened.projectId,
      sessionId: opened.sessionId,
      retryAfterSeconds: finalized.retryAfterSeconds,
    };
  }
  if (
    !isRecord(finalized) ||
    finalized.outcome !== "queued_for_ingest" ||
    finalized.sessionId !== opened.sessionId ||
    finalized.projectId !== opened.projectId
  ) {
    throw new Error("The upload service returned an invalid finalization contract.",
    );
  }
  if (input.storage) clearUploadResume(input.storage, fingerprint);
  return { projectId: opened.projectId };
}

const IDLE_UPLOAD_SNAPSHOT: UploadSessionBrowserSnapshot = Object.freeze({
  phase: "idle",
  progressPercent: 0,
  transferredBytes: 0,
  totalBytes: 0,
  bytesPerSecond: null,
  etaSeconds: null,
  message: "Choose a video or audio file to begin.",
  failureCode: null,
  upgrade: null,
  canPause: false,
  canResume: false,
  canDiscard: false,
  canStartFresh: false,
});

export function createUploadSessionBrowserAdapter(
  dependencies: UploadSessionBrowserAdapterDependencies,
): UploadSessionBrowserAdapter {
  let currentSnapshot = IDLE_UPLOAD_SNAPSHOT;
  let activeController: AbortController | null = null;
  let activeOperation: Promise<void> | null = null;
  let pauseRequested = false;
  let discardRequested = false;
  /** The session a fresh upload may replace: closed, and proven clean. */
  let closedSessionId: string | null = null;
  /** Whether this browser held a record of the file when its upload started or closed. */
  let closedSessionSaved = false;
  let currentInput: UploadSessionBrowserStartInput | null = null;
  let disposed = false;
  const lifecycleController = new AbortController();
  const listeners = new Set<() => void>();

  // The prompt belongs to the one failure that produced it, never to a later state.
  let failureUpgrade: { code: string; prompt: UpgradePrompt | null } | null = null;

  const publish = (snapshot: Omit<UploadSessionBrowserSnapshot, "upgrade">) => {
    if (disposed) return;
    currentSnapshot = Object.freeze({
      ...snapshot,
      upgrade:
        snapshot.phase === "failed" && failureUpgrade?.code === snapshot.failureCode
          ? failureUpgrade.prompt
          : null,
    });
    for (const listener of listeners) listener();
  };

  const savedSessionId = () =>
    dependencies.storage && currentInput
      ? loadUploadResume(dependencies.storage, createUploadFileFingerprint(currentInput.file))?.sessionId
      : null;

  const forgetCurrentUpload = () => {
    if (dependencies.storage && currentInput) {
      clearUploadResume(dependencies.storage, createUploadFileFingerprint(currentInput.file));
    }
  };

  const finishQueued = (projectId: string, totalBytes: number) => {
    if (disposed) return;
    forgetCurrentUpload();
    publish({
      ...currentSnapshot,
      phase: "queued",
      progressPercent: 100,
      transferredBytes: totalBytes,
      totalBytes,
      message: "Upload verified. Opening the queued project.",
      failureCode: null,
      canPause: false,
      canResume: false,
      canDiscard: false,
    });
    dependencies.navigate(projectId);
  };

  const finishTerminal = (
    outcome: Extract<OpenOutcome, { outcome: "terminal" }>,
  ) => {
    if (disposed) return;
    closedSessionId = outcome.freshUploadAllowed ? outcome.sessionId : null;
    closedSessionSaved ||= savedSessionId() != null;
    publish({
      ...currentSnapshot,
      phase: "failed",
      message:
        !outcome.freshUploadAllowed
          ? "Narriflow could not prove storage cleanup. Do not start a fresh upload yet; contact support if this persists."
          : outcome.state === "expired"
          ? "This saved Upload Session expired after safe cleanup. Start a fresh upload when ready."
          : "This saved Upload Session is closed. Start a fresh upload when ready.",
      failureCode: outcome.failureCode,
      canPause: false,
      canResume: false,
      canDiscard: false,
      canStartFresh: outcome.freshUploadAllowed,
    });
  };

  const finishDiscarded = () => {
    if (disposed) return;
    forgetCurrentUpload();
    currentInput = null;
    publish({
      ...IDLE_UPLOAD_SNAPSHOT,
      message: "Upload discarded. Choose a file when you are ready.",
    });
  };

  const pollVerification = async (
    input: UploadSessionBrowserStartInput,
    firstRetryAfterSeconds: number,
    purpose: "finalize" | "discard" = "finalize",
  ) => {
    const waitBeforePoll =
      dependencies.waitBeforePoll ??
      ((delayMs: number) =>
        new Promise<void>((resolve) => setTimeout(resolve, delayMs)));
    const jitter = (delayMs: number) =>
      Math.round(
        Math.min(30_000, Math.max(1_000, delayMs)) *
          (0.8 + (dependencies.random?.() ?? Math.random()) * 0.4),
      );
    let retryAfterSeconds = firstRetryAfterSeconds;
    let transientFailures = 0;
    for (let pollAttempt = 0; pollAttempt < 120; pollAttempt += 1) {
      await waitBeforePoll(jitter(retryAfterSeconds * 1_000));
      if (disposed) return;
      const resume = dependencies.storage
        ? loadUploadResume(
            dependencies.storage,
            createUploadFileFingerprint(input.file),
          )
        : null;
      if (!resume) {
        throw new Error("The saved Upload Session is unavailable.");
      }
      let payload: unknown;
      try {
        payload = await dependencies.controls.status(
          {
            clientIdempotencyKey: resume.clientIdempotencyKey,
            sessionId: resume.sessionId,
            browserFingerprint: resume.fingerprint,
          },
          lifecycleController.signal,
        );
      } catch (error) {
        if (
          disposed ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return;
        }
        // An unreachable API, a rate limit or a server error is waited out; any other refusal ends the check.
        const refusal = isApiError(error) && !isNetworkFailure(error) ? error : null;
        if (refusal && refusal.status !== 429 && refusal.status < 500) {
          throw apiFailure(refusal, "Upload verification could not continue.");
        }
        transientFailures += 1;
        if (transientFailures >= 8) break;
        const retryAfter = refusal?.retryAfterSeconds;
        retryAfterSeconds =
          retryAfter !== undefined && Number.isInteger(retryAfter) && retryAfter > 0
            ? Math.min(30, retryAfter)
            : Math.min(30, 2 ** (transientFailures - 1));
        continue;
      }
      const outcome = parseOpenOutcome(payload);
      if (!outcome) {
        throw new Error("The upload service returned an invalid status contract.",
        );
      }
      transientFailures = 0;
      if (outcome.outcome === "queued_for_ingest") {
        finishQueued(outcome.projectId, input.file.size);
        return;
      }
      if (outcome.outcome === "terminal") {
        if (
          purpose === "discard" &&
          outcome.state === "aborted" &&
          outcome.failureCode === "user_discarded" &&
          outcome.freshUploadAllowed
        ) {
          finishDiscarded();
        } else {
          finishTerminal(outcome);
        }
        return;
      }
      if (outcome.outcome !== "reconciling") {
        throw new Error("Upload verification returned to byte transfer unexpectedly.",
        );
      }
      retryAfterSeconds = outcome.retryAfterSeconds;
    }
    throw new Error("Upload verification is taking longer than expected.");
  };

  const start = (input: UploadSessionBrowserStartInput) => {
    if (disposed) return Promise.resolve();
    if (activeOperation) return activeOperation;
    pauseRequested = false;
    discardRequested = false;
    closedSessionId = null;
    currentInput = input;
    closedSessionSaved = savedSessionId() != null;
    const controller = new AbortController();
    activeController = controller;
    publish({
      ...IDLE_UPLOAD_SNAPSHOT,
      phase: "preparing",
      totalBytes: input.file.size,
      message: "Preparing a secure upload session.",
    });

    const operation = (async () => {
      try {
        const result = await runUploadSessionTransfer({
          ...input,
          storage: dependencies.storage,
          controls: dependencies.controls,
          fetcher: dependencies.fetcher,
          createClientKey: dependencies.createClientKey,
          signal: controller.signal,
          waitBeforeRetry: dependencies.waitBeforeRetry,
          now: dependencies.now,
          progressClock: dependencies.progressClock,
          random: dependencies.random,
          uploadTransport: dependencies.uploadTransport,
          prepareThumbnail: dependencies.prepareThumbnail,
          onProgress(progress) {
            const phase =
              progress.stage === "prepare"
                ? "preparing"
                : progress.stage === "upload"
                  ? "uploading"
                  : "verifying";
            publish({
              phase,
              progressPercent: progress.percent,
              transferredBytes: progress.transferredBytes,
              totalBytes: progress.totalBytes,
              bytesPerSecond: progress.bytesPerSecond ?? null,
              etaSeconds: progress.etaSeconds ?? null,
              message:
                phase === "preparing"
                  ? "Preparing a secure upload session."
                  : phase === "uploading"
                    ? "Uploading bytes to secure storage."
                    : "Narriflow is checking your upload. You may leave this page safely.",
              failureCode: null,
              canPause: phase === "uploading",
              canResume: false,
              canDiscard: phase === "uploading",
              canStartFresh: false,
            });
          },
        });
        if ("outcome" in result && result.outcome === "terminal") {
          finishTerminal(result);
          return;
        }
        if ("outcome" in result && result.outcome === "reconciling") {
          publish({
            ...currentSnapshot,
            phase: "verifying",
            message:
              "Narriflow is checking your upload. You may leave this page safely.",
            canPause: false,
            canResume: false,
            canDiscard: false,
            canStartFresh: false,
          });
          await pollVerification(input, result.retryAfterSeconds);
          return;
        }
        finishQueued(result.projectId, input.file.size);
      } catch (error) {
        if (
          discardRequested &&
          error instanceof DOMException &&
          error.name === "AbortError"
        ) {
          return;
        }
        if (
          pauseRequested &&
          error instanceof DOMException &&
          error.name === "AbortError"
        ) {
          publish({
            ...currentSnapshot,
            phase: "paused",
            message:
              "Upload paused. Re-select the exact same file to continue with the saved settings.",
            failureCode: null,
            canPause: false,
            canResume: true,
            canDiscard: true,
          });
          return;
        }
        const failure = stableBrowserFailure(error);
        failureUpgrade = {
          code: failure.code,
          prompt: upgradePromptFromFailure({ error: failure.code, message: failure.message, details: failure.details }),
        };
        publish({
          ...currentSnapshot,
          phase: "failed",
          message: failure.message,
          failureCode: failure.code,
          canPause: false,
          canResume: Boolean(
            dependencies.storage &&
              loadUploadResume(
                dependencies.storage,
                createUploadFileFingerprint(input.file),
              ),
          ),
          canDiscard: Boolean(
            currentSnapshot.phase !== "verifying" &&
              dependencies.storage &&
              loadUploadResume(
                dependencies.storage,
                createUploadFileFingerprint(input.file),
              )?.sessionId,
          ),
          canStartFresh: false,
        });
      } finally {
        if (activeController === controller) activeController = null;
        activeOperation = null;
      }
    })();
    activeOperation = operation;
    return operation;
  };

  return {
    snapshot: () => currentSnapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start,
    async pause() {
      if (currentSnapshot.phase !== "uploading" || !activeController) return;
      pauseRequested = true;
      const operation = activeOperation;
      activeController.abort();
      await operation;
    },
    async discard() {
      if (!currentSnapshot.canDiscard || !currentInput) return;
      discardRequested = true;
      const operation = activeOperation;
      activeController?.abort();
      await operation;

      const resume = dependencies.storage
        ? loadUploadResume(
            dependencies.storage,
            createUploadFileFingerprint(currentInput.file),
          )
        : null;
      if (!resume?.sessionId) {
        publish({
          ...currentSnapshot,
          phase: "failed",
          message: "The saved Upload Session is unavailable.",
          failureCode: "upload_session_unavailable",
          canPause: false,
          canResume: true,
          canDiscard: false,
          canStartFresh: false,
        });
        return;
      }

      let payload: unknown;
      try {
        payload = await dependencies.controls.discard(
          { sessionId: resume.sessionId },
          lifecycleController.signal,
        );
      } catch (error) {
        if (
          disposed ||
          (error instanceof DOMException && error.name === "AbortError")
        ) {
          return;
        }
        publish({
          ...currentSnapshot,
          phase: "failed",
          message: "Narriflow could not accept Discard yet. Try again.",
          failureCode: "upload_discard_unavailable",
          canPause: false,
          canResume: true,
          canDiscard: true,
          canStartFresh: false,
        });
        return;
      }
      if (
        !isRecord(payload) ||
        payload.sessionId !== resume.sessionId ||
        (payload.outcome !== "discarded" &&
          payload.outcome !== "compensating")
      ) {
        publish({
          ...currentSnapshot,
          phase: "failed",
          message: "Narriflow could not accept Discard yet. Try again.",
          failureCode: "upload_discard_unavailable",
          canPause: false,
          canResume: true,
          canDiscard: true,
          canStartFresh: false,
        });
        return;
      }
      if (payload.outcome === "discarded") {
        finishDiscarded();
        return;
      }
      publish({
        ...currentSnapshot,
        phase: "verifying",
        message:
          "Narriflow is finishing secure cleanup. You may leave this page safely.",
        canPause: false,
        canResume: false,
        canDiscard: false,
        canStartFresh: false,
      });
      await pollVerification(
        currentInput,
        typeof payload.retryAfterSeconds === "number"
          ? payload.retryAfterSeconds
          : 5,
        "discard",
      );
    },
    async startFresh(input) {
      if (!closedSessionId || !currentInput) return;
      // A saved record goes when another tab replaces it, or clears it while uploading another file. Uploading once more here could make a second project.
      // A browser that could not save it at all says nothing about other tabs.
      if (closedSessionSaved && savedSessionId() !== closedSessionId) {
        closedSessionId = null;
        publish({
          ...currentSnapshot,
          message: "This file may already be uploaded from another tab. Check Projects first, then try again if it isn't there.",
          failureCode: null,
          canStartFresh: false,
        });
        return;
      }
      forgetCurrentUpload();
      await start(input);
    },
    shouldConfirmUnload: () => currentSnapshot.phase === "uploading",
    dispose() {
      if (disposed) return;
      disposed = true;
      activeController?.abort();
      lifecycleController.abort();
      listeners.clear();
    },
  };
}

/** Runs beside byte transfer. Browsers without WebP encoding use the native poster. */
async function prepareUploadThumbnail(file: File, signal?: AbortSignal): Promise<string | null> {
  if (typeof document === "undefined" || !uploadMimeTypeForFile(file)?.startsWith("video/")) return null;
  const blob = await extractLocalVideoThumbnail(file, signal ?? new AbortController().signal);
  if (blob.type !== "image/webp") return null;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
