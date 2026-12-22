import { roleHasWorkspaceCapability, type WorkspaceCapability } from "@narriflow/validators";
import type { StaffPermission } from "@narriflow/validators/admin/permissions";
import { SUPPORT_SESSION_HEADER } from "@narriflow/validators/admin/support-sessions";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { matchedRoutes, routePath } from "hono/route";
import type {
  AdmissionEntry,
  AdmissionTable,
  RouteMethod,
} from "../domains/platform/admission-table";
import { admitStaff } from "./admin";
import type { ApiEnv } from "./env";
import {
  failureResponse,
  jsonError,
  markEnvelope,
  requestIdOf,
} from "./errors";
import {
  baselineRateRules,
  defaultTierForMethod,
  rateLimitHeaders,
  type RateTier,
} from "./limits";
import type {
  AuthenticatedRequestAdmission,
  RateLimitRule,
  SupportSessionScope,
} from "./request-policy";
import type {
  BrowserActorScope,
  RequestPolicyRuntime,
  SignedInActorScope,
} from "./request-policy-runtime";
import { supportSessionResponse, supportSessionViewOnly } from "./support-session";

/** The operation's own limit, in addition to the tier baseline. Keys are `prefix:actorUserId|workspaceId`. */
export interface OperationRate {
  prefix: string;
  limit: number;
  windowSeconds?: number;
}

interface DeclarationCommon {
  /**
   * Overrides the baseline class, which otherwise follows the HTTP method
   * (reads are 300/min, everything else 60/min). Polling or high-frequency
   * POST commands choose `read`; the Studio document PUT/reset chooses `editor`.
   */
  tier?: RateTier;
  /** Route parameter naming the clip for the `editor` tier. */
  editorClipParam?: string;
  /**
   * Receipt-backed retryable commands record the limiter outcome and enforce
   * it via `enforceRecordedRateLimit` only after immutable replay lookup.
   */
  deferRateRefusal?: boolean;
  /**
   * A support session may call this route. Only for a GET that changes nothing:
   * no write, provisioning, credential refresh, provider call, ticket or
   * download grant, and one a viewer may make. Undeclared routes are refused.
   */
  support?: true;
}

/** A `/admin/*` route. Who may call it is one named permission; see `http/admin.ts`. */
export interface StaffDeclaration {
  kind: "staff";
  permission: StaffPermission;
  /** Needs the first factor verified again within the last ten minutes. */
  stepUp?: true;
  /** The audit action name, for example `workspace.suspend`. Required on every non-GET route. */
  audit?: string;
}

export type AdmissionDeclaration = StaffDeclaration | CustomerDeclaration;

type CustomerDeclaration =
  | (Omit<DeclarationCommon, "support"> & {
      kind: "signed_in";
      rate?: OperationRate & { scope: "actor" };
      /** `end` is the one write a support session makes: ending itself. */
      support?: true | "end";
    })
  | (DeclarationCommon & {
      kind: "workspace";
      capability: WorkspaceCapability;
      rate?: OperationRate & { scope: "actor" | "workspace" };
    })
  | (DeclarationCommon & {
      kind: "project";
      capability: WorkspaceCapability;
      /** The route parameter holding the Project ID. */
      projectParam: "id" | "projectId";
      rate?: OperationRate & { scope: "actor" | "workspace" };
    });

/**
 * Independent trust: the route verifies its own credential (signed review or
 * share token, signed opt-out, OAuth state, provider signature) and is never
 * given a Clerk session. Declaring it keeps the route off the fail-closed path.
 */
export type IndependentTrust =
  | "progress_connect_ticket"
  | "signed_review_token"
  | "public_share_token"
  | "signed_opt_out_token"
  | "oauth_state"
  | "provider_signature"
  | "executor_signature"
  | "dev_device_signature"
  /** Unauthenticated browser CSP violation reports; bounded, rate limited, logged without the body. */
  | "public_browser_report";

const REGISTRATION_MARK = Symbol.for("narriflow.api.registration");
const GUARD_MARK = Symbol.for("narriflow.api.admission-guard");
const TERMINAL_MARK = Symbol.for("narriflow.api.terminal");

/** What a route entry in a mounted app says about the registration that created it. */
export interface RegistrationMark {
  /** Identity of the registration; every entry of one route's chain shares it. */
  readonly registration: object;
  /** The first entry of a registration is its admission or trust declaration. */
  readonly role: "admission" | "trust" | "handler";
  /** A request that carries a support session may reach this registration. */
  readonly support?: true;
}

