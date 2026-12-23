import type { adminMetrics } from "@narriflow/services/admin/metrics";
import { adminMetricsOverviewQuery, adminMetricsSeriesQuery } from "@narriflow/validators/admin/metrics";
import { createRouteApp } from "../../http/admission";
import { validate } from "../../http/route";
import type { AdmissionTable } from "../platform/admission-table";
import { uuidParams } from "../platform/params";
import { found } from "./found";
import type { MetricsCache } from "./metrics-cache";

const read = { kind: "staff", permission: "platform.read" } as const;

export const metricsAdmission = {
  "GET /admin/metrics": read,
  "GET /admin/metrics/series": read,
  "GET /admin/metrics/attention": read,
  "GET /admin/metrics/workspaces/:id": read,
} as const satisfies AdmissionTable;

/** Services the metrics routes call. `metrics-runtime.ts` supplies the production instances. */
export interface MetricsRouteDeps {
  metrics: typeof adminMetrics;
  /** Platform-wide reads scan many rows, so every staff member shares their answers. */
  cached: MetricsCache;
}

export function createMetricsRoutes({ metrics, cached }: MetricsRouteDeps) {
  return createRouteApp(metricsAdmission)
    .get("/admin/metrics", validate("query", adminMetricsOverviewQuery), async (c) => {
      const { window } = c.req.valid("query");
      return c.json(await cached(`overview:${window}`, () => metrics.overview(window)));
    })
    .get("/admin/metrics/series", validate("query", adminMetricsSeriesQuery), async (c) => {
      const { range } = c.req.valid("query");
      return c.json(await cached(`series:${range}`, () => metrics.series(range)));
    })
    .get("/admin/metrics/attention", async (c) => c.json(await cached("attention", () => metrics.attention())))
    .get("/admin/metrics/workspaces/:id", uuidParams("id"), async (c) =>
      c.json(found(await metrics.workspaceCost(c.req.valid("param").id))),
    );
}

export type MetricsRoutes = ReturnType<typeof createMetricsRoutes>;
