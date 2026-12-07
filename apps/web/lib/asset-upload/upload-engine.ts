/**
 * The Asset Library upload engine (plan D3, D9, 5.2, 5.3). Framework-free:
 * the provider wires it to the API, the page's timers and the window.
 *
 * Per file: `preparing` (fingerprint) → offer → `uploading` (one presigned PUT)
 * → complete → `checking` (poll the validation job) → `ready`; or `duplicate`,
 * `failed` or `stalled`. Two files move bytes at a time.
 *
 * Every task belongs to the Workspace and user it was added under. When the
 * tab's scope moves, the task's local work stops, its upload is cancelled on
 * the old Workspace when it has no job yet, and none of its callbacks run.
 */
import type { WorkspaceScope } from "@narriflow/api-client";
import { CLIENT_ERROR_CODES, isApiError } from "@narriflow/api-client";
import type { AssetLibraryMutations, AssetUploadOfferInput } from "@narriflow/api-client/asset-library";
import type { AssetUploadContentType, AssetUploadKind, AssetUploadPoster, AudioAssetKindInput as AudioAssetKind, PricingTier } from "@narriflow/validators";
import { checkFile } from "./file-check";
import { fingerprintFile } from "./fingerprint";
import { extractVideoPoster } from "./video-poster";
import {
  type FailedFile,
  jobFailureMessage,
  MESSAGES,
  refusalMessage,
  type UploadMessage,
  type UploadSection,
  unreadableMessage,
} from "./upload-messages";

export type OfferAnswer = Awaited<ReturnType<AssetLibraryMutations["offerUpload"]>>;
export type ValidationJobView = Awaited<ReturnType<AssetLibraryMutations["completeUpload"]>>;
export type LibraryFontRow = Extract<OfferAnswer, { status: "duplicate"; kind: "font" }>["asset"];
export type LibraryMediaRow = Extract<OfferAnswer, { status: "duplicate"; kind: "image" | "video" | "audio" }>["asset"];

export type UploadedAsset = { kind: "font"; row: LibraryFontRow } | { kind: "media"; row: LibraryMediaRow };

export type UploadPhase = "preparing" | "uploading" | "checking" | "stalled" | "ready" | "duplicate" | "failed";

/** One file as the tray and the in-flight tiles see it. */
export interface UploadItem {
  readonly id: string;
  readonly name: string;
  readonly sizeBytes: number;
  readonly kind: AssetUploadKind;
  readonly section: UploadSection;
  readonly scope: WorkspaceScope;
  readonly phase: UploadPhase;
  /** 0 to 1 within the phase; never goes back within a phase. */
  readonly progress: number;
  /** Set when `failed`. */
  readonly message: UploadMessage | null;
  readonly canCancel: boolean;
  readonly canRetry: boolean;
  readonly canCheckAgain: boolean;
  /** Set when `ready` or `duplicate`. */
  readonly asset: UploadedAsset | null;
}

export interface ReadyEvent {
  taskId: string;
  section: UploadSection;
  asset: UploadedAsset;
  /** The bytes were already in the library; nothing was uploaded. */
  duplicate: boolean;
}

export type ReadyListener = (event: ReadyEvent) => void;

/** The API calls of one Workspace. Calls bound to a scope that is no longer current reject (`scope_changed`). */
export interface UploadApi {
  offer(input: AssetUploadOfferInput): Promise<OfferAnswer>;
  complete(uploadId: string, options?: { poster?: AssetUploadPoster }): Promise<ValidationJobView>;
  job(jobId: string): Promise<ValidationJobView>;
  media(ref: { id: string; kind: "visual" | "audio" }): Promise<LibraryMediaRow>;
  font(id: string): Promise<LibraryFontRow>;
  invalidate(options: { fonts: boolean }): Promise<void>;
}

export type ExtractPoster = (file: Blob, options: { signal: AbortSignal }) => Promise<AssetUploadPoster | null>;

export type PutFile = (
  url: string,
  file: Blob,
  contentType: string,
  options: { onProgress: (loaded: number) => void; signal: AbortSignal },
) => Promise<number>;

export type Fingerprint = (file: Blob, options: { onProgress: (bytes: number) => void; signal: AbortSignal }) => Promise<string>;

export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

export interface Toast {
  type: "info" | "error" | "success";
  title: string;
  description?: string;
}