/** Reads the mark of a mounted route handler (also through Hono's composed-handler wrapper). */
export function registrationOf(handler: unknown): RegistrationMark | undefined {
  if (typeof handler !== "function") return undefined;
  const record = handler as unknown as Record<string | symbol, unknown>;
  const direct = record[REGISTRATION_MARK] as RegistrationMark | undefined;
  if (direct) return direct;
  const composed = record.__COMPOSED_HANDLER;
  return composed === undefined ? undefined : registrationOf(composed);
}

function marked(handler: unknown, mark: symbol): boolean {
  if (typeof handler !== "function") return false;
  const record = handler as unknown as Record<string | symbol, unknown>;
  if (record[mark] === true) return true;
  const composed = record.__COMPOSED_HANDLER;
  return composed === undefined ? false : marked(composed, mark);
}

/** True for the app-level fail-closed guard (also through Hono's composed-handler wrapper). */
export function isAdmissionGuard(handler: unknown): boolean {
  return marked(handler, GUARD_MARK);
}

function tag(
  handler: MiddlewareHandler<ApiEnv>,
  mark: RegistrationMark,
): MiddlewareHandler<ApiEnv> {
  // A fresh function per registration, so a handler shared between two routes
  // cannot carry one route's mark into the other. Other symbol markers (the
  // body class) are carried over.
  const tagged: MiddlewareHandler<ApiEnv> = (c, next) => handler(c, next);
  for (const symbol of Object.getOwnPropertySymbols(handler)) {
    const descriptor = Object.getOwnPropertyDescriptor(handler, symbol);
    if (descriptor) Object.defineProperty(tagged, symbol, descriptor);
  }
  Object.defineProperty(tagged, REGISTRATION_MARK, { value: mark });
  return tagged;
}

const noop: MiddlewareHandler<ApiEnv> = async (_c, next) => {
  await next();
};

/**
 * The complete handler chain of one registration: the declaration's admission
 * (or, for independent trust, a no-op that only records the trust), then the
 * route's own validators and handler. Every entry is marked with the same
 * registration, so the fail-closed guard and the inventory can tell this
 * registration from any other that answers the same method and path.
 */
function registrationChain(
  entry: AdmissionEntry,
  handlers: readonly MiddlewareHandler<ApiEnv>[],
): MiddlewareHandler<ApiEnv>[] {
  const registration = {};
  const declaration = "trust" in entry ? null : entry;
  const support = declaration && declaration.kind !== "staff" && declaration.support ? { support: true as const } : {};
  return [
    tag(declaration ? admit(declaration) : noop, {
      registration,
      role: declaration ? "admission" : "trust",
      ...support,
    }),
    ...handlers.map((handler) => tag(handler, { registration, role: "handler", ...support })),
  ];
}

/**
 * Marks the last handler of a chain that owns its paths (the admin area's 404).
 * It never calls `next`, so nothing mounted after it can answer, and the
 * fail-closed guard does not look past it.
 */
export function terminalMiddleware(handler: MiddlewareHandler<ApiEnv>): MiddlewareHandler<ApiEnv> {
  const terminal = tag(handler, { registration: {}, role: "admission" });
  Object.defineProperty(terminal, TERMINAL_MARK, { value: true });
  return terminal;
}

export class RouteRegistrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RouteRegistrationError";
  }
}

type OnRoute = (
  method: string,
  path: string,
  ...handlers: MiddlewareHandler<ApiEnv>[]
) => unknown;

function onOf(app: Hono<ApiEnv>): OnRoute {
  return (app as unknown as { on: OnRoute }).on.bind(app);
}

/** The only non-GET route a support session reaches. */
export const SUPPORT_SESSION_END_ROUTE = "POST /session/support-session/end";

const ROUTE_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const satisfies readonly RouteMethod[];
/** Every other Hono method that adds handlers, or clones the app so the clone can. */
const UNSUPPORTED_REGISTRATIONS = ["use", "all", "on", "route", "mount", "options", "basePath"] as const;

function refusal(what: string): RouteRegistrationError {
  return new RouteRegistrationError(
    `Domain apps register routes only through get/post/put/patch/delete, not ${what}`,
  );
}

