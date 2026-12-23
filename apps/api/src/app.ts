import { Hono } from "hono";
import { ingressCeiling, routeBodyLimit } from "./body-limits";
import type { ApiConfig } from "./config";
import { handleClerkWebhook } from "./domains/platform/clerk/webhook";
import type { ClerkWebhookDependencies } from "./domains/platform/clerk/webhook";
import { platformAdmission } from "./domains/platform/admission";
import { cspReportPreflight, handleCspReport } from "./domains/platform/csp-report";
import { createHealthRoutes, type HealthDependencies } from "./domains/platform/health";
import {
  FIRST_PARTY_DOMAINS,
  type AnyRoutes,
  type ApiDomainRoutes,
  type ApiWebhookRoutes,
} from "./domains";
import {
  createRouteApp,
  installRequestPolicy,
  requireAdmissionDeclaration,
  supportSessionGate,
  terminalMiddleware,
} from "./http/admission";
import {
  ADMIN_CORS_ALLOWED_HEADERS,
  apiSecurityHeaders,
  firstPartyCors,
  firstPartyRefusalHeaders,
} from "./http/cors";
import { drainGate } from "./http/drain";
import type { ApiEnv } from "./http/env";
import {
  apiErrorHandler,
  apiNotFoundHandler,
  errorEnvelopeMiddleware,
} from "./http/errors";
import { ipRateLimit, limitRequestEnvelope, RATE_TIERS, trustedIngressIp } from "./http/limits";
import type { RateLimitCheck } from "./http/request-policy";
import { socketAddress } from "./server-hooks";
import { apiRequestId, requestObserver } from "./http/logging";
import { requireJsonContentType } from "./http/route";
import type { RequestPolicyRuntime } from "./http/request-policy-runtime";

export interface ApiAppDependencies {
  config: ApiConfig;
  policyRuntime: RequestPolicyRuntime;
  health: HealthDependencies;
  clerkWebhook: ClerkWebhookDependencies;
  /** First-party session routes, one chained app per domain. */
  domains: ApiDomainRoutes;
  /** Signature-authenticated webhook adapters, mounted at `/api` outside the first-party chain. */
  webhooks: ApiWebhookRoutes;
  /** Public REST v1, mounted at `/api/v1` outside the first-party chain. */
  rest: AnyRoutes;
  /** MCP resource, discovery documents and upload transport, mounted at `/` outside the first-party chain. */
  mcp: AnyRoutes;
  progressSocket: AnyRoutes;
  execution: AnyRoutes;
  /** Staff routes, one chained app per resource, mounted at `/api/admin` in their own chain. */
  admin: readonly AnyRoutes[];
  /** The limiter of the anonymous ingress routes (readiness, CSP reports). */
  ingressRateLimit(input: { key: string; limit: number; windowSeconds: number }): Promise<RateLimitCheck>;
}

/**
 * The one composition owner. Mount order:
 *
 * 1. request ID, bounded request log, secure headers, the drain gate (503
 *    once draining begins) and URL/header size limits, both readable by an
 *    allowed first-party origin;
 * 2. liveness/readiness, webhooks (1 MiB, raw bytes; the ElevenLabs result
 *    declares its own `providerResult` class), REST v1 and MCP, each
 *    with its own credential model and error envelope;
 * 3. the admin chain for `/api/admin/*` (the same middleware with the admin
 *    origin's CORS, ending in its own 404), before the first-party chain so
 *    that no first-party handler ever answers there;
 * 4. the first-party chain (CORS, error envelope, per-route body limit, JSON
 *    content type, Authenticated Request Policy, fail-closed admission) around
 *    the domain apps.
 *
 * A route in either chain without an admission declaration is refused
 * before its handler runs; unknown paths answer a JSON 404.
 */
