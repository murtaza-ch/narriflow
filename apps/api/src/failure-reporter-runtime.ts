import { waitUntil } from "cloudflare:workers";
import { installFailureReporter } from "@narriflow/services/log-failure";
import { createPostHogBatchSender, type ProductEventSender } from "@narriflow/services/product-events";
import { readServiceEnvironment } from "@narriflow/services/runtime-environment";
import { PostHog } from "posthog-node";
import { createFailureReporter } from "./failure-reporter";

const POSTHOG_HOST = "https://us.i.posthog.com";

function settings() {
  try {
    const environment = readServiceEnvironment();
    return { token: environment.POSTHOG_PROJECT_TOKEN, deployment: environment.DEPLOYMENT_VERSION };
  } catch { return null; }
}

/** Null when PostHog is not configured, so the forwarder leaves its cursor alone. */
export function productEventSender(): ProductEventSender | null {
  const token = settings()?.token;
  return token ? createPostHogBatchSender({ token, host: POSTHOG_HOST }) : null;
}

/** Workers can stop before a batch leaves, so each failure sends at once. */
export function installWorkerFailureReporter() {
  installFailureReporter(createFailureReporter({ settings, waitUntil,
    createClient: token => new PostHog(token, { host: POSTHOG_HOST, flushAt: 1, flushInterval: 0 }) }));
}