/**
 * The domain app's registration state is closed at the source, not only at the
 * methods: every Hono registration (including `Hono.prototype.*.call(app)` and
 * the clone `basePath` returns, which shares the router and route list) ends in
 * `router.add` and a push on `routes`, and both refuse unless a declared
 * `registerDeclared` call is in progress.
 */
function sealRegistrations(app: Hono<ApiEnv>): { declared<T>(register: () => T): T } {
  let open = false;
  const router = app.router;
  const add = router.add.bind(router);
  router.add = (...args: Parameters<typeof add>) => {
    if (!open) throw refusal("router.add");
    return add(...args);
  };
  const routes = new Proxy(app.routes, {
    set(target, property, value) {
      if (!open) throw refusal("routes");
      return Reflect.set(target, property, value);
    },
    defineProperty(target, property, descriptor) {
      if (!open) throw refusal("routes");
      return Reflect.defineProperty(target, property, descriptor);
    },
    deleteProperty() {
      throw refusal("routes");
    },
  });
  for (const [name, value] of [["router", router], ["routes", routes]] as const) {
    Object.defineProperty(app, name, { value, writable: false, configurable: false });
  }
  return {
    declared(register) {
      open = true;
      try {
        return register();
      } finally {
        open = false;
      }
    },
  };
}

/**
 * The only way a domain registers HTTP routes. The returned app is a normal
 * chained Hono app (so `typeof` it feeds the Hono RPC client), except that
 * `.get/.post/.put/.patch/.delete(path, ...handlers)` look `METHOD path` up in
 * the domain's admission table and install the declared admission (or trust)
 * ahead of the handlers. A route with no declaration, a second registration of
 * the same route, and any other way of adding routes (`use`, `all`, `on`,
 * `options`, `route`, `mount`, `basePath` clones, or the router and route list
 * themselves) throw, so an unguarded or shadowing registration cannot exist.
 */
export function createRouteApp(table: AdmissionTable): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>();
  const on = onOf(app);
  const seal = sealRegistrations(app);
  const registered = new Set<string>();
  const sealed = (name: string, value: unknown): void => {
    Object.defineProperty(app, name, { value, writable: false, configurable: false, enumerable: true });
  };

  for (const method of ROUTE_METHODS) {
    sealed(method.toLowerCase(), (path: string, ...handlers: MiddlewareHandler<ApiEnv>[]) => {
      const key = `${method} ${path}`;
      const entry = (table as Readonly<Record<string, AdmissionEntry | undefined>>)[key];
      if (!entry) throw new RouteRegistrationError(`${key} has no admission declaration`);
      if (registered.has(key)) throw new RouteRegistrationError(`${key} is registered twice`);
      if (handlers.length === 0) throw new RouteRegistrationError(`${key} has no handler`);
      if ("kind" in entry && entry.kind !== "staff") {
        if (entry.support === true && method !== "GET") {
          throw new RouteRegistrationError(`${key} opens a write to support sessions`);
        }
        if (entry.support === "end" && key !== SUPPORT_SESSION_END_ROUTE) {
          throw new RouteRegistrationError(`${key} is not the support session end route`);
        }
        // A support session reads as a viewer, so a route above that would only ever refuse it.
        if (entry.support === true && entry.kind !== "signed_in" && !roleHasWorkspaceCapability("viewer", entry.capability)) {
          throw new RouteRegistrationError(`${key} opens a route a viewer may not call to support sessions`);
        }
      }
      registered.add(key);
      seal.declared(() => on(method, path, ...registrationChain(entry, handlers)));
      return app;
    });
  }
  for (const name of UNSUPPORTED_REGISTRATIONS) {
    sealed(name, () => {
      throw refusal(name);
    });
  }
  return app;
}

/** App-level: makes the policy and this request's fresh actor promises available to `admit`. */
export function installRequestPolicy(
  runtime: RequestPolicyRuntime,
): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    c.set("policyRuntime", runtime);
    c.set("requestActors", runtime.actorsFor(c.req.raw));
    await next();
  };
}

/**
 * App-level, registered after every other `use` of its chain and before the domain
 * routes: every handler that can answer this request must belong to a
 * registration that begins with its admission or trust declaration. A handler
 * registered any other way (a raw Hono registration or `use`, in front of or
 * behind a declared one) is refused before any handler runs. Paths without any
 * handler fall through to the JSON 404.
 */
