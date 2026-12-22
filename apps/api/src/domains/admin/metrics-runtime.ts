import { adminMetrics } from "@narriflow/services/admin/metrics";
import type { ApiConfig } from "../../config";
import type { MetricsRouteDeps } from "./metrics";
import { createMetricsCache } from "./metrics-cache";

/** One per isolate: the app is rebuilt per request, so answers must outlive it. */
const isolateCache = createMetricsCache();

export function createMetricsRouteDeps(_config: ApiConfig): MetricsRouteDeps {
  return { metrics: adminMetrics, cached: isolateCache };
}
