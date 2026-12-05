import { editorDocumentSchema } from "@narriflow/validators";
import {
  claimEditorLease,
  editorDraftKey,
  editorLeaseKey,
  editorSignalKey,
  canWriteEditorStorage,
  loadEditorDraft,
  persistEditorDraft,
  releaseEditorLease,
  removeEditorDraft,
  renewEditorLease,
  EDITOR_LEASE_HEARTBEAT_MS,
} from "./local-editor-draft";
import type { StudioCloudHttp } from "./studio-cloud-http";
import { browserEditorPresence, probeOtherWriter } from "./studio-pending-elsewhere";
import type { OtherWriterProbe } from "./studio-pending-rule";
import {
  parseUnsavedEvent,
  studioChannelName,
  type UnsavedQueryEvent,
  type UnsavedStatusEvent,
} from "./studio-writer-query";
import type {
  StudioCoordinationParticipant,
  StudioDraftRecord,
  StudioSessionIdentity,
  StudioSessionDependencies,
  StudioCloudResetOutcome,
  StudioCloudSaveOutcome,
} from "./studio-editing-session";

type CoordinationEvent =
  | { type: "takeover-request"; ownerId: string; requestId: string }
  | {
      type: "handoff-ready";
      ownerId: string;
      targetId: string;
      requestId: string;
    }
  | UnsavedQueryEvent
  | UnsavedStatusEvent;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function classifyStudioCloudResponse(
  status: number,
  body: unknown,
): Exclude<StudioCloudSaveOutcome, { kind: "saved" }> {
  const errorCode =
    isRecord(body) && typeof body.error === "string"
      ? body.error
      : `editor_http_${status}`;
  if (status === 408) return { kind: "transient", reason: "timeout" };
  if (status === 425) return { kind: "transient", reason: "too-early" };
  if (status === 429) return { kind: "transient", reason: "rate-limited" };
  if (status >= 500) return { kind: "transient", reason: "server" };
  if (status === 401 || status === 403) return { kind: "authentication-lost" };
  if (status === 404) return { kind: "missing" };
  // The explicit Workspace selection moved: the app re-bootstraps, and this
  // write is never replayed into another Workspace.
  if (status === 409 && errorCode !== "workspace_selection_changed") {
    const details = isRecord(body) && isRecord(body.details)
      ? body.details
      : null;
    const currentRevision =
      details &&
      typeof details.currentRevision === "number" &&
      Number.isSafeInteger(details.currentRevision)
        ? details.currentRevision
        : undefined;
    return {
      kind: "revision-conflict",
      ...(currentRevision === undefined ? {} : { currentRevision }),
    };
  }
  return {
    kind: "rejected",
    code: errorCode,
    ...(isRecord(body) && typeof body.message === "string"
      ? { message: body.message }
      : {}),
    ...(isRecord(body) && isRecord(body.details) ? { details: body.details } : {}),
  };
}

function parseSuccessfulCloudWrite(
  status: number,
  body: unknown,
): StudioCloudSaveOutcome {
  if (status < 200 || status >= 300) return classifyStudioCloudResponse(status, body);
  if (
    !isRecord(body) ||
    typeof body.revision !== "number" ||
    !Number.isSafeInteger(body.revision) ||
    body.revision < 0
  ) {
    return { kind: "rejected", code: "invalid_editor_response" };
  }
  const document = editorDocumentSchema.safeParse(body.document);
  if (!document.success) {
    return { kind: "rejected", code: "invalid_editor_response" };
  }
  return { kind: "saved", revision: body.revision, document: document.data };
}

export function parseStudioCoordinationEvent(value: unknown): CoordinationEvent | null {
  if (!isRecord(value) || typeof value.type !== "string") return null;
  if (
    value.type === "takeover-request" &&
    typeof value.ownerId === "string" &&
    typeof value.requestId === "string"
  ) {
    return { type: value.type, ownerId: value.ownerId, requestId: value.requestId };
  }
  if (
    value.type === "handoff-ready" &&
    typeof value.ownerId === "string" &&
    typeof value.targetId === "string" &&
    typeof value.requestId === "string"
  ) {
    return {
      type: value.type,
      ownerId: value.ownerId,
      targetId: value.targetId,
      requestId: value.requestId,
    };
  }
  return parseUnsavedEvent(value);
}

type StudioCoordinationAdapter = StudioSessionDependencies["coordination"];

