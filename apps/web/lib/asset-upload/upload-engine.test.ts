import { describe, expect, test } from "bun:test";
import { ApiError, type WorkspaceScope } from "@narriflow/api-client";
import {
  type CurrentScope,
  type LeaveTarget,
  type LibraryFontRow,
  type LibraryMediaRow,
  MAX_FILES_PER_CALL,
  type OfferAnswer,
  type ReadyEvent,
  type Timers,
  type Toast,
  UploadEngine,
  type UploadItem,
  type ValidationJobView,
  xhrPut,
} from "./upload-engine";

// --- fakes -----------------------------------------------------------------------

/** Lets every queued promise continuation run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

class FakeClock implements Timers {
  time = 1_000_000;
  #timers: Array<{ at: number; callback: () => void }> = [];
  setTimeout = (callback: () => void, ms: number) => {
    const handle = { at: this.time + ms, callback };
    this.#timers.push(handle);
    return handle;
  };
  clearTimeout = (handle: unknown) => {
    this.#timers = this.#timers.filter((entry) => entry !== handle);
  };
  now = () => this.time;
  /** Runs every timer due within `ms`, in order, letting continuations settle between them. */
  async advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      await settle();
      const due = this.#timers.filter((entry) => entry.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.#timers = this.#timers.filter((entry) => entry !== due);
      this.time = due.at;
      due.callback();
    }
    this.time = end;
    await settle();
  }
  pending() {
    return this.#timers.map((entry) => entry.at - this.time);
  }
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const W1: WorkspaceScope = { userId: "u1", workspaceId: "w1" };
const W2: WorkspaceScope = { userId: "u1", workspaceId: "w2" };
const FINGERPRINT = "a".repeat(64);

function mediaRow(id: string, contentType = "image/png"): LibraryMediaRow {
  return {
    id,
    kind: "image",
    animated: false,
    title: "pic",
    contentType,
    sizeBytes: 10,
    width: 10,
    height: 10,
    durationSec: null,
    fingerprint: FINGERPRINT,
    thumbnailUrl: null,
    createdAt: "2026-12-07T00:00:00.000Z",
  } as LibraryMediaRow;
}

const job = (status: "pending" | "ready" | "failed", extra: Partial<ValidationJobView> = {}): ValidationJobView =>
  ({
    jobId: "job-1",
    kind: "visual",
    status,
    result: status === "ready" ? { assetId: "asset-1", fingerprint: FINGERPRINT } : null,
    errorCode: null,
    replayed: false,
    ...extra,
  }) as ValidationJobView;

const networkError = () => new ApiError({ code: "network_error", message: "offline", status: 0 });
const refusal = (code: string, status: number, details?: Record<string, unknown>) =>
  new ApiError({ code, message: code, status, ...(details ? { details } : {}) });

interface PutCall {
  url: string;
  contentType: string;
  onProgress(loaded: number): void;
  signal: AbortSignal;
  answer: Deferred<number>;
}
interface HashCall {
  file: Blob;
  onProgress(bytes: number): void;
  signal: AbortSignal;
  answer: Deferred<string>;
}