export interface LeaveTarget {
  addEventListener(type: "beforeunload" | "pagehide", listener: (event: Event) => void): void;
  removeEventListener(type: "beforeunload" | "pagehide", listener: (event: Event) => void): void;
}

export interface CurrentScope {
  userId: string | null;
  workspaceId: string | null;
}

export interface UploadEngineOptions {
  api(scope: WorkspaceScope): UploadApi;
  /** Gives an upload's reservation back on `scope`'s Workspace, which may no longer be the current one. Never throws. */
  cancelUpload(scope: WorkspaceScope, uploadId: string, options: { keepalive: boolean }): void;
  currentScope(): CurrentScope;
  put?: PutFile;
  fingerprint?: Fingerprint;
  extractPoster?: ExtractPoster;
  timers?: Timers;
  notify?: (toast: Toast) => void;
  /** A plan refusal: open the upgrade prompt for `tier`. */
  onUpgrade?: (tier: PricingTier) => void;
  currentTier?: () => PricingTier;
  leaveTarget?: LeaveTarget | null;
  createId?: () => string;
}

export interface AddFilesOptions {
  section: UploadSection;
  audioKind?: AudioAssetKind;
}

export const MAX_FILES_PER_CALL = 20;
export const MAX_IN_FLIGHT = 2;
export const RETRY_DELAYS_MS = [1_000, 3_000, 9_000] as const;
export const POLL_INTERVAL_MS = 1_500;
export const STALL_AFTER_MS = 11 * 60_000;
/** "Try again" reuses an offer only while it has more than this left. */
export const OFFER_REUSE_MARGIN_MS = 60_000;

/** What "Try again" does: start over at the offer, upload again on the offer when it is still fresh, or `complete` again. */
type RetryStep = "offer" | "put" | "complete";
type Step = "hash" | RetryStep;

interface Task {
  readonly id: string;
  readonly file: File;
  readonly scope: WorkspaceScope;
  readonly section: UploadSection;
  readonly kind: AssetUploadKind;
  readonly contentType: AssetUploadContentType;
  readonly audioKind?: AudioAssetKind;
  phase: UploadPhase;
  progress: number;
  message: UploadMessage | null;
  retry: RetryStep | null;
  fingerprint: string | null;
  offer: { uploadId: string; uploadUrl: string; contentType: string; expiresAt: number } | null;
  completeSent: boolean;
  jobId: string | null;
  asset: UploadedAsset | null;
  /** Waiting for a slot, then starting at `step`. */
  waiting: Step | null;
  holdsSlot: boolean;
  checkingSince: number;
  /** Bumped by every cancel, retry or drop, so a stale continuation stops. */
  run: number;
  abort: AbortController | null;
  gone: boolean;
}

const systemTimers: Timers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

function abortError(): DOMException {
  return new DOMException("Stopped", "AbortError");
}

/** A network failure or a 5xx: worth sending again. */
function isTransient(error: unknown): boolean {
  if (!isApiError(error)) return true;
  if (error.code === CLIENT_ERROR_CODES.network) return true;
  return error.status >= 500;
}

function isScopeChange(error: unknown): boolean {
  return isApiError(error) && error.code === CLIENT_ERROR_CODES.scopeChanged;
}

const sameScope = (a: WorkspaceScope, b: CurrentScope) => a.userId === b.userId && a.workspaceId === b.workspaceId;

/**
 * One presigned PUT by `XMLHttpRequest`, for upload progress. Answers the HTTP
 * status, or 0 when no response arrived (network error, timeout). Rejects only
 * when `signal` aborts.
 */
export function xhrPut(
  url: string,
  file: Blob,
  contentType: string,
  { onProgress, signal }: { onProgress: (loaded: number) => void; signal: AbortSignal },
  Request: new () => XMLHttpRequest = XMLHttpRequest,
): Promise<number> {
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<number>((resolve, reject) => {
    const request = new Request();
    const done = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      done();
      request.abort();
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    request.open("PUT", url);
    request.setRequestHeader("Content-Type", contentType);
    request.upload.onprogress = (event) => onProgress(event.loaded);
    request.onload = () => {
      done();
      resolve(request.status);
    };
    request.onerror = () => {
      done();
      resolve(0);
    };
    request.ontimeout = request.onerror;
    request.send(file);
  });
}