export function createApiApp(deps: ApiAppDependencies): Hono<ApiEnv> {
  const { config } = deps;
  const app = new Hono<ApiEnv>();

  app.use("*", async (c, next) => { c.set("requestStartedAt", Date.now()); await next(); });
  app.use("*", apiRequestId());
  app.use("*", requestObserver({ skipRoutes: ["/api/health", "/api/ready"] }));
  app.use("*", apiSecurityHeaders({ production: config.nodeEnv === "production" }));
  const refusalHeaders = firstPartyRefusalHeaders(config.corsAllowedOrigins, config.adminOrigin);
  app.use("*", drainGate({ isDraining: deps.health.isDraining, isFenced: () => deps.health.admissionState?.() === "fenced", refusalHeaders }));
  app.use("*", limitRequestEnvelope(refusalHeaders));
  app.use("*", ingressCeiling(refusalHeaders));
  app.use("*", supportSessionGate(refusalHeaders));
  app.onError(apiErrorHandler);
  app.notFound(apiNotFoundHandler);

  // Anonymous and database-backed, so it spends a per-address budget like other public reads.
  app.use("/api/ready", ipRateLimit({
    prefix: "ready",
    tier: "publicRead",
    clientIp: (c) => trustedIngressIp(c.req.raw.headers, { trustedHeader: config.trustedClientIpHeader, socketAddress: socketAddress(c) }),
    rateLimit: deps.ingressRateLimit,
  }));
  app.route("/api", createHealthRoutes(deps.health));

  app.use("/api/webhooks/*", routeBodyLimit("webhook"));
  const webhooks = createRouteApp(platformAdmission).post("/webhooks/clerk", (c) =>
    handleClerkWebhook(c.req.raw, deps.clerkWebhook),
  );
  app.route("/api", webhooks);

  // Browser CSP reports: unauthenticated by nature, so per-address limited, tiny, and always 204.
  app.use("/api/csp-report", async (c, next) => (c.req.method === "OPTIONS" ? cspReportPreflight() : next()));
  app.route("/api", createRouteApp(platformAdmission).post("/csp-report", (c) => handleCspReport(c.req.raw, {
    allow: async () => {
      try {
        const check = await deps.ingressRateLimit({
          key: `csp-report:${trustedIngressIp(c.req.raw.headers, { trustedHeader: config.trustedClientIpHeader, socketAddress: socketAddress(c) })}`,
          ...RATE_TIERS.publicRead,
        });
        return check.allowed;
      } catch {
        return false;
      }
    },
  })));
  app.route("/api", deps.webhooks.billing);
  app.route("/api", deps.webhooks.publishing);
  app.route("/api", deps.webhooks.automation);
  app.route("/api", deps.webhooks.projects);

  app.route("/api/v1", deps.rest);
  app.route("/", deps.mcp);
  app.route("/api", deps.progressSocket);
  app.route("/api", deps.execution);

  if (config.adminOrigin) {
    const admin = new Hono<ApiEnv>();
    admin.use("/admin/*", firstPartyCors({ allowedOrigins: [config.adminOrigin], allowedHeaders: ADMIN_CORS_ALLOWED_HEADERS }));
    admin.use("/admin/*", errorEnvelopeMiddleware());
    admin.use("/admin/*", routeBodyLimit("control"));
    admin.use("/admin/*", requireJsonContentType());
    admin.use("/admin/*", installRequestPolicy(deps.policyRuntime));
    admin.use("/admin/*", requireAdmissionDeclaration());
    for (const resource of deps.admin) {
      admin.route("/", resource);
    }
    admin.all("/admin/*", terminalMiddleware(async (c) => apiNotFoundHandler(c)));
    app.route("/api", admin);
  } else {
    app.all("/api/admin/*", apiNotFoundHandler);
  }

  const firstParty = new Hono<ApiEnv>();
  firstParty.use("*", firstPartyCors({ allowedOrigins: config.corsAllowedOrigins }));
  firstParty.use("*", errorEnvelopeMiddleware());
  firstParty.use("*", routeBodyLimit("control"));
  firstParty.use("*", requireJsonContentType());
  firstParty.use("*", installRequestPolicy(deps.policyRuntime));
  firstParty.use("*", requireAdmissionDeclaration());
  for (const domain of FIRST_PARTY_DOMAINS) {
    firstParty.route("/", deps.domains[domain]);
  }
  app.route("/api", firstParty);

  return app;
}