export function requireAdmissionDeclaration(): MiddlewareHandler<ApiEnv> {
  const guard: MiddlewareHandler<ApiEnv> = async (c, next) => {
    const downstream = matchedRoutes(c).slice(c.req.routeIndex + 1);
    const terminal = downstream.findIndex((route) => marked(route.handler, TERMINAL_MARK));
    const reachable = terminal === -1 ? downstream : downstream.slice(0, terminal + 1);
    if (reachable.every((route) => registrationOf(route.handler) !== undefined)) {
      await next();
      return;
    }
    const requestId = requestIdOf(c);
    console.warn(
      JSON.stringify({
        level: "error",
        message: "authenticated_request_surface_missing",
        adapter: "hono",
        method: c.req.method,
        route: reachable.at(-1)?.path,
        requestId,
      }),
    );
    return markEnvelope(
      c,
      jsonError(
        500,
        "request_policy_missing",
        "This request is unavailable.",
        requestId,
      ),
    );
  };
  Object.defineProperty(guard, GUARD_MARK, { value: true });
  return guard;
}

/**
 * App-level default deny for support sessions, ahead of every chain: a request
 * that names one reaches only a registration declared `support`. REST, MCP,
 * webhooks, sockets, the dashboard, unknown paths and every route added later
 * are refused here without anyone remembering to. The first registration that
 * matches is the one that answers, so that one decides. Whatever it answers is
 * then cut to what a support session may read.
 */
export function supportSessionGate(
  refusalHeaders: (request: Request) => Record<string, string>,
): MiddlewareHandler<ApiEnv> {
  const refuse = (c: Context<ApiEnv>) => {
    const response = failureResponse({ ...supportSessionViewOnly(c.req.method).failure, requestId: requestIdOf(c) });
    for (const [name, value] of Object.entries(refusalHeaders(c.req.raw))) response.headers.set(name, value);
    return markEnvelope(c, response);
  };
  return async (c, next) => {
    if (c.req.header(SUPPORT_SESSION_HEADER) === undefined || c.req.method === "OPTIONS") return next();
    const answering = matchedRoutes(c)
      .map((route) => registrationOf(route.handler))
      .find((mark) => mark !== undefined);
    if (!answering?.support) return refuse(c);
    await next();
    const actor = c.get("actor") ?? c.get("signedInActor");
    const read = await supportSessionResponse(c.res, actor?.supportSession?.expiresAt);
    if (read === c.res) return;
    const answer = read ?? refuse(c);
    // Hono copies the old headers onto a new response unless the old one is dropped first.
    c.res = undefined;
    c.res = answer;
  };
}

function admissionOf(
  declaration: CustomerDeclaration,
  c: Context<ApiEnv>,
): AuthenticatedRequestAdmission {
  switch (declaration.kind) {
    case "signed_in":
      return { kind: "signed_in" };
    case "workspace":
      return { kind: "workspace", capability: declaration.capability };
    case "project": {
      const projectId = c.req.param(declaration.projectParam);
      if (!projectId) {
        throw new Error(
          `Route ${routePath(c)} declares Project parameter ${declaration.projectParam} that it does not have`,
        );
      }
      return {
        kind: "project",
        capability: declaration.capability,
        projectId,
      };
    }
  }
}

type RuleActor = { actorUserId: string; workspaceId?: string; supportSession?: SupportSessionScope };

function rateRules(
  declaration: CustomerDeclaration,
  c: Context<ApiEnv>,
): RateLimitRule<RuleActor>[] {
  const tier = declaration.tier ?? defaultTierForMethod(c.req.method);
  const clipParam = declaration.editorClipParam ?? "clipId";
  const rules: RateLimitRule<RuleActor>[] = baselineRateRules(tier, {
    editorClipId: tier === "editor" ? c.req.param(clipParam) : undefined,
  });
  const rate = declaration.rate;
  if (rate) {
    rules.push({
      key: (actor) =>
        `${rate.prefix}:${
          rate.scope === "actor" ? actor.actorUserId : (actor.workspaceId ?? "")
        }`,
      limit: rate.limit,
      windowSeconds: rate.windowSeconds ?? 60,
    });
  }
  // Staff viewing as a customer spend their own budget, never the customer's.
  return rules.map((rule) => ({
    ...rule,
    key: (actor: RuleActor) => {
      const staffUserId = actor.supportSession?.staff.userId;
      return rule.key(
        staffUserId ? { actorUserId: `support:${staffUserId}`, workspaceId: `support:${staffUserId}` } : actor,
      );
    },
  }));
}