class BrowserStudioCoordinationAdapter implements StudioCoordinationAdapter {
  private readonly ownerId = crypto.randomUUID();
  private readonly leaseKey: string;
  private readonly generationKey: string;
  private readonly signalKey: string;
  private readonly channelName: string;
  private participant: StudioCoordinationParticipant | null = null;
  private channel: BroadcastChannel | null = null;
  private releaseBrowserLock: (() => void) | null = null;
  private heartbeat: number | null = null;
  private coordinationMode: "web-locks" | "storage" | "degraded" = "degraded";
  private storageAvailable = false;
  private ownsWrites = false;
  private closed = false;
  private generation = 0;
  private handoffInFlight = false;
  private readonly handoffWaiters = new Map<string, () => void>();

  private readonly projectId: string;
  private readonly clipId: string;

  constructor(projectId: string, clipId: string) {
    this.projectId = projectId;
    this.clipId = clipId;
    this.leaseKey = editorLeaseKey(projectId, clipId);
    this.generationKey = `${this.leaseKey}:generation`;
    this.signalKey = editorSignalKey(projectId, clipId);
    this.channelName = studioChannelName(projectId, clipId);
  }

  async start(participant: StudioCoordinationParticipant) {
    this.participant = participant;
    this.openEventTransports();
    if (navigator.locks) {
      try {
        this.coordinationMode = "web-locks";
        const generation = await this.acquireBrowserLock({ ifAvailable: true });
        if (generation !== null) return { kind: "writer" as const, generation };
        return { kind: "reader" as const, generation: this.readGeneration() };
      } catch {
        // Web Locks can exist while being denied by browser policy. The
        // local-storage lease below is the normalized compatibility path.
      }
    }
    if (this.storageAvailable) {
      this.coordinationMode = "storage";
      const claimed = claimEditorLease(
        localStorage,
        this.leaseKey,
        this.ownerId,
        Date.now(),
      );
      if (claimed) {
        this.ownsWrites = true;
        this.generation = this.nextGeneration();
      }
      this.heartbeat = window.setInterval(() => this.heartbeatLease(), EDITOR_LEASE_HEARTBEAT_MS);
      return claimed
        ? { kind: "writer" as const, generation: this.generation }
        : { kind: "reader" as const, generation: this.readGeneration() };
    }
    this.ownsWrites = true;
    this.coordinationMode = "degraded";
    this.generation = Math.max(1, Date.now());
    return { kind: "degraded" as const, generation: this.generation };
  }

  async takeOver(timeoutMs: number) {
    if (this.closed || !this.participant) return { kind: "failed" as const };
    const requestId = crypto.randomUUID();
    let timer = 0;
    const cooperative = new Promise<boolean>((resolve) => {
      this.handoffWaiters.set(requestId, () => resolve(true));
      timer = window.setTimeout(() => resolve(false), timeoutMs);
    });
    this.send({ type: "takeover-request", ownerId: this.ownerId, requestId });
    const handedOff = await cooperative;
    window.clearTimeout(timer);
    this.handoffWaiters.delete(requestId);

    if (navigator.locks && this.coordinationMode === "web-locks") {
      try {
        const generation = await this.acquireBrowserLock({ steal: true });
        if (generation !== null) {
          return { kind: "acquired" as const, generation, forced: !handedOff };
        }
      } catch {
        // Continue through the compatibility fallback.
      }
    }
    if (this.storageAvailable) {
      const claimed = claimEditorLease(
        localStorage,
        this.leaseKey,
        this.ownerId,
        Date.now(),
        true,
      );
      if (!claimed) return { kind: "failed" as const };
      this.ownsWrites = true;
      this.generation = this.nextGeneration();
      return {
        kind: "acquired" as const,
        generation: this.generation,
        forced: !handedOff,
      };
    }
    return { kind: "failed" as const };
  }

  relinquish(): void {
    this.releaseOwnership();
  }

  probeOtherWriter(): Promise<OtherWriterProbe> {
    return probeOtherWriter({
      environment: browserEditorPresence(),
      projectId: this.projectId,
      clipId: this.clipId,
      ignoreOwnerId: this.ownerId,
    });
  }

  close(): void {
    this.closed = true;
    if (this.heartbeat !== null) window.clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.releaseOwnership();
    window.removeEventListener("storage", this.onStorage);
    this.channel?.removeEventListener("message", this.onChannelMessage);
    this.channel?.close();
    this.channel = null;
  }