function harness(options: { autoHash?: boolean; autoPut?: number | null } = {}) {
  const { autoHash = true } = options;
  let autoPut = options.autoPut === undefined ? 200 : options.autoPut;
  const clock = new FakeClock();
  const calls: string[] = [];
  const cancels: Array<{ workspaceId: string; uploadId: string; keepalive: boolean }> = [];
  const toasts: Toast[] = [];
  const upgrades: string[] = [];
  const puts: PutCall[] = [];
  const hashes: HashCall[] = [];
  let scope: CurrentScope = { ...W1 };
  let offers = 0;
  const handlers = {
    offer: async (_scope: WorkspaceScope): Promise<OfferAnswer> => {
      offers += 1;
      return {
        status: "upload",
        uploadId: `up-${offers}`,
        uploadUrl: `https://r2.example/put-${offers}`,
        contentType: "image/png",
        expiresAt: new Date(clock.time + 3_600_000).toISOString(),
      } as OfferAnswer;
    },
    complete: async (_uploadId: string): Promise<ValidationJobView> => job("pending"),
    job: async (_jobId: string): Promise<ValidationJobView> => job("ready"),
    media: async (ref: { id: string; kind: string }): Promise<LibraryMediaRow> => mediaRow(ref.id),
    font: async (id: string): Promise<LibraryFontRow> => ({ id }) as unknown as LibraryFontRow,
  };
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const leaveTarget: LeaveTarget = {
    addEventListener: (type, listener) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener: (type, listener) => listeners.get(type)?.delete(listener),
  };
  const engine = new UploadEngine({
    api: (bound) => ({
      offer: (input) => {
        calls.push(`${bound.workspaceId}:offer:${input.contentType}`);
        return handlers.offer(bound);
      },
      complete: (uploadId) => {
        calls.push(`${bound.workspaceId}:complete:${uploadId}`);
        return handlers.complete(uploadId);
      },
      job: (jobId) => {
        calls.push(`${bound.workspaceId}:job:${jobId}`);
        return handlers.job(jobId);
      },
      media: (ref) => {
        calls.push(`${bound.workspaceId}:media:${ref.id}:${ref.kind}`);
        return handlers.media(ref);
      },
      font: (id) => {
        calls.push(`${bound.workspaceId}:font:${id}`);
        return handlers.font(id);
      },
      invalidate: async ({ fonts }) => {
        calls.push(`${bound.workspaceId}:invalidate:${fonts}`);
      },
    }),
    cancelUpload: (bound, uploadId, { keepalive }) => cancels.push({ workspaceId: bound.workspaceId, uploadId, keepalive }),
    currentScope: () => scope,
    put: (url, _file, contentType, { onProgress, signal }) => {
      const answer = deferred<number>();
      signal.addEventListener("abort", () => answer.reject(new DOMException("Stopped", "AbortError")), { once: true });
      puts.push({ url, contentType, onProgress, signal, answer });
      if (autoPut !== null) {
        onProgress(5);
        onProgress(10);
        answer.resolve(autoPut);
      }
      return answer.promise;
    },
    fingerprint: (file, { onProgress, signal }) => {
      const answer = deferred<string>();
      signal.addEventListener("abort", () => answer.reject(new DOMException("Stopped", "AbortError")), { once: true });
      hashes.push({ file, onProgress, signal, answer });
      if (autoHash) {
        onProgress(file.size);
        answer.resolve(FINGERPRINT);
      }
      return answer.promise;
    },
    timers: clock,
    notify: (toast) => toasts.push(toast),
    onUpgrade: (tier) => upgrades.push(tier),
    currentTier: () => "pro",
    leaveTarget,
  });
  engine.start();
  const snapshots: Array<readonly UploadItem[]> = [];
  engine.subscribe(() => snapshots.push(engine.getSnapshot()));
  return {
    engine,
    clock,
    calls,
    cancels,
    toasts,
    upgrades,
    puts,
    hashes,
    handlers,
    snapshots,
    listeners,
    setScope(next: CurrentScope) {
      scope = next;
      engine.setScope(next);
    },
    setPut(status: number | null) {
      autoPut = status;
    },
    items: () => engine.getSnapshot(),
    item: (id: string) => engine.getSnapshot().find((entry) => entry.id === id),
    add: (files: File[], section: "media" | "font" | "image" | "video" | "audio" = "media", at: WorkspaceScope = W1) =>
      engine.addFiles(files, { section }, at),
  };
}

const png = (name = "pic.png", size = 10) => new File([new Uint8Array(size)], name, { type: "image/png" });

// --- tests -----------------------------------------------------------------------

