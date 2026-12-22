import type { ProjectProgress } from "./durable-objects/project-progress";
import type { RateLimiter } from "./durable-objects/rate-limiter";
import type { LocalFetchMailbox } from "./durable-objects/local-fetch-mailbox";
import type { DevelopmentCloudPort } from "./development-cloud-port";
import type { WakeMessage } from "@narriflow/validators/execution";
import type { ApiMetricsDataset } from "@narriflow/services/api-metrics";
/** Bindings are supplied to an invocation. They are never copied into process.env. */
export interface ApiWorkerBindings {
  [name: string]: unknown;
  ADMISSION_STATE?: "open" | "closed" | "fenced";
  DEV_CLOUD?: DevelopmentCloudPort;
  /** Read only through `database-lane.ts`. */
  HYPERDRIVE_WEB: { readonly connectionString: string };
  HYPERDRIVE_EXEC: { readonly connectionString: string };
  MEDIA_BUCKET: R2Bucket;
  IMPORT_PIPELINE: Workflow;
  RENDER_RUN: Workflow;
  OPERATION_DRIVER: Workflow;
  /** The wake Queue. Local development has none: its deliveries go through `DEV_CLOUD`. */
  WAKES: Queue<WakeMessage>;
  /** This Worker's own `fetch`, near the database (`workflows/placed-relay.ts`). Local development has none. */
  PLACED_SELF: Pick<Fetcher, "fetch">;
  PROJECT_PROGRESS: DurableObjectNamespace<ProjectProgress>;
  RATE_LIMITER: DurableObjectNamespace<RateLimiter>;
  LOCAL_FETCH_MAILBOX: DurableObjectNamespace<LocalFetchMailbox>;
  CF_VERSION_METADATA?: { readonly id: string; readonly tag?: string; readonly timestamp?: string };
  /** Workers Analytics Engine: one point per request (`@narriflow/services/api-metrics`). */
  API_METRICS?: ApiMetricsDataset;
}
