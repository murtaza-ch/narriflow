import { adminMetrics } from "@narriflow/services/admin/metrics";
import type { ApiConfig } from "../../config";
import type { MetricsRouteDeps } from "./metrics";
import { isolateCache } from "./metrics-cache";

export function createMetricsRouteDeps(_config: ApiConfig): MetricsRouteDeps {
  return { metrics: adminMetrics, cached: isolateCache };
}
