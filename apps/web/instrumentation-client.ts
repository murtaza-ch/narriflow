import posthog from "posthog-js";
import { isUntrackedPath, keepAnalyticsEvent, scrubAnalyticsEvent } from "./lib/analytics";
import { createExceptionRequestIds } from "./lib/exception-request-id";
import { readSupportSession } from "./lib/support-session";

const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN;

// A support session is staff looking at a customer: nothing is identified, captured or recorded.
if (token && !isUntrackedPath(window.location.pathname) && !readSupportSession()) {
  // Capture phase, so the API error's requestId is read before PostHog's handler builds `$exception`.
  const exceptionRequestIds = createExceptionRequestIds();
  window.addEventListener("error", (event) => exceptionRequestIds.observe(event.error), true);
  window.addEventListener("unhandledrejection", (event) => exceptionRequestIds.observe(event.reason), true);
  posthog.init(token, {
    api_host: "/ingest",
    ui_host: "https://us.posthog.com",
    defaults: "2026-08-30",
    person_profiles: "identified_only",
    capture_exceptions: true,
    // Milestones only: server events record what happened, so clicks, page exits,
    // web vitals and dead clicks would only add billed volume.
    autocapture: false,
    capture_pageleave: false,
    capture_performance: false,
    capture_dead_clicks: false,
    before_send: (event) => {
      const kept = keepAnalyticsEvent(event);
      return scrubAnalyticsEvent(kept && exceptionRequestIds.attach(kept));
    },
    // Clicked text can be a title, caption or transcript, so it stays in the browser.
    mask_all_text: true,
    mask_all_element_attributes: true,
    mask_personal_data_properties: true,
    // Off until its masking has been reviewed: page text is not masked by default.
    disable_session_recording: true,
  });
  window.narriflowAnalytics = {
    capture: (event, properties) => { posthog.capture(event, properties); },
    identify: (distinctId) => { posthog.identify(distinctId); },
    // Resetting an anonymous visitor would mint a new person on every page load.
    reset: () => { if (posthog.get_property("$user_state") === "identified") posthog.reset(); },
  };
}
