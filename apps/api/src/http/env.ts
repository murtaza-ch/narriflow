import type { ProgressConnection } from "@narriflow/services/progress-feed";
import type { StaffActor } from "@narriflow/auth";
import type { ApiMetricsDataset } from "@narriflow/services/api-metrics";
import type { StaffDeclaration } from "./admission";
import type { ActiveProjectScope, RecordedRateLimit } from "./request-policy";
import type {
  BrowserActorScope,
  RequestActors,
  RequestPolicyRuntime,
  SignedInActorScope,
} from "./request-policy-runtime";

/** Hono bindings shared by every first-party route. */
export interface ApiEnv {
  Bindings: { [name: string]: unknown; PROJECT_PROGRESS: { getByName(name: string): ProgressConnection }; API_METRICS?: ApiMetricsDataset };
  Variables: {
    /** Set by Hono's `requestId` middleware; the only ID a request ever has. */
    requestId: string;
    requestStartedAt?: number;
    /** Original Bun request, retained when a body limiter rebuilds the readable request. */
    ingressRequest?: Request;
    /** Set once a response was built by the envelope helpers, so normalization skips it. */
    errorEnvelope?: boolean;
    /** Unexpected failures of this request are logged without exception text, which can carry storage keys or filenames. */
    quietFailureText?: boolean;
    /** Process-wide policy; installed by `installRequestPolicy`. */
    policyRuntime?: RequestPolicyRuntime;
    /** Request-local actor promises, created lazily and discarded with the request. */
    requestActors?: RequestActors;
    /** Admitted Workspace actor (workspace and project admissions). */
    actor?: BrowserActorScope;
    /** Admitted identity-only actor (signed-in admissions). */
    signedInActor?: SignedInActorScope;
    /** Admitted Project (project admissions). */
    project?: ActiveProjectScope;
    /** A Project this request created or started work on, named by `noteRequestProject`. */
    requestProjectId?: string;
    /** Admitted platform staff (staff admissions). */
    staff?: StaffActor;
    /** The admitted staff route's declaration; `adminActionRequest` reads its audit action. */
    staffDeclaration?: StaffDeclaration;
    /** An audit row answers this request. A successful staff mutation must set it. */
    adminAudited?: boolean;
    /** Validated `Idempotency-Key` header, set by `requireIdempotencyKey`. */
    idempotencyKey?: string;
    /** Validated `Campaign-Retry-Of` header, set by `readCampaignRetryOf`. */
    campaignRetryOf?: string;
    /** Limiter outcome, present when the declaration set `deferRateRefusal`. */
    recordedRateLimit?: RecordedRateLimit;
  };
}
