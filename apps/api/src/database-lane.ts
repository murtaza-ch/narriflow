import type { ApiWorkerBindings } from "./worker-bindings";

/** Who opens a database scope: a fetch, by its path, or work with no request of its own. */
export type DatabaseCaller = { readonly path: string } | "workflow_step" | "wake_message" | "cron" | "executor_wake" | "development_dispatch";

/** The signed executor commands (`domains/execution/routes.ts`). The laptop's `/api/dev-device/*` stays on the web lane. */
const EXECUTOR_ROUTES = "/api/execution/";

/** The Database Lane of every scope is chosen here and nowhere else (ADR 0019). Page traffic and execution work
 * each have their own Hyperdrive pool and Postgres role. The path selects a pool, never authority: the route still
 * verifies its signature before its first query. */
export function databaseConnectionString(bindings: ApiWorkerBindings, caller: DatabaseCaller): string {
  const web = typeof caller === "object" && !caller.path.startsWith(EXECUTOR_ROUTES);
  return (web ? bindings.HYPERDRIVE_WEB : bindings.HYPERDRIVE_EXEC).connectionString;
}