async function diagnoseResponse(response: Response) {
  if (response.status < 400) return null;
  let failureCode =
    response.status >= 500 ? "internal_error" : "request_failed";
  try {
    const payload = (await response.clone().json()) as Record<string, unknown>;
    if (typeof payload.error === "string") failureCode = payload.error;
  } catch {
    // Non-JSON failures keep the bounded fallback code.
  }
  return {
    disposition: response.status >= 500 ? ("failed" as const) : ("refused" as const),
    failureCode,
    status: response.status,
  };
}

/**
 * Authenticated Request Policy for one route, in its established order:
 * identity, selected Workspace, capability and status, rate limits, Project
 * concealment, then the validators and handler registered after it.
 * Register as `.post(path, admit(declaration), validator(...), handler)`.
 * Capability always comes from the declaration, never from the HTTP method.
 */
export function admit(
  declaration: AdmissionDeclaration,
): MiddlewareHandler<ApiEnv> {
  if (declaration.kind === "staff") return admitStaff(declaration);
  return async (c, next) => {
    const runtime = c.get("policyRuntime");
    const actors = c.get("requestActors");
    if (!runtime || !actors) {
      throw new Error("installRequestPolicy must precede admitted routes");
    }
    const requestId = requestIdOf(c);
    // Any other route with the header is refused by the resolvers below, which have no actor for it.
    const support = declaration.support && c.req.header(SUPPORT_SESSION_HEADER) !== undefined;
    const common = {
      adapter: "hono",
      operationName: `${c.req.method} ${routePath(c)}`,
      mutation: !["GET", "HEAD", "OPTIONS"].includes(c.req.method),
      admission: admissionOf(declaration, c),
      rateLimit: rateRules(declaration, c),
      deferRateRefusal: declaration.deferRateRefusal ?? false,
      diagnoseResult: diagnoseResponse,
    } as const;

    const proceed = async (rateLimit: Parameters<typeof rateLimitHeaders>[0]) => {
      for (const [name, value] of Object.entries(rateLimitHeaders(rateLimit))) {
        c.header(name, value);
      }
      if (rateLimit && declaration.deferRateRefusal) {
        c.set("recordedRateLimit", rateLimit);
      }
      await next();
      return c.res;
    };

    const result =
      declaration.kind === "signed_in"
        ? await runtime.policy.execute<undefined, Response, SignedInActorScope>(
            {
              ...common,
              operation: async ({ actor, rateLimit }) => {
                c.set("signedInActor", actor);
                return proceed(rateLimit);
              },
            },
            {
              requestId,
              resolveActor: support
                ? async () => {
                    const viewed = await actors.support("signed_in");
                    // Signed-in routes a support session reaches are about its one Workspace.
                    if (viewed) c.set("actor", viewed);
                    return viewed;
                  }
                : actors.signedIn,
            },
          )
        : await runtime.policy.execute<undefined, Response, BrowserActorScope>(
            {
              ...common,
              operation: async ({ actor, project, rateLimit }) => {
                c.set("actor", actor);
                c.header("X-Workspace-Id", actor.workspaceId);
                if (project) c.set("project", project);
                return proceed(rateLimit);
              },
            },
            { requestId, resolveActor: support ? () => actors.support("workspace") : actors.workspace },
          );

    if (!result.ok) return markEnvelope(c, failureResponse(result.failure));
  };
}

function admitted<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(`Authenticated Request Policy did not admit ${what}`);
  }
  return value;
}

/** The admitted Workspace actor. Throws if the route has no Workspace or Project admission. */
export function getActor(c: Context<ApiEnv>): BrowserActorScope {
  return admitted(c.get("actor"), "a Workspace actor");
}

/** The admitted identity-only actor of a signed-in route. */
export function getSignedInActor(c: Context<ApiEnv>): SignedInActorScope {
  return admitted(c.get("signedInActor"), "a signed-in actor");
}

export function getProject(c: Context<ApiEnv>) {
  return admitted(c.get("project"), "a Project");
}

/** The limiter outcome of a `deferRateRefusal` declaration; pass to `enforceRecordedRateLimit`. */
export function getRecordedRateLimit(c: Context<ApiEnv>) {
  return c.get("recordedRateLimit");
}