export class UploadEngine {
  readonly #options: UploadEngineOptions;
  readonly #put: PutFile;
  readonly #fingerprint: Fingerprint;
  readonly #extractPoster: ExtractPoster;
  readonly #timers: Timers;
  #tasks: Task[] = [];
  #snapshot: readonly UploadItem[] = [];
  readonly #subscribers = new Set<() => void>();
  readonly #readyListeners = new Set<{ listener: ReadyListener; scope: WorkspaceScope; isCurrent?: () => boolean }>();
  #started = false;
  #leaveGuarded = false;
  #nextId = 0;

  constructor(options: UploadEngineOptions) {
    this.#options = options;
    this.#put = options.put ?? xhrPut;
    this.#fingerprint = options.fingerprint ?? ((file, opts) => fingerprintFile(file, opts));
    this.#extractPoster = options.extractPoster ?? ((file, opts) => extractVideoPoster(file, opts));
    this.#timers = options.timers ?? systemTimers;
  }

  /** Begins accepting files. */
  start(): void {
    this.#started = true;
  }

  /** Stops every task and every later state update (sign-out, unmount). `start` may be called again. */
  stop(): void {
    this.#started = false;
    for (const task of this.#tasks) this.#halt(task);
    this.#tasks = [];
    this.#snapshot = [];
    this.#setLeaveGuard(false);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#subscribers.add(listener);
    return () => this.#subscribers.delete(listener);
  };

  getSnapshot = (): readonly UploadItem[] => this.#snapshot;

  /**
   * Checks each file, then queues the ones that pass under `scope`. Answers the new task ids. More than 20 files:
   * the first 20 are taken and one toast says so. A refused file gets its toast and no task; no request is sent.
   */
  addFiles(files: Iterable<File>, options: AddFilesOptions, scope: WorkspaceScope): string[] {
    if (!this.#started || !sameScope(scope, this.#options.currentScope())) return [];
    const list = Array.from(files);
    if (list.length > MAX_FILES_PER_CALL) this.#notify({ type: "info", ...MESSAGES.tooMany });
    const ids: string[] = [];
    for (const file of list.slice(0, MAX_FILES_PER_CALL)) {
      const check = checkFile(file, options);
      if (!check.ok) {
        this.#notify({ type: "error", title: check.title, description: check.description });
        continue;
      }
      const id = this.#options.createId?.() ?? `upload-${++this.#nextId}`;
      this.#tasks.push({
        id,
        file,
        scope: { userId: scope.userId, workspaceId: scope.workspaceId },
        section: options.section,
        kind: check.kind,
        contentType: check.contentType,
        ...(options.audioKind ? { audioKind: options.audioKind } : {}),
        phase: "preparing",
        progress: 0,
        message: null,
        retry: null,
        fingerprint: null,
        offer: null,
        completeSent: false,
        jobId: null,
        asset: null,
        waiting: "hash",
        holdsSlot: false,
        checkingSince: 0,
        run: 0,
        abort: null,
        gone: false,
      });
      ids.push(id);
    }
    if (ids.length > 0) {
      this.#emit();
      this.#pump();
    }
    return ids;
  }

  /** Called whenever the tab's user or Workspace moves. Tasks of any other scope stop and leave the list. */
  setScope(current: CurrentScope): void {
    const stale = this.#tasks.filter((task) => !sameScope(task.scope, current));
    if (stale.length === 0) return;
    for (const task of stale) {
      // A task already checking is left to the server; one with an upload and no job gives its reservation back.
      // Only the same user can still authenticate the cancel.
      if (task.offer && !task.jobId && task.scope.userId === current.userId) {
        this.#options.cancelUpload(task.scope, task.offer.uploadId, { keepalive: false });
      }
      this.#halt(task);
    }
    this.#tasks = this.#tasks.filter((task) => !task.gone);
    this.#emit();
    this.#pump();
  }

  /** Stops a file that is preparing or uploading and removes it. */
  cancel(id: string): void {
    const task = this.#find(id);
    if (!task || (task.phase !== "preparing" && task.phase !== "uploading")) return;
    const uploadId = task.offer && !task.jobId ? task.offer.uploadId : null;
    this.#halt(task);
    if (uploadId) this.#options.cancelUpload(task.scope, uploadId, { keepalive: false });
    this.#remove(task);
  }