  private openEventTransports(): void {
    try {
      this.storageAvailable = canWriteEditorStorage(localStorage, this.projectId, this.clipId);
      if (this.storageAvailable) window.addEventListener("storage", this.onStorage);
    } catch {
      // The storage object itself is denied.
      this.storageAvailable = false;
    }
    if (typeof BroadcastChannel !== "undefined") {
      this.channel = new BroadcastChannel(this.channelName);
      this.channel.addEventListener("message", this.onChannelMessage);
    }
  }

  private readonly onChannelMessage = (event: MessageEvent<unknown>) => {
    this.receive(event.data);
  };

  private readonly onStorage = (event: StorageEvent) => {
    if (event.key === this.signalKey && event.newValue) {
      try {
        const envelope = JSON.parse(event.newValue) as { event?: unknown };
        this.receive(envelope.event);
      } catch {
        // Invalid compatibility signals are ignored.
      }
      return;
    }
    if (event.key === this.leaseKey && event.newValue && this.ownsWrites) {
      try {
        const lease = JSON.parse(event.newValue) as { ownerId?: unknown };
        if (typeof lease.ownerId === "string" && lease.ownerId !== this.ownerId) {
          this.ownsWrites = false;
          this.participant?.onOwnershipLost();
        }
      } catch {
        // Lease validation/expiry is handled by the heartbeat path.
      }
    }
  };

  private receive(raw: unknown): void {
    const event = parseStudioCoordinationEvent(raw);
    if (!event || event.ownerId === this.ownerId) return;
    if (
      event.type === "handoff-ready" &&
      event.targetId === this.ownerId
    ) {
      this.handoffWaiters.get(event.requestId)?.();
      return;
    }
    if (event.type === "takeover-request" && this.ownsWrites) {
      void this.handoff(event.ownerId, event.requestId);
      return;
    }
    if (event.type === "unsaved-query" && this.ownsWrites && this.participant) {
      // Only the writing tab answers, from memory; readers and the project page stay silent.
      // A tab that cannot say yet (still starting, or in a state it cannot vouch for) says nothing.
      const dirty = this.participant.isCloudDirty();
      if (dirty === null) return;
      this.channel?.postMessage({
        type: "unsaved-status",
        ownerId: this.ownerId,
        targetId: event.ownerId,
        requestId: event.requestId,
        dirty,
      } satisfies UnsavedStatusEvent);
    }
  }

  private async handoff(targetId: string, requestId: string): Promise<void> {
    if (this.handoffInFlight) return;
    this.handoffInFlight = true;
    try {
      const outcome =
        (await this.participant?.onTakeoverRequested()) ?? "unavailable";
      if (outcome !== "checkpointed") return;
      this.releaseOwnership();
      this.participant?.onOwnershipLost();
      this.send({
        type: "handoff-ready",
        ownerId: this.ownerId,
        targetId,
        requestId,
      });
    } finally {
      this.handoffInFlight = false;
    }
  }

  private send(event: CoordinationEvent): void {
    this.channel?.postMessage(event);
    if (!this.storageAvailable) return;
    try {
      localStorage.setItem(
        this.signalKey,
        JSON.stringify({ nonce: crypto.randomUUID(), event }),
      );
    } catch {
      this.storageAvailable = false;
    }
  }

  private async acquireBrowserLock(
    options: LockOptions,
  ): Promise<number | null> {
    const acquired = new Promise<number | null>((resolve, reject) => {
      let lockWasAcquired = false;
      void navigator.locks
        .request(this.leaseKey, options, async (lock) => {
          if (!lock || this.closed) {
            resolve(null);
            return;
          }
          this.coordinationMode = "web-locks";
          this.ownsWrites = true;
          lockWasAcquired = true;
          this.generation = this.nextGeneration();
          let release!: () => void;
          const held = new Promise<void>((done) => {
            release = done;
          });
          this.releaseBrowserLock = release;
          resolve(this.generation);
          await held;
          this.releaseBrowserLock = null;
          this.ownsWrites = false;
        })
        .catch((error: unknown) => {
          if (!lockWasAcquired) {
            reject(error);
            return;
          }
          if (!this.ownsWrites) return;
          this.releaseBrowserLock = null;
          this.ownsWrites = false;
          this.participant?.onOwnershipLost();
        });
    });
    return acquired;
  }

