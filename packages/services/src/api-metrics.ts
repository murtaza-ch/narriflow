/**
 * One Workers Analytics Engine point per API request, and the read the health check uses.
 * Both sides share this layout, so a query cannot read a column the writer moved.
 *
 * index1 route pattern (Analytics Engine samples per index, so a busy route never hides a quiet one)
 * blob1  route pattern   blob2 method   blob3 status class ("2xx" … "5xx")
 * double1 duration ms    double2 status  double3 weight: requests this point stands for
 *
 * The Worker keeps one 2xx response in ten and writes weight 10 for it. Analytics Engine may sample
 * again on its own and records that in `_sample_interval`, so every count and quantile weighs a row
 * by `_sample_interval * toUInt32(double3)`, an integer as the weighted quantile requires. Its docs offer no way to set `_sample_interval` on write.
 */

/** Share of 2xx responses written. Every other status class is written in full. */
export const API_METRICS_SUCCESS_SAMPLE_RATE = 0.1;
const SUCCESS_WEIGHT = Math.round(1 / API_METRICS_SUCCESS_SAMPLE_RATE);
/** Analytics Engine refuses an index over 96 bytes. Route patterns are ASCII. */
const MAX_INDEX_LENGTH = 96;
const SQL_TIMEOUT_MS = 10_000;

export interface ApiMetricsDataset {
  writeDataPoint(point: { indexes: string[]; blobs: string[]; doubles: number[] }): void;
}

export interface ApiRequestMetric {
  route: string;
  method: string;
  status: number;
  durationMs: number;
}

/** Writes one point, or none for a 2xx left out of the sample. Never throws: metrics must not fail a request. */
export function recordApiRequest(dataset: ApiMetricsDataset | undefined, request: ApiRequestMetric, random: () => number = Math.random): void {
  if (!dataset) return;
  const success = request.status >= 200 && request.status < 300;
  if (success && random() >= API_METRICS_SUCCESS_SAMPLE_RATE) return;
  const route = request.route.slice(0, MAX_INDEX_LENGTH);
  try {
    dataset.writeDataPoint({
      indexes: [route],
      blobs: [route, request.method, `${Math.floor(request.status / 100)}xx`],
      doubles: [request.durationMs, request.status, success ? SUCCESS_WEIGHT : 1],
    });
  } catch {
    // A full or unavailable dataset loses a point, never the response.
  }
}

export interface ApiRouteMetrics {
  route: string;
  requests: number;
  serverErrors: number;
  p95Ms: number;
}

export interface ApiMetricsSummary {
  windowHours: number;
  requests: number;
  serverErrors: number;
  /** Busiest first. */
  routes: ApiRouteMetrics[];
}

export interface ReadApiMetricsOptions {
  accountId: string;
  /** Needs Account Analytics Read. */
  apiToken: string;
  /** The `dataset` of the `API_METRICS` binding in `apps/api/wrangler.jsonc`. */
  dataset: string;
  windowHours?: number;
  request?: typeof fetch;
}

/** The query `readApiMetrics` sends. Exported so the runbook and tests quote the real text. */
export function apiMetricsQuery(dataset: string, windowHours: number): string {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(dataset)) throw new Error("Invalid Analytics Engine dataset name");
  if (!Number.isSafeInteger(windowHours) || windowHours < 1 || windowHours > 24 * 90) throw new Error("Invalid metrics window");
  // The weighted quantile takes an unsigned integer weight, and every double is a Float64. double3 is
  // always 1 or 10, so the conversion is exact.
  const weight = "_sample_interval * toUInt32(double3)";
  return `SELECT blob1 AS route, SUM(${weight}) AS requests, sumIf(${weight}, blob3 = '5xx') AS serverErrors, `
    + `quantileExactWeighted(0.95)(double1, ${weight}) AS p95Ms FROM ${dataset} `
    + `WHERE timestamp > NOW() - INTERVAL '${windowHours}' HOUR GROUP BY route ORDER BY requests DESC FORMAT JSON`;
}

/** p95 per route and the 5xx count over the last `windowHours` (default 1), from the Analytics Engine SQL API. */
export async function readApiMetrics(options: ReadApiMetricsOptions): Promise<ApiMetricsSummary> {
  const windowHours = options.windowHours ?? 1;
  const query = apiMetricsQuery(options.dataset, windowHours);
  const request = options.request ?? fetch;
  const response = await request(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(options.accountId)}/analytics_engine/sql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${options.apiToken}` },
    body: query,
    signal: AbortSignal.timeout(SQL_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Analytics Engine query failed with status ${response.status}`);
  const body = await response.json() as { data?: Array<Record<string, unknown>> };
  // Counts can arrive as strings: the SQL API returns 64-bit integers that way.
  const routes = (body.data ?? []).map((row): ApiRouteMetrics => ({
    route: String(row.route ?? ""),
    requests: Number(row.requests ?? 0),
    serverErrors: Number(row.serverErrors ?? 0),
    p95Ms: Number(row.p95Ms ?? 0),
  }));
  return {
    windowHours,
    requests: routes.reduce((sum, route) => sum + route.requests, 0),
    serverErrors: routes.reduce((sum, route) => sum + route.serverErrors, 0),
    routes,
  };
}