  /** "Try again" on a failed file that offers it. */
  retry(id: string): void {
    const task = this.#find(id);
    if (!task || task.phase !== "failed" || !task.retry) return;
    let step: Step = task.retry;
    if (step === "put" && !this.#offerFresh(task)) {
      // The old reservation would lapse anyway; give it back now so the new offer has the room.
      if (task.offer) this.#options.cancelUpload(task.scope, task.offer.uploadId, { keepalive: false });
      step = "offer";
    }
    // Only a same-offer `complete` retry keeps the attempt's state; anything else starts a new attempt.
    if (step === "offer") this.#beginAttempt(task);
    if (!task.fingerprint) step = "hash";
    task.run += 1;
    task.retry = null;
    task.message = null;
    task.phase = step === "complete" ? "uploading" : "preparing";
    task.progress = step === "complete" ? 1 : 0;
    task.waiting = step;
    this.#emit();
    this.#pump();
  }

  /** "Check again" on a stalled file: polls the same job again; nothing is uploaded. */
  checkAgain(id: string): void {
    const task = this.#find(id);
    if (!task || task.phase !== "stalled" || !task.jobId) return;
    task.run += 1;
    void this.#poll(task, task.run);
  }

  /** Removes a finished, failed or stalled file from the list. A stalled file still finishes on the server. */
  dismiss(id: string): void {
    const task = this.#find(id);
    if (!task || task.phase === "preparing" || task.phase === "uploading" || task.phase === "checking") return;
    // A failed upload that never reached a job still holds its reservation: give it back now.
    const uploadId = task.phase === "failed" && task.offer && !task.jobId ? task.offer.uploadId : null;
    this.#halt(task);
    if (uploadId) this.#options.cancelUpload(task.scope, uploadId, { keepalive: false });
    this.#remove(task);
  }

  /**
   * Calls `listener` when a file of `scope` is ready or already in the library, while `isCurrent()` holds. A file of
   * another Workspace or user never reaches it.
   */
  onReady(listener: ReadyListener, scope: WorkspaceScope, isCurrent?: () => boolean): () => void {
    const entry = { listener, scope: { userId: scope.userId, workspaceId: scope.workspaceId }, isCurrent };
    this.#readyListeners.add(entry);
    return () => this.#readyListeners.delete(entry);
  }

  // --- the run -----------------------------------------------------------------

  #pump(): void {
    if (!this.#started) return;
    let active = this.#tasks.filter((task) => task.holdsSlot).length;
    for (const task of this.#tasks) {
      if (active >= MAX_IN_FLIGHT) break;
      if (!task.waiting) continue;
      const step = task.waiting;
      task.waiting = null;
      task.holdsSlot = true;
      active += 1;
      task.run += 1;
      void this.#drive(task, task.run, step);
    }
  }