  private heartbeatLease(): void {
    if (this.closed || !this.storageAvailable) return;
    if (!this.ownsWrites) return;
    const owned = renewEditorLease(
      localStorage,
      this.leaseKey,
      this.ownerId,
      Date.now(),
    );
    if (!owned) {
      this.ownsWrites = false;
      this.participant?.onOwnershipLost();
    }
  }

  private releaseOwnership(): void {
    this.releaseBrowserLock?.();
    this.releaseBrowserLock = null;
    if (
      this.storageAvailable &&
      this.ownsWrites &&
      this.coordinationMode === "storage"
    ) {
      releaseEditorLease(localStorage, this.leaseKey, this.ownerId);
    }
    this.ownsWrites = false;
  }

  private readGeneration(): number {
    if (!this.storageAvailable) return this.generation;
    try {
      const value = Number(localStorage.getItem(this.generationKey));
      return Number.isSafeInteger(value) && value >= 0 ? value : 0;
    } catch {
      return this.generation;
    }
  }

  private nextGeneration(): number {
    const next = this.storageAvailable
      ? this.readGeneration() + 1
      : Math.max(this.generation + 1, Date.now());
    if (this.storageAvailable) {
      try {
        localStorage.setItem(this.generationKey, String(next));
      } catch {
        this.storageAvailable = false;
      }
    }
    return next;
  }
}

export function createBrowserStudioSessionDependencies(
  input: StudioSessionIdentity,
  cloud: StudioCloudHttp,
  preview?: StudioSessionDependencies["preview"],
): StudioSessionDependencies {
  const expectedDraftKey = editorDraftKey(input.userId, input.projectId, input.clipId);
  const assertDraftKey = (key: string) => {
    if (key !== expectedDraftKey) {
      throw new Error("Device Draft key does not match this Studio session");
    }
  };
  return {
    drafts: {
      load: async (key) => {
        assertDraftKey(key);
        return (await loadEditorDraft(
          input.userId,
          input.projectId,
          input.clipId,
        )) as StudioDraftRecord | null;
      },
      write: (record) => persistEditorDraft(record),
      remove: (key, generation) => {
        assertDraftKey(key);
        return removeEditorDraft(input.userId, input.projectId, input.clipId, generation);
      },
    },
    coordination: new BrowserStudioCoordinationAdapter(input.projectId, input.clipId),
    cloud: {
      loadHead: async () => {
        const { status, body } = await cloud.load();
        if (status < 200 || status >= 300) throw new Error(`Could not refresh editor head (${status})`);
        const value = (isRecord(body) ? body : {}) as { revision?: unknown; document?: unknown };
        if (typeof value.revision !== "number" || !Number.isInteger(value.revision)) {
          throw new Error("Editor head returned an invalid revision");
        }
        return {
          revision: value.revision,
          document: editorDocumentSchema.parse(value.document),
        };
      },
      save: async ({ baseRevision, document }) => {
        try {
          const { status, body } = await cloud.save({ baseRevision, document });
          return parseSuccessfulCloudWrite(status, body);
        } catch {
          return {
            kind: "transient",
            reason: navigator.onLine ? "network" : "offline",
          };
        }
      },
      reset: async ({ baseRevision }): Promise<StudioCloudResetOutcome> => {
        try {
          const { status, body } = await cloud.reset({ baseRevision });
          const outcome = parseSuccessfulCloudWrite(status, body);
          return outcome.kind === "saved"
            ? {
                kind: "reset",
                revision: outcome.revision,
                document: outcome.document,
              }
            : outcome;
        } catch {
          return {
            kind: "transient",
            reason: navigator.onLine ? "network" : "offline",
          };
        }
      },
      // Fire-and-forget. A write that cannot be sent leaves the Device Draft as
      // the only copy; nothing here removes it.
      keepalive: ({ baseRevision, document }) => {
        cloud.keepalive({ baseRevision, document });
      },
    },
    ...(preview ? { preview } : {}),
    runtime: {
      now: () => Date.now(),
      createId: () => crypto.randomUUID(),
      setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clearTimeout: (id) => window.clearTimeout(id),
      random: () => Math.random(),
      isOnline: () => navigator.onLine,
      subscribeOnline: (listener) => {
        const onOnline = () => listener(true);
        const onOffline = () => listener(false);
        window.addEventListener("online", onOnline);
        window.addEventListener("offline", onOffline);
        return () => {
          window.removeEventListener("online", onOnline);
          window.removeEventListener("offline", onOffline);
        };
      },
    },
  };
}
