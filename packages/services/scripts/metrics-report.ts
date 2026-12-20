import { createDatabaseScope, getPrismaClient, withDatabaseScope } from "@narriflow/db/client";
import { isMetricWindowName, METRIC_WINDOWS, readPlatformMetrics, type MetricWindowName } from "../src/platform-metrics";
import { formatMetricsTables } from "../src/platform-metrics-report";
import { withServiceEnvironment } from "../src/runtime-environment";

/** `bun run metrics:report -- --window 24h|7d|30d|1h [--end <ISO time>] [--json]`.
 * Read-only aggregates; see docs/runbooks/platform-metrics.md. */

const USAGE = `Usage: bun run metrics:report -- --window ${Object.keys(METRIC_WINDOWS).join("|")} [--end <ISO time>] [--json]`;

export function parseMetricsReportArgs(args: string[]): { window: MetricWindowName; end: Date; json: boolean } {
  let window: MetricWindowName = "24h", end = new Date(), json = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!, value = args[index + 1];
    if (arg === "--json") json = true;
    else if (arg === "--window" && value && isMetricWindowName(value)) { window = value; index += 1; }
    else if (arg === "--end" && value && Number.isFinite(Date.parse(value))) { end = new Date(value); index += 1; }
    else throw new Error(USAGE);
  }
  return { window, end, json };
}

if (import.meta.main) {
  try {
    const input = parseMetricsReportArgs(process.argv.slice(2));
    const connectionString = process.env.DIRECT_URL ?? process.env.DATABASE_URL;
    if (!connectionString) throw new Error("Set DIRECT_URL or DATABASE_URL (packages/db/.env)");
    await withServiceEnvironment(process.env, () => withDatabaseScope(createDatabaseScope({ connectionString }), async () => {
      const database = getPrismaClient();
      if (!database) throw new Error("Database client unavailable");
      const metrics = await readPlatformMetrics(database, { window: input.window, end: input.end, asOf: new Date() });
      process.stdout.write(`${input.json ? JSON.stringify(metrics, null, 2) : formatMetricsTables(metrics)}\n`);
    }));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