describe("the happy path", () => {
  test("fingerprints, offers, PUTs with the server's content type, completes, polls and hands the row over", async () => {
    const h = harness();
    const ready: ReadyEvent[] = [];
    h.engine.onReady((event) => ready.push(event), W1);
    const [id] = h.add([new File([new Uint8Array(10)], "photo.PNG", { type: "" })]);
    expect(id).toBeDefined();
    await h.clock.advance(0);
    expect(h.calls).toEqual(["w1:offer:image/png", "w1:complete:up-1"]);
    expect(h.puts.map((put) => [put.url, put.contentType])).toEqual([["https://r2.example/put-1", "image/png"]]);
    expect(h.item(id!)?.phase).toBe("checking");
    await h.clock.advance(1_500);
    expect(h.calls.slice(2)).toEqual(["w1:job:job-1", "w1:media:asset-1:visual", "w1:invalidate:false"]);
    expect(h.item(id!)).toMatchObject({ phase: "ready", progress: 1 });
    expect(ready).toEqual([{ taskId: id!, section: "media", asset: { kind: "media", row: mediaRow("asset-1") }, duplicate: false }]);
  });

  test("progress never goes back within a phase and is 100% before checking", async () => {
    const h = harness({ autoPut: null });
    const [id] = h.add([png("a.png", 100)]);
    await h.clock.advance(0);
    const put = h.puts[0]!;
    put.onProgress(60);
    put.onProgress(40); // a late, smaller event
    expect(h.item(id!)).toMatchObject({ phase: "uploading", progress: 0.6 });
    put.answer.resolve(200);
    await h.clock.advance(0);
    const phases: Array<[string, number]> = h.snapshots.map((list) => [list[0]!.phase, list[0]!.progress]);
    for (let index = 1; index < phases.length; index += 1) {
      const [phase, progress] = phases[index]!;
      const [previousPhase, previousProgress] = phases[index - 1]!;
      if (phase === previousPhase) expect(progress).toBeGreaterThanOrEqual(previousProgress);
    }
    const lastUploading = phases.filter(([phase]) => phase === "uploading").at(-1);
    expect(lastUploading?.[1]).toBe(1);
    expect(h.item(id!)?.phase).toBe("checking");
  });

  test("a font is read from the font list and invalidates the fonts", async () => {
    const h = harness();
    h.handlers.offer = async () =>
      ({ status: "upload", uploadId: "up-f", uploadUrl: "https://r2.example/f", contentType: "font/ttf", expiresAt: new Date(h.clock.time + 3_600_000).toISOString() }) as OfferAnswer;
    h.handlers.complete = async () => job("ready", { kind: "font" });
    const ready: ReadyEvent[] = [];
    h.engine.onReady((event) => ready.push(event), W1);
    h.engine.addFiles([new File([new Uint8Array(4)], "Brand.ttf", { type: "" })], { section: "font" }, W1);
    await h.clock.advance(0);
    expect(h.calls).toEqual(["w1:offer:font/ttf", "w1:complete:up-f", "w1:font:asset-1", "w1:invalidate:true"]);
    expect(ready[0]?.asset).toEqual({ kind: "font", row: { id: "asset-1" } as unknown as LibraryFontRow });
  });

  test("an SVG stored as PNG says so once", async () => {
    const h = harness();
    h.handlers.complete = async () => job("ready");
    h.add([new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" })]);
    await h.clock.advance(0);
    expect(h.calls[0]).toBe("w1:offer:image/svg+xml");
    expect(h.toasts.filter((toast) => toast.title === "Added as PNG")).toHaveLength(1);
  });
});

describe("duplicates and refusals", () => {
  test("a duplicate offer ends with the existing row and uploads nothing", async () => {
    const h = harness();
    h.handlers.offer = async () => ({ status: "duplicate", kind: "image", asset: mediaRow("existing") }) as OfferAnswer;
    const ready: ReadyEvent[] = [];
    h.engine.onReady((event) => ready.push(event), W1);
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    expect(h.puts).toHaveLength(0);
    expect(h.item(id!)).toMatchObject({ phase: "duplicate", asset: { kind: "media", row: mediaRow("existing") } });
    expect(ready[0]).toMatchObject({ duplicate: true });
    expect(h.toasts).toEqual([{ type: "info", title: "Already in your library" }]);
  });

  test("a file the browser can judge is refused with its message and no request", () => {
    const h = harness();
    const ids = h.add([new File([], "empty.png", { type: "image/png" }), new File(["x"], "clip.webm", { type: "video/webm" })]);
    expect(ids).toEqual([]);
    expect(h.calls).toEqual([]);
    expect(h.toasts).toEqual([
      { type: "error", title: "“empty.png” is empty", description: "Choose a file that has content." },
      { type: "error", title: "WebM isn't supported", description: "Export the video as MP4 and upload that." },
    ]);
  });

  test("25 files: the first 20 are taken and one toast says so", () => {
    const h = harness({ autoHash: false });
    const ids = h.add(Array.from({ length: 25 }, (_, index) => png(`f${index}.png`)));
    expect(ids).toHaveLength(MAX_FILES_PER_CALL);
    expect(h.toasts).toEqual([{ type: "info", title: "Add up to 20 files at a time", description: "The first 20 were added." }]);
  });

  test("two files move bytes at a time", async () => {
    const h = harness({ autoHash: false });
    h.add([png("a.png"), png("b.png"), png("c.png")]);
    await h.clock.advance(0);
    expect(h.hashes).toHaveLength(2);
    h.hashes[0]!.answer.resolve(FINGERPRINT);
    await h.clock.advance(0);
    expect(h.hashes).toHaveLength(3);
  });

  test("quota reached mid-batch: the refused file says how much room is left and the rest go on", async () => {
    const h = harness();
    let count = 0;
    const base = h.handlers.offer;
    h.handlers.offer = async (scope) => {
      count += 1;
      if (count === 2) {
        throw refusal("asset_library_storage_full", 409, {
          usedBytes: 1,
          reservedBytes: 0,
          limitBytes: 2,
          availableBytes: 5 * 1024 * 1024,
          requiredTier: "business",
        });
      }
      return base(scope);
    };
    const [a, b] = h.add([png("a.png"), new File([new Uint8Array(20 * 1024 * 1024)], "big.png", { type: "image/png" })]);
    await h.clock.advance(1_500);
    expect(h.item(a!)?.phase).toBe("ready");
    expect(h.item(b!)).toMatchObject({
      phase: "failed",
      canRetry: false,
      message: {
        title: "Your library is full",
        description: "This file needs 20 MB and you have 5 MB left. Delete files or upgrade to Business for 250 GB.",
        upgradeTier: "business",
      },
    });
    expect(h.upgrades).toEqual([]);
  });

  test("a plan refusal opens the upgrade prompt for the offered tier", async () => {
    const h = harness();
    h.handlers.offer = async () => {
      throw refusal("plan_feature_required", 402, { currentTier: "creator", requiredTier: "pro", feature: "brand.customFonts" });
    };
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    expect(h.upgrades).toEqual(["pro"]);
    expect(h.item(id!)).toMatchObject({ phase: "failed", message: { upgradeTier: "pro" } });
  });

  test("a file that passes the browser check and fails validation shows its message without Try again", async () => {
    const h = harness();
    h.handlers.job = async () => job("failed", { errorCode: "visual_asset_codec_unsupported" });
    const [id] = h.add([new File(["x"], "clip.mov", { type: "video/quicktime" })]);
    await h.clock.advance(1_500);
    expect(h.item(id!)).toMatchObject({
      phase: "failed",
      canRetry: false,
      message: { title: "This video can't be used" },
    });
  });

  test("a validation deadline offers Try again, which makes a new offer", async () => {
    const h = harness();
    h.handlers.job = async () => job("failed", { errorCode: "asset_validation_deadline" });
    const [id] = h.add([png()]);
    await h.clock.advance(1_500);
    expect(h.item(id!)).toMatchObject({ phase: "failed", canRetry: true, message: { title: "Checking took too long" } });
    h.handlers.job = async () => job("ready");
    h.engine.retry(id!);
    await h.clock.advance(1_500);
    expect(h.calls.filter((call) => call.includes(":offer:"))).toHaveLength(2);
    expect(h.puts).toHaveLength(2);
    expect(h.item(id!)?.phase).toBe("ready");
  });
});

describe("retry and backoff", () => {
  test("network drop mid-PUT: three retries at 1 s, 3 s and 9 s, then Try again uploads once more and finishes", async () => {
    const h = harness({ autoPut: 0 });
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    expect(h.puts).toHaveLength(1);
    await h.clock.advance(999);
    expect(h.puts).toHaveLength(1);
    await h.clock.advance(1);
    expect(h.puts).toHaveLength(2);
    await h.clock.advance(3_000);
    expect(h.puts).toHaveLength(3);
    await h.clock.advance(9_000);
    expect(h.puts).toHaveLength(4);
    expect(h.item(id!)).toMatchObject({ phase: "failed", canRetry: true, message: { title: "Upload interrupted" } });
    expect(h.calls.filter((call) => call.includes(":complete:"))).toHaveLength(0);

    // Back online: the offer still has most of its hour, so it is reused.
    const ready: ReadyEvent[] = [];
    h.engine.onReady((event) => ready.push(event), W1);
    h.handlers.complete = async () => job("ready");
    h.setPut(200);
    h.engine.retry(id!);
    await h.clock.advance(0);
    expect(h.puts).toHaveLength(5);
    expect(h.calls.filter((call) => call.includes(":offer:"))).toHaveLength(1);
    expect(ready).toHaveLength(1);
    expect(h.item(id!)?.phase).toBe("ready");
  });

  test("Try again on a PUT whose offer has under a minute left makes a new offer and gives the old one back", async () => {
    const h = harness({ autoPut: 0 });
    const [id] = h.add([png()]);
    await h.clock.advance(13_000);
    expect(h.item(id!)?.phase).toBe("failed");
    h.clock.time += 3_600_000 - 50_000; // 50 s left on the hour
    h.engine.retry(id!);
    await h.clock.advance(0);
    expect(h.cancels).toEqual([{ workspaceId: "w1", uploadId: "up-1", keepalive: false }]);
    expect(h.calls.filter((call) => call.includes(":offer:"))).toHaveLength(2);
    expect(h.puts.at(-1)?.url).toBe("https://r2.example/put-2");
  });

  test("dismissing a failed upload gives its reservation back", async () => {
    const h = harness({ autoPut: 0 });
    const [id] = h.add([png()]);
    await h.clock.advance(13_000);
    expect(h.item(id!)?.phase).toBe("failed");
    h.engine.dismiss(id!);
    expect(h.cancels).toEqual([{ workspaceId: "w1", uploadId: "up-1", keepalive: false }]);
    expect(h.items()).toEqual([]);
  });

  test("a rate-limited offer can be tried again", async () => {
    const h = harness();
    h.handlers.offer = async () => {
      throw refusal("rate_limited", 429);
    };
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    expect(h.item(id!)).toMatchObject({ phase: "failed", canRetry: true, message: { title: "Too many uploads at once" } });
  });

  test("a 403 from storage fails at once; Try again makes a new offer", async () => {
    const h = harness({ autoPut: 403 });
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    expect(h.puts).toHaveLength(1);
    expect(h.item(id!)).toMatchObject({ phase: "failed", canRetry: true });
    h.engine.retry(id!);
    await h.clock.advance(0);
    expect(h.calls.filter((call) => call.includes(":offer:"))).toHaveLength(2);
  });

  test("a lost complete response is retried as complete; exactly one PUT", async () => {
    const h = harness();
    let completes = 0;
    h.handlers.complete = async () => {
      completes += 1;
      if (completes === 1) throw networkError();
      return job("pending");
    };
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    expect(completes).toBe(1);
    await h.clock.advance(1_000);
    expect(completes).toBe(2);
    expect(h.puts).toHaveLength(1);
    expect(h.item(id!)?.phase).toBe("checking");
  });

  test("complete failing four times offers Try again, which sends complete again and never a second PUT", async () => {
    const h = harness();
    h.handlers.complete = async () => {
      throw refusal("internal_error", 500);
    };
    const [id] = h.add([png()]);
    await h.clock.advance(13_000);
    expect(h.calls.filter((call) => call.includes(":complete:"))).toHaveLength(4);
    expect(h.item(id!)).toMatchObject({ phase: "failed", canRetry: true });
    h.handlers.complete = async () => job("pending");
    h.engine.retry(id!);
    await h.clock.advance(0);
    expect(h.calls.filter((call) => call.includes(":complete:"))).toHaveLength(5);
    expect(h.puts).toHaveLength(1);
  });

  test("an offer that expired while the laptop slept: Try again makes a new offer and uploads again", async () => {
    const h = harness();
    let completes = 0;
    h.handlers.complete = async () => {
      completes += 1;
      if (completes === 1) throw refusal("asset_upload_expired", 409);
      return job("pending");
    };
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    expect(h.item(id!)).toMatchObject({ phase: "failed", canRetry: true, message: { title: "Upload interrupted" } });
    h.engine.retry(id!);
    await h.clock.advance(0);
    expect(h.calls.filter((call) => call.includes(":offer:"))).toHaveLength(2);
    expect(h.puts.map((put) => put.url)).toEqual(["https://r2.example/put-1", "https://r2.example/put-2"]);
    expect(h.item(id!)?.phase).toBe("checking");
  });

  test("expired at complete, then the replacement offer drops: Try again makes another offer and finishes", async () => {
    const h = harness();
    let completes = 0;
    h.handlers.complete = async () => {
      completes += 1;
      if (completes === 1) throw refusal("asset_upload_expired", 409);
      return job("pending");
    };
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    expect(h.item(id!)).toMatchObject({ phase: "failed", canRetry: true });
    const offer = h.handlers.offer;
    let dropNext = true;
    h.handlers.offer = async (bound) => {
      if (dropNext) {
        dropNext = false;
        throw networkError();
      }
      return offer(bound);
    };
    h.engine.retry(id!);
    await h.clock.advance(0);
    expect(h.item(id!)).toMatchObject({ phase: "failed", canRetry: true, message: { title: "Upload interrupted" } });
    h.engine.retry(id!);
    await h.clock.advance(1_500);
    expect(h.item(id!)?.phase).toBe("ready");
    expect(h.calls.filter((call) => call.includes(":offer:"))).toHaveLength(3);
    expect(h.calls.filter((call) => call.includes(":complete:"))).toEqual(["w1:complete:up-1", "w1:complete:up-2"]);
    expect(h.puts.map((put) => put.url)).toEqual(["https://r2.example/put-1", "https://r2.example/put-2"]);
  });

  test("a typed 4xx at complete is final", async () => {
    const h = harness();
    h.handlers.complete = async () => {
      throw refusal("asset_upload_size_mismatch", 422);
    };
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    expect(h.item(id!)).toMatchObject({ phase: "failed", canRetry: false, message: { title: "“pic.png” couldn't be read" } });
    expect(h.calls.filter((call) => call.includes(":complete:"))).toHaveLength(1);
  });

  test("validation slower than 11 minutes stalls on the same job; Check again resumes it with no second upload", async () => {
    const h = harness();
    h.handlers.job = async () => job("pending");
    const [id] = h.add([png()]);
    await h.clock.advance(11 * 60_000 - 1);
    expect(h.item(id!)?.phase).toBe("checking");
    await h.clock.advance(1_500);
    expect(h.item(id!)).toMatchObject({ phase: "stalled", canCheckAgain: true, canRetry: false });
    const polls = h.calls.filter((call) => call.includes(":job:")).length;
    await h.clock.advance(60_000);
    expect(h.calls.filter((call) => call.includes(":job:"))).toHaveLength(polls);
    h.handlers.job = async () => job("ready");
    h.engine.checkAgain(id!);
    await h.clock.advance(1_500);
    expect(h.item(id!)?.phase).toBe("ready");
    expect(h.calls.filter((call) => call.includes(":job:job-1")).length).toBe(polls + 1);
    expect(h.puts).toHaveLength(1);
    expect(h.calls.filter((call) => call.includes(":offer:"))).toHaveLength(1);
  });

  test("a network failure while polling keeps polling", async () => {
    const h = harness();
    let reads = 0;
    h.handlers.job = async () => {
      reads += 1;
      if (reads === 1) throw networkError();
      return job("ready");
    };
    const [id] = h.add([png()]);
    await h.clock.advance(3_000);
    expect(h.item(id!)?.phase).toBe("ready");
  });
});

describe("cancel", () => {
  test("during hashing: the worker stops and the row leaves; no upload existed, so nothing to cancel", async () => {
    const h = harness({ autoHash: false });
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    h.engine.cancel(id!);
    expect(h.hashes[0]!.signal.aborted).toBe(true);
    expect(h.items()).toEqual([]);
    await h.clock.advance(0);
    expect(h.calls).toEqual([]);
    expect(h.cancels).toEqual([]);
  });

  test("during the PUT: the request aborts, cancelUpload runs once, the row leaves", async () => {
    const h = harness({ autoPut: null });
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    h.engine.cancel(id!);
    expect(h.puts[0]!.signal.aborted).toBe(true);
    await h.clock.advance(20_000);
    expect(h.cancels).toEqual([{ workspaceId: "w1", uploadId: "up-1", keepalive: false }]);
    expect(h.items()).toEqual([]);
    expect(h.calls.filter((call) => call.includes(":complete:"))).toHaveLength(0);
  });

  test("while the offer is on its way: the reservation is given back when the offer answers", async () => {
    const h = harness();
    const offer = deferred<OfferAnswer>();
    h.handlers.offer = () => offer.promise;
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    h.engine.cancel(id!);
    offer.resolve({ status: "upload", uploadId: "up-late", uploadUrl: "u", contentType: "image/png", expiresAt: "2030-01-01T00:00:00Z" } as OfferAnswer);
    await h.clock.advance(0);
    expect(h.cancels).toEqual([{ workspaceId: "w1", uploadId: "up-late", keepalive: false }]);
    expect(h.puts).toHaveLength(0);
  });

  test("during the PUT of a validation-deadline retry: the new reservation is given back", async () => {
    const h = harness();
    h.handlers.job = async () => job("failed", { errorCode: "asset_validation_deadline" });
    const [id] = h.add([png()]);
    await h.clock.advance(1_500);
    expect(h.item(id!)).toMatchObject({ phase: "failed", canRetry: true });
    h.setPut(null);
    h.engine.retry(id!);
    await h.clock.advance(0);
    expect(h.item(id!)?.phase).toBe("uploading");
    expect(h.puts).toHaveLength(2);
    h.engine.cancel(id!);
    expect(h.puts[1]!.signal.aborted).toBe(true);
    expect(h.cancels).toEqual([{ workspaceId: "w1", uploadId: "up-2", keepalive: false }]);
    expect(h.items()).toEqual([]);
  });

  test("is not offered once checking", async () => {
    const h = harness();
    h.handlers.job = async () => job("pending");
    const [id] = h.add([png()]);
    await h.clock.advance(0);
    expect(h.item(id!)).toMatchObject({ phase: "checking", canCancel: false });
    h.engine.cancel(id!);
    expect(h.item(id!)?.phase).toBe("checking");
  });
});

describe("the scope fence", () => {
  test("a Workspace switch during hashing aborts the hash, sends nothing, and calls no listener", async () => {
    const h = harness({ autoHash: false });
    const heard: string[] = [];
    h.engine.onReady(() => heard.push("w1"), W1);
    h.engine.onReady(() => heard.push("w2"), W2);
    h.add([png()]);
    await h.clock.advance(0);
    h.setScope(W2);
    expect(h.hashes[0]!.signal.aborted).toBe(true);
    expect(h.items()).toEqual([]);
    await h.clock.advance(20_000);
    expect(h.calls).toEqual([]);
    expect(heard).toEqual([]);
  });

  test("a switch during the PUT aborts it and cancels on the old Workspace", async () => {
    const h = harness({ autoPut: null });
    const heard: string[] = [];
    h.engine.onReady(() => heard.push("w1"), W1);
    h.engine.onReady(() => heard.push("w2"), W2);
    h.add([png()]);
    await h.clock.advance(0);
    h.setScope(W2);
    expect(h.puts[0]!.signal.aborted).toBe(true);
    expect(h.cancels).toEqual([{ workspaceId: "w1", uploadId: "up-1", keepalive: false }]);
    expect(h.items()).toEqual([]);
    await h.clock.advance(20_000);
    expect(h.calls.filter((call) => call.includes(":complete:"))).toHaveLength(0);
    expect(heard).toEqual([]);
  });

  test("a switch during checking drops the row, cancels nothing, and the finish reaches no listener", async () => {
    const h = harness();
    const read = deferred<ValidationJobView>();
    h.handlers.job = () => read.promise;
    const heard: string[] = [];
    h.engine.onReady(() => heard.push("w1"), W1);
    h.engine.onReady(() => heard.push("w2"), W2);
    h.add([png()]);
    await h.clock.advance(1_500);
    h.setScope(W2);
    expect(h.items()).toEqual([]);
    read.resolve(job("ready"));
    await h.clock.advance(5_000);
    expect(h.cancels).toEqual([]);
    expect(heard).toEqual([]);
    expect(h.calls.some((call) => call.includes(":media:"))).toBe(false);
  });

  test("a switch during the PUT of a validation-deadline retry cancels the new reservation on the old Workspace", async () => {
    const h = harness();
    const heard: string[] = [];
    h.engine.onReady(() => heard.push("w1"), W1);
    h.engine.onReady(() => heard.push("w2"), W2);
    h.handlers.job = async () => job("failed", { errorCode: "asset_validation_deadline" });
    const [id] = h.add([png()]);
    await h.clock.advance(1_500);
    h.setPut(null);
    h.handlers.job = async () => job("ready");
    h.engine.retry(id!);
    await h.clock.advance(0);
    expect(h.puts).toHaveLength(2);
    h.setScope(W2);
    expect(h.puts[1]!.signal.aborted).toBe(true);
    expect(h.cancels).toEqual([{ workspaceId: "w1", uploadId: "up-2", keepalive: false }]);
    expect(h.items()).toEqual([]);
    await h.clock.advance(20_000);
    expect(h.calls.filter((call) => call.includes(":complete:"))).toEqual(["w1:complete:up-1"]);
    expect(heard).toEqual([]);
  });

  test("a sign-out drops tasks without trying to cancel as another user", async () => {
    const h = harness({ autoPut: null });
    h.add([png()]);
    await h.clock.advance(0);
    h.setScope({ userId: null, workspaceId: null });
    expect(h.cancels).toEqual([]);
    expect(h.items()).toEqual([]);
  });

  test("files are refused when the caller's scope is not the tab's", () => {
    const h = harness();
    expect(h.add([png()], "media", W2)).toEqual([]);
  });

  test("a listener whose target is gone (isCurrent false) is not called", async () => {
    const h = harness();
    const heard: string[] = [];
    let open = true;
    h.engine.onReady(() => heard.push("slot"), W1, () => open);
    h.handlers.complete = async () => job("pending");
    h.add([png()]);
    await h.clock.advance(0);
    open = false;
    await h.clock.advance(1_500);
    expect(heard).toEqual([]);
  });

  test("stop (sign-out, unmount) aborts in-flight work and updates nothing afterwards", async () => {
    const h = harness({ autoPut: null });
    h.add([png()]);
    await h.clock.advance(0);
    const updates = h.snapshots.length;
    h.engine.stop();
    expect(h.puts[0]!.signal.aborted).toBe(true);
    await h.clock.advance(20_000);
    expect(h.snapshots.length).toBe(updates);
    expect(h.toasts).toEqual([]);
  });
});

describe("leaving the page", () => {
  test("the leave warning is registered only while bytes move, and pagehide cancels with keepalive", async () => {
    const h = harness({ autoPut: null });
    h.handlers.job = async () => job("pending");
    expect(h.listeners.get("beforeunload")?.size ?? 0).toBe(0);
    h.add([png()]);
    expect(h.listeners.get("beforeunload")?.size).toBe(1);
    await h.clock.advance(0);
    const event = new Event("beforeunload", { cancelable: true });
    for (const listener of h.listeners.get("beforeunload")!) listener(event);
    expect(event.defaultPrevented).toBe(true);
    for (const listener of h.listeners.get("pagehide")!) listener(new Event("pagehide"));
    expect(h.cancels).toEqual([{ workspaceId: "w1", uploadId: "up-1", keepalive: true }]);
    h.puts[0]!.answer.resolve(200);
    await h.clock.advance(0);
    expect(h.listeners.get("beforeunload")?.size).toBe(0);
    expect(h.listeners.get("pagehide")?.size).toBe(0);
  });
});

describe("xhrPut", () => {
  class FakeXhr {
    static last: FakeXhr | null = null;
    headers: Record<string, string> = {};
    method = "";
    url = "";
    body: unknown = null;
    status = 0;
    aborted = false;
    upload: { onprogress: ((event: { loaded: number }) => void) | null } = { onprogress: null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    constructor() {
      FakeXhr.last = this;
    }
    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name] = value;
    }
    send(body: unknown) {
      this.body = body;
    }
    abort() {
      this.aborted = true;
    }
  }
  const Request = FakeXhr as unknown as new () => XMLHttpRequest;

  test("PUTs the file with only the content type and reports progress and status", async () => {
    const progress: number[] = [];
    const file = png();
    const done = xhrPut("https://r2.example/x", file, "image/png", { onProgress: (loaded) => progress.push(loaded), signal: new AbortController().signal }, Request);
    const xhr = FakeXhr.last!;
    expect([xhr.method, xhr.url, xhr.headers, xhr.body]).toEqual(["PUT", "https://r2.example/x", { "Content-Type": "image/png" }, file]);
    xhr.upload.onprogress?.({ loaded: 4 });
    xhr.status = 200;
    xhr.onload?.();
    expect(await done).toBe(200);
    expect(progress).toEqual([4]);
  });

  test("a network error answers 0 and an abort rejects and aborts the request", async () => {
    const failing = xhrPut("u", png(), "image/png", { onProgress: () => {}, signal: new AbortController().signal }, Request);
    FakeXhr.last!.onerror?.();
    expect(await failing).toBe(0);
    const controller = new AbortController();
    const stopped = xhrPut("u", png(), "image/png", { onProgress: () => {}, signal: controller.signal }, Request);
    controller.abort();
    expect(FakeXhr.last!.aborted).toBe(true);
    await expect(stopped).rejects.toThrow("Stopped");
  });
});

describe("video poster extraction and synchronous complete", () => {
  test("extracts a video poster in parallel with the PUT and sends it to complete", async () => {
    const completedWith: unknown[] = [];
    let posterCalled = 0;
    const samplePoster = { contentType: "image/webp" as const, data: "UklGRhIAAABXRUJQVlA4TAYAAAAvAAAAAAfQ//73v/+BiOh/AAA=" };
    const clock = new FakeClock();
    const api: UploadApi = {
      offer: async () => ({ status: "upload", uploadId: "up-vid", uploadUrl: "https://r2.test/v.mp4", contentType: "video/mp4", expiresAt: "2030-01-01T00:00:00Z" }),
      complete: async (uploadId, options) => {
        completedWith.push({ uploadId, options });
        return { jobId: "job-vid", kind: "visual", status: "ready", result: { assetId: "vid-1", fingerprint: "f".repeat(64) }, errorCode: null, replayed: false };
      },
      job: async () => { throw new Error("should not poll when complete returns ready"); },
      media: async () => ({ id: "vid-1", kind: "video", animated: false, title: "clip", contentType: "video/mp4", sizeBytes: 12, width: 1280, height: 720, durationSec: 5, fingerprint: "f".repeat(64), thumbnailUrl: "https://r2.test/t.webp", createdAt: "2026-12-08T00:00:00Z" }),
      font: async () => { throw new Error("unexpected"); },
      invalidate: async () => {},
    };
    const engine = new UploadEngine({
      api: () => api,
      cancelUpload: () => {},
      currentScope: () => W1,
      fingerprint: async () => "f".repeat(64),
      put: async (_url, _file, _ct, opts) => { opts.onProgress(12); return 200; },
      extractPoster: async () => { posterCalled += 1; return samplePoster; },
      timers: clock,
    });
    engine.start();
    const [id] = engine.addFiles([new File([new Uint8Array(12)], "clip.mp4", { type: "video/mp4" })], { section: "media" }, W1);
    await clock.advance(0);
    expect(posterCalled).toBe(1);
    expect(completedWith).toEqual([{ uploadId: "up-vid", options: { poster: samplePoster } }]);
    expect(engine.getSnapshot().find((t) => t.id === id)?.phase).toBe("ready");
  });
});
