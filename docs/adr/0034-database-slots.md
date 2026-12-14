# Database admission is per isolate: three Database Slots, bounded waits

**Status:** accepted, 2026-12-14. Builds on [ADR 0019](0019-serverless-execution.md) (Postgres owns execution). The evidence and the two designs are in `.scratch/clip-selection-eval/v2/max-clips/` (`decision-memory-opus.md`, `decision-memory-fable.md`, `TICKET-database-slots.md`).

## Context

Every fetch, Workflow step and cron run opens its own Prisma client. Each connected client builds a query compiler in the isolate's shared WASM memory, and that memory never shrinks. Under load, Cloudflare packed seven or eight connected clients into one 128 MB isolate, and 43 invocations died with `exceededMemory` in 60 s. Isolates also died at three live clients after an earlier peak of six. Most of those clients were not working: they waited on the Workspace usage lock or on a Hyperdrive slot, and nothing bounded either wait in Postgres.

## Decision

- **At most three connected clients per isolate** (`DATABASE_CLIENTS_PER_ISOLATE`). Fetch, Workflow steps, cron and the dev RPC entry all build clients through `DatabaseScope`, so the gate in `packages/db/src/client.ts` covers them without a list. Durable Objects open no client.
- **The wait sits inside the driver adapter's `connect()`.** `getPrismaClient()` stays synchronous; Prisma awaits `connect()` before it builds the compiler, so a scope waits inside its first query and a scope that never queries takes no slot. One permit covers a client's transactions and reconnects, and returns only after `$disconnect` settles.
- **Bounded, prioritized waits.** A fetch waits at most 4 s and queues ahead of steps; a Workflow step waits at most 8 s. A timeout throws `DatabaseBusyError`: a fetch answers 503 `database_busy` with `Retry-After: 2`, an MCP tool returns a retryable `database_busy` failure with `retryAfterSeconds: 2`, and a step fails retryably so the Workflow retries it with its input and wake intact. A timed-out waiter leaves the queue.
- **Three cases are never refused**, to rule out deadlock and lost work. A scope nested in one that holds a slot (the MCP tool callback) borrows without waiting. A scope reopening after `release()` (selection settling after a paid provider call) and cron (each window is read once) wait at request priority, and when that wait runs out they take a slot over the cap. Over the cap they log `db_client_overdraft`, so more than three live clients needs a nested borrow or 4 s of full contention. A caller that settles against a lease keeps the reopen wait inside its settlement reserve (the selection proposer reserves 40 s: the slot wait, three storage requests and two short transactions).
- **Each waiter takes its own slot.** A waiter checks every 25 ms from its own invocation and takes the permit itself; nothing is handed across invocations, because Workers drops the continuation of an invocation that has ended. Waiters line up request class first, then by arrival, and a waiter takes a slot when fewer waiters are ahead of it than slots are free, so a slow head never idles the other slots. A waiter past its deadline refuses itself and never takes a slot. Deadlines run on the latest time any invocation in the isolate has seen, because invocation clocks can lag one another. A waiter that stops checking in for 250 ms is pruned; a live one pruned while slow to resume rejoins at its original place.
- **Accepted ordering limits.** A nested borrow, or a reopen or cron that waited out its budget, may take a free slot a queued waiter was about to take, and a live waiter silent for 250 ms cannot be told from an ended one, so a slot may go to the waiter behind it. In both cases the waiter keeps its place and its budget, and the cap holds. Strict ordering would need those paths to fail, which reintroduces deadlock and lost work, or a head that may idle free slots.
- **A permit older than 150 s is reclaimed** when another scope would wait, for invocations cancelled mid-scope. Accepted trade-off: a live scope held longer than that is no longer counted, and `db_slot_reclaimed` shows it.
- **No `lock_timeout` on the Workspace usage lock.** A 55P03 in the middle of selection settlement, billing or ingest handoff is read as a domain failure there, and could discard a paid result. The lock queue is bounded first by the cap and by fewer admitted render groups; a server-side bound needs those callers to tell contention from failure first.
- `RENDER_MAX_ADMITTED_GROUPS` is sized to the database (20), not to Modal's container limit.

## Alternatives

- **One engine per isolate.** It removes the per-client compiler, but leaves the lock queue and per-invocation heap unbounded, needs Prisma internals no test can cover before deploy, and would still want a gate sized to the database. Reopen it if slot waits, not database time, limit throughput.
- **Cutting concurrency at the source** (fewer Maintenance continuations). One burst still ratchets WASM memory up for good, so it cannot bound memory. It stays a separate load item.
- **A gate in `DatabaseScope.run()`** before the operation. It admits scopes that never query and cannot cover a reopened client without making `getPrismaClient()` async.

## Consequences

- Under contention a browser sees a 503 after 4 s instead of waiting up to 30 s.
- A step that holds its client across slow I/O blocks a third of its isolate. `heldMs` on `db_client_close` finds it; the fix is `releaseDatabaseClient()`.
- Live gates: no `exceededMemory`; `live` above 3 only with an overdraft line, and overdrafts rare; slot timeouts under 1% of fetch and 2% of background scopes.