  #release(task: Task): void {
    if (!task.holdsSlot) return;
    task.holdsSlot = false;
    this.#pump();
  }

  async #drive(task: Task, run: number, from: Step): Promise<void> {
    const controller = new AbortController();
    task.abort = controller;
    const { signal } = controller;
    const alive = () => this.#started && !task.gone && task.run === run;
    const api = this.#options.api(task.scope);
    let step: Step = from;
    try {
      if (step === "hash") {
        this.#setPhase(task, "preparing");
        if (!task.fingerprint) {
          try {
            task.fingerprint = await this.#fingerprint(task.file, {
              signal,
              onProgress: (bytes) => alive() && this.#setProgress(task, bytes / Math.max(1, task.file.size)),
            });
          } catch {
            // Stopped, or the browser could not read the file (moved or deleted since it was picked).
            if (alive()) this.#fail(task, unreadableMessage(task.file.name, task.kind), null);
            return;
          }
          if (!alive()) return;
          this.#setProgress(task, 1);
        }
        step = "offer";
      }

      if (step === "offer") {
        this.#beginAttempt(task);
        const answer = await api.offer({
          filename: task.file.name,
          contentType: task.contentType,
          sizeBytes: task.file.size,
          fingerprint: task.fingerprint ?? "",
          ...(task.audioKind ? { audioKind: task.audioKind } : {}),
        });
        if (!alive()) {
          // Cancelled while the offer was on its way: give the reservation straight back.
          if (answer.status === "upload" && task.gone) {
            this.#options.cancelUpload(task.scope, answer.uploadId, { keepalive: false });
          }
          return;
        }
        if (answer.status === "duplicate") {
          const asset: UploadedAsset =
            answer.kind === "font" ? { kind: "font", row: answer.asset as LibraryFontRow } : { kind: "media", row: answer.asset as LibraryMediaRow };
          this.#finish(task, "duplicate", asset);
          this.#notify({ type: "info", title: MESSAGES.duplicate.title });
          return;
        }
        task.offer = {
          uploadId: answer.uploadId,
          uploadUrl: answer.uploadUrl,
          contentType: answer.contentType,
          expiresAt: Date.parse(answer.expiresAt),
        };
        step = "put";
      }

      // For videos, extract a 480 px poster frame in parallel with the PUT so the Worker
      // can validate and publish synchronously without waiting on Modal.
      const posterPromise: Promise<AssetUploadPoster | null> =
        task.kind === "video" && (step === "put" || step === "complete")
          ? this.#extractPoster(task.file, { signal }).catch(() => null)
          : Promise.resolve(null);

      if (step === "put") {
        if (!(await this.#upload(task, signal, alive))) return;
        step = "complete";
      }

      // `complete`: only network errors and 5xx retry, and the retry is `complete` again, never a second PUT.
      this.#setPhase(task, "uploading");
      this.#setProgress(task, 1);
      const offer = task.offer;
      if (!offer) throw new Error("No upload to complete");
      const poster = await posterPromise;
      if (!alive()) return;
      let job: ValidationJobView | null = null;
      for (let attempt = 0; job === null; attempt += 1) {
        task.completeSent = true;
        try {
          job = poster ? await api.complete(offer.uploadId, { poster }) : await api.complete(offer.uploadId);
        } catch (error) {
          if (!alive()) return;
          if (!isTransient(error)) throw error;
          if (attempt >= RETRY_DELAYS_MS.length) {
            this.#fail(task, MESSAGES.interrupted, "complete");
            return;
          }
          await this.#sleep(RETRY_DELAYS_MS[attempt]!, signal);
          if (!alive()) return;
        }
      }
      if (!alive()) return;
      task.jobId = job.jobId;
      await this.#settle(task, run, job);
    } catch (error) {
      if (!alive() || isScopeChange(error)) return;
      this.#failFor(task, error);
    }
  }

  /** The PUT, with three retries on network errors, 408, 429 and 5xx. False when the task stopped or failed. */
  async #upload(task: Task, signal: AbortSignal, alive: () => boolean): Promise<boolean> {
    const offer = task.offer;
    if (!offer) return false;
    this.#setPhase(task, "uploading");
    for (let attempt = 0; ; attempt += 1) {
      let status = 0;
      try {
        status = await this.#put(offer.uploadUrl, task.file, offer.contentType, {
          signal,
          onProgress: (loaded) => alive() && this.#setProgress(task, loaded / Math.max(1, task.file.size)),
        });
      } catch {
        if (!alive()) return false;
      }
      if (!alive()) return false;
      if (status >= 200 && status < 300) return true;
      const retryable = status === 0 || status === 408 || status === 429 || status >= 500;
      if (!retryable) {
        // 403 is an expired URL; any other refusal also needs a new offer. Give this reservation back.
        this.#options.cancelUpload(task.scope, offer.uploadId, { keepalive: false });
        task.offer = null;
        this.#fail(task, MESSAGES.interrupted, "offer");
        return false;
      }
      if (attempt >= RETRY_DELAYS_MS.length) {
        this.#fail(task, MESSAGES.interrupted, "put");
        return false;
      }
      await this.#sleep(RETRY_DELAYS_MS[attempt]!, signal);
      if (!alive()) return false;
    }
  }

  /** After `complete`: a finished job settles now, a pending one is polled. */
  async #settle(task: Task, run: number, job: ValidationJobView): Promise<void> {
    if (job.status === "pending") {
      await this.#poll(task, run);
      return;
    }
    await this.#poll(task, run, job);
  }

  /** Polls the job every 1.5 s until it is terminal, then reads the file's row. After 11 minutes the file stalls. */
  async #poll(task: Task, run: number, first?: ValidationJobView): Promise<void> {
    const alive = () => this.#started && !task.gone && task.run === run;
    const controller = new AbortController();
    task.abort = controller;
    const { signal } = controller;
    const api = this.#options.api(task.scope);
    const jobId = task.jobId;
    if (!jobId) return;
    task.phase = "checking";
    task.progress = 0;
    task.checkingSince = this.#timers.now();
    this.#release(task);
    this.#emit();
    let job: ValidationJobView | undefined = first;
    try {
      for (;;) {
        if (job && job.status !== "pending") {
          if (job.status === "failed") {
            const code = job.errorCode ?? null;
            const deadline = code === "asset_validation_deadline";
            // The deadline used this upload up: "Try again" makes a new offer.
            if (deadline) task.offer = null;
            this.#fail(task, jobFailureMessage(code, this.#failedFile(task), this.#tier()), deadline ? "offer" : null);
            return;
          }
          const asset = await this.#readAsset(api, job);
          if (!alive()) return;
          if (asset) {
            void api.invalidate({ fonts: job.kind === "font" }).catch(() => undefined);
            this.#finish(task, "ready", asset);
            if (
              asset.kind === "media" &&
              asset.row.contentType === "image/png" &&
              (task.contentType === "image/svg+xml" || task.contentType === "image/gif")
            ) {
              this.#notify({ type: "info", ...MESSAGES.addedAsPng });
            }
            return;
          }
        }
        if (this.#timers.now() - task.checkingSince >= STALL_AFTER_MS) {
          this.#setPhase(task, "stalled");
          return;
        }
        await this.#sleep(POLL_INTERVAL_MS, signal);
        if (!alive()) return;
        try {
          job = await api.job(jobId);
        } catch (error) {
          if (!alive() || isScopeChange(error)) return;
          if (!isTransient(error)) throw error;
          job = undefined;
        }
        if (!alive()) return;
      }
    } catch (error) {
      if (!alive() || isScopeChange(error)) return;
      this.#failFor(task, error);
    }
  }

  /** The ready file's row, or null on a transient read failure (polled again). */
  async #readAsset(api: UploadApi, job: ValidationJobView): Promise<UploadedAsset | null> {
    const result = job.result as { assetId?: unknown } | null;
    if (typeof result?.assetId !== "string") throw new Error("A ready job named no file");
    try {
      if (job.kind === "font") return { kind: "font", row: await api.font(result.assetId) };
      return { kind: "media", row: await api.media({ id: result.assetId, kind: job.kind === "audio" ? "audio" : "visual" }) };
    } catch (error) {
      if (isTransient(error) && !isScopeChange(error)) return null;
      throw error;
    }
  }

  // --- state -------------------------------------------------------------------

  #failFor(task: Task, error: unknown): void {
    const refusal = refusalMessage(error, this.#failedFile(task), this.#tier());
    if (refusal) {
      const plan = isApiError(error) && (error.code === "plan_feature_required" || error.code === "plan_limit_reached");
      if (plan && refusal.upgradeTier) this.#options.onUpgrade?.(refusal.upgradeTier);
      const expired = isApiError(error) && error.code === "asset_upload_expired";
      const limited = isApiError(error) && error.code === "rate_limited" && !task.offer;
      if (expired) task.offer = null;
      this.#fail(task, refusal, expired || limited ? "offer" : null);
      return;
    }
    // Network, 5xx or an unknown failure before a job exists: start over at the offer, keeping the fingerprint.
    if (task.jobId) {
      this.#fail(task, MESSAGES.failed, null);
      return;
    }
    if (task.completeSent) {
      this.#fail(task, MESSAGES.interrupted, "complete");
      return;
    }
    this.#fail(task, MESSAGES.interrupted, task.offer ? "put" : "offer");
  }

  #fail(task: Task, message: UploadMessage, retry: RetryStep | null): void {
    task.phase = "failed";
    task.message = message;
    task.retry = retry;
    this.#release(task);
    this.#emit();
  }

  #finish(task: Task, phase: "ready" | "duplicate", asset: UploadedAsset): void {
    task.phase = phase;
    task.progress = 1;
    task.asset = asset;
    this.#release(task);
    this.#emit();
    const event: ReadyEvent = { taskId: task.id, section: task.section, asset, duplicate: phase === "duplicate" };
    for (const entry of [...this.#readyListeners]) {
      if (entry.scope.userId !== task.scope.userId || entry.scope.workspaceId !== task.scope.workspaceId) continue;
      if (entry.isCurrent && !entry.isCurrent()) continue;
      try {
        entry.listener(event);
      } catch (error) {
        console.warn(
          JSON.stringify({ level: "error", message: "upload ready listener failed", error: error instanceof Error ? error.name : "unknown" }),
        );
      }
    }
  }

  #setPhase(task: Task, phase: UploadPhase): void {
    if (task.phase === phase) return;
    task.phase = phase;
    task.progress = 0;
    this.#emit();
  }

  /** Progress only moves forward within a phase, and updates the list once per half percent. */
  #setProgress(task: Task, value: number): void {
    const next = Math.min(1, Math.max(task.progress, value));
    if (next === task.progress) return;
    const visible = next === 1 || next - task.progress >= 0.005;
    task.progress = next;
    if (visible) this.#emit();
  }

  /**
   * A new offer is a new attempt: nothing of the previous reservation, its `complete` or its job carries over, so
   * cancel, a scope switch and the next "Try again" all act on the new reservation.
   */
  #beginAttempt(task: Task): void {
    task.offer = null;
    task.completeSent = false;
    task.jobId = null;
    task.asset = null;
    task.checkingSince = 0;
  }

  #halt(task: Task): void {
    task.gone = true;
    task.run += 1;
    task.waiting = null;
    task.abort?.abort();
    task.abort = null;
    task.holdsSlot = false;
  }

  #remove(task: Task): void {
    this.#tasks = this.#tasks.filter((entry) => entry !== task);
    this.#emit();
    this.#pump();
  }

  #find(id: string): Task | undefined {
    return this.#tasks.find((task) => task.id === id && !task.gone);
  }

  #offerFresh(task: Task): boolean {
    return task.offer !== null && task.offer.expiresAt - this.#timers.now() > OFFER_REUSE_MARGIN_MS;
  }

  #failedFile(task: Task): FailedFile {
    return { name: task.file.name, sizeBytes: task.file.size, kind: task.kind, contentType: task.contentType, section: task.section };
  }

  #tier(): PricingTier {
    return this.#options.currentTier?.() ?? "pro";
  }

  #notify(toast: Toast): void {
    if (this.#started) this.#options.notify?.(toast);
  }

  #sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise<void>((resolve, reject) => {
      const handle = this.#timers.setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      const onAbort = () => {
        this.#timers.clearTimeout(handle);
        reject(abortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  #emit(): void {
    if (!this.#started) return;
    this.#snapshot = this.#tasks.map((task) => ({
      id: task.id,
      name: task.file.name,
      sizeBytes: task.file.size,
      kind: task.kind,
      section: task.section,
      scope: task.scope,
      phase: task.phase,
      progress: task.progress,
      message: task.message,
      canCancel: task.phase === "preparing" || task.phase === "uploading",
      canRetry: task.phase === "failed" && task.retry !== null,
      canCheckAgain: task.phase === "stalled",
      asset: task.asset,
    }));
    this.#setLeaveGuard(this.#tasks.some((task) => task.phase === "preparing" || task.phase === "uploading"));
    for (const subscriber of [...this.#subscribers]) subscriber();
  }

  // --- leaving the page --------------------------------------------------------

  /** Asks the browser to warn before the tab closes or reloads. */
  readonly #onBeforeUnload = (event: Event) => {
    event.preventDefault();
    // Older browsers show the warning only when `returnValue` is set.
    (event as BeforeUnloadEvent).returnValue = "";
  };

  /** The page is going: give back every reservation whose bytes were still moving. */
  readonly #onPageHide = () => {
    for (const task of this.#tasks) {
      if ((task.phase === "preparing" || task.phase === "uploading") && task.offer && !task.jobId) {
        this.#options.cancelUpload(task.scope, task.offer.uploadId, { keepalive: true });
      }
    }
  };

  #setLeaveGuard(on: boolean): void {
    const target = this.#options.leaveTarget;
    if (!target || on === this.#leaveGuarded) return;
    this.#leaveGuarded = on;
    if (on) {
      target.addEventListener("beforeunload", this.#onBeforeUnload);
      target.addEventListener("pagehide", this.#onPageHide);
    } else {
      target.removeEventListener("beforeunload", this.#onBeforeUnload);
      target.removeEventListener("pagehide", this.#onPageHide);
    }
  }
}
