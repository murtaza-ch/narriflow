import type { BrandProfileUpdateInput, BrandVisualIdentity } from "@narriflow/validators";

/** A profile field write without its revision; the queue adds the acknowledged one. */
export type ProfilePatch = Omit<BrandProfileUpdateInput, "revision" | "identity">;

/** An edit of the identity, applied to whatever identity is current when it is sent. */
export type IdentityChange = (identity: BrandVisualIdentity) => BrandVisualIdentity;

export interface AcknowledgedProfile {
  revision: number;
  identity: BrandVisualIdentity;
}

export type SaveStatus = "idle" | "saving" | "saved" | "failed";

export interface ProfileWriteQueueOptions {
  /** Sends one PATCH at `revision` and resolves with the profile the server kept. */
  send: (body: BrandProfileUpdateInput) => Promise<AcknowledgedProfile>;
  /** A write was refused; the queue has dropped it and what was queued after it. */
  onFailure: (error: unknown) => void;
}

/**
 * The one writer of a Brand Profile. Writes go out one at a time, each at the
 * revision the previous one returned, so two quick edits never start from the
 * same revision. The server replaces the whole identity, and logo and colours
 * share it, so identity edits are kept as changes: when a write is sent, the
 * changes queued so far are applied to the last acknowledged identity and go
 * out as one write. An edit that started earlier (a logo upload) can never send
 * an identity it captured before another edit was saved.
 *
 * A change may also be shown without committing it (a slider being dragged);
 * the same control's next change, its commit or `discardPreview` replaces it.
 * A settling change (a colour picker) is shown at once and written once it
 * rests; `flush` writes it now, when the screen goes away.
 *
 * Nothing reports saved unless the server acknowledged it: a refused write
 * drops what was queued behind it (built on the refused revision) and every
 * change still settling, and each dropped write's promise resolves false. A response older than a refetch the
 * queue already adopted never becomes the base again.
 */
/** A write dropped unsent because one queued before it was refused. */
export class ProfileWriteDroppedError extends Error {
  constructor() {
    super("Not saved: an earlier change to this brand was refused");
    this.name = "ProfileWriteDroppedError";
  }
}

export class ProfileWriteQueue {
  private acknowledged: AcknowledgedProfile;
  private queued: IdentityChange[] = [];
  private sending: IdentityChange[] = [];
  /** Uncommitted changes on screen, one per control (a slider, a colour picker). */
  private previews = new Map<string, IdentityChange>();
  /** The identity write that queued changes will join, until it starts sending. */
  private identityJob: Promise<boolean> | null = null;
  private batchFailed = false;
  /** Bumped by each refused write: a job enqueued before it is dropped unsent. */
  private epoch = 0;
  private settling = new Map<string, { change: IdentityChange; timer: ReturnType<typeof setTimeout> }>();
  private chain: Promise<void> = Promise.resolve();
  private outstanding = 0;
  private status: SaveStatus = "idle";
  private listeners = new Set<() => void>();
  private snapshot: { identity: BrandVisualIdentity; status: SaveStatus };

  constructor(
    initial: AcknowledgedProfile,
    private readonly options: ProfileWriteQueueOptions,
  ) {
    this.acknowledged = initial;
    this.snapshot = { identity: initial.identity, status: "idle" };
  }

  /** The identity as the screen shows it: acknowledged, with everything sending, queued and previewed applied. */
  view(): { identity: BrandVisualIdentity; status: SaveStatus } {
    return this.snapshot;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** A refetched profile: a newer revision (another session's edit) becomes the base the queued changes apply to. */
  adopt(server: AcknowledgedProfile) {
    if (server.revision <= this.acknowledged.revision) return;
    this.acknowledged = server;
    this.publish();
  }

  /** Shows a change at once and commits it after `delayMs` without a newer one under `key`. */
  settleIdentity(change: IdentityChange, { key, delayMs }: { key: string; delayMs: number }) {
    const pending = this.settling.get(key);
    if (pending) clearTimeout(pending.timer);
    const timer = setTimeout(() => {
      this.settling.delete(key);
      void this.editIdentity(change, { key });
    }, delayMs);
    this.settling.set(key, { change, timer });
    void this.editIdentity(change, { commit: false, key });
  }

  /** Commits every settling change now. */
  flush() {
    for (const [key, { change, timer }] of this.settling) {
      clearTimeout(timer);
      this.settling.delete(key);
      void this.editIdentity(change, { key });
    }
  }

  /** Shows a change at once; `commit: false` only previews it (no write) under the control's `key`. */
  editIdentity(change: IdentityChange, { commit = true, key = "edit" }: { commit?: boolean; key?: string } = {}) {
    if (!commit) {
      this.previews.set(key, change);
      this.publish();
      return Promise.resolve(true);
    }
    this.previews.delete(key);
    this.queued.push(change);
    this.publish();
    if (this.identityJob) return this.identityJob;
    this.identityJob = this.enqueue(async () => {
      this.identityJob = null;
      this.sending = this.queued;
      this.queued = [];
      const identity = this.sending.reduce((current, next) => next(current), this.acknowledged.identity);
      await this.write({ identity, revision: this.acknowledged.revision });
    });
    return this.identityJob;
  }

  discardPreview(key = "edit") {
    if (this.previews.delete(key)) this.publish();
  }

  /** Any other field: written after what is already queued, at the then acknowledged revision. */
  patch(body: ProfilePatch) {
    return this.enqueue(() => this.write({ ...body, revision: this.acknowledged.revision }));
  }

  private async write(body: BrandProfileUpdateInput) {
    try {
      const kept = await this.options.send(body);
      // A refetch that arrived first may already hold a newer revision.
      if (kept.revision >= this.acknowledged.revision) this.acknowledged = kept;
      this.sending = [];
    } catch (error) {
      // The refused write and everything queued behind it were built on the
      // revision the server refused; the screen falls back to the profile it has.
      this.sending = [];
      this.queued = [];
      this.previews.clear();
      // A change still settling was made on the refused profile too: its timer
      // must not write it later on top of the refetched one.
      for (const { timer } of this.settling.values()) clearTimeout(timer);
      this.settling.clear();
      this.epoch += 1;
      // Edits from now on start a new write rather than join the dropped one.
      this.identityJob = null;
      this.options.onFailure(error);
      throw error;
    }
  }

  private enqueue(job: () => Promise<void>): Promise<boolean> {
    if (this.outstanding === 0) this.batchFailed = false;
    this.outstanding += 1;
    this.publish();
    const epoch = this.epoch;
    const run = this.chain.then(() => {
      // Queued behind a write the server refused: dropped, never sent.
      if (epoch !== this.epoch) throw new ProfileWriteDroppedError();
      return job();
    });
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run.then(
      () => {
        this.settle();
        return true;
      },
      () => {
        this.batchFailed = true;
        this.settle();
        return false;
      },
    );
  }

  private settle() {
    this.outstanding -= 1;
    if (this.outstanding === 0) this.status = this.batchFailed ? "failed" : "saved";
    this.publish();
  }

  private publish() {
    const changes = [...this.sending, ...this.queued, ...this.previews.values()];
    const identity = changes.reduce((current, change) => change(current), this.acknowledged.identity);
    const status = this.outstanding > 0 ? "saving" : this.status;
    this.snapshot = { identity, status };
    for (const listener of this.listeners) listener();
  }
}
