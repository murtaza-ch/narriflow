import { describe, expect, test } from "bun:test";
import {
  describeSocialPost,
  formatTimeDistance,
  isLiveSocialPost,
  isLiveSocialPostSnapshot,
  isSocialPostInFlight,
  nextSocialPostDue,
  socialPostDueAt,
  SOCIAL_PUBLISH_GRACE_MS,
  SOCIAL_QUEUE_GRACE_MS,
} from "./social-post-status";

const NOW = Date.UTC(2026, 6, 29, 18, 0, 0);

type Post = Parameters<typeof describeSocialPost>[0];

function post(overrides: Partial<Post> = {}): Post {
  return {
    status: "scheduled",
    platform: "youtube_shorts",
    scheduledFor: new Date(NOW + 10 * 60_000).toISOString(),
    postedAt: null,
    errorCode: null,
    errorDisposition: null,
    nextAttemptAt: null,
    providerProcessingStatus: null,
    ...overrides,
  };
}

describe("formatTimeDistance", () => {
  test("rounds to a readable unit in both directions", () => {
    expect(formatTimeDistance(20_000)).toBe("less than a minute");
    expect(formatTimeDistance(-20_000)).toBe("less than a minute");
    expect(formatTimeDistance(9 * 60_000)).toBe("9 min");
    expect(formatTimeDistance(-9 * 60_000)).toBe("9 min");
    expect(formatTimeDistance(2.4 * 3_600_000)).toBe("2 hr");
    expect(formatTimeDistance(26 * 3_600_000)).toBe("1 day");
    expect(formatTimeDistance(50 * 3_600_000)).toBe("2 days");
  });

  test("never rounds a sub-minute-but-not-tiny gap down to zero", () => {
    expect(formatTimeDistance(50_000)).toBe("1 min");
  });
});

describe("describeSocialPost", () => {
  test("a future post shows its slot and a countdown", () => {
    const feedback = describeSocialPost(post(), NOW);
    expect(feedback.label).toBe("Scheduled");
    expect(feedback.detail).toContain("Goes out");
    expect(feedback.detail).toContain("in 10 min");
    expect(feedback.isLive).toBe(true);
    expect(feedback.isBusy).toBe(false);
  });

  test("omits relative phrasing before the client knows the time", () => {
    const feedback = describeSocialPost(post(), null);
    expect(feedback.detail).toContain("Goes out");
    expect(feedback.detail).not.toContain("in 10 min");
  });

  test("a just-due post reads as handing off, not as waiting", () => {
    const feedback = describeSocialPost(
      post({ scheduledFor: new Date(NOW - 30_000).toISOString() }),
      NOW,
    );
    expect(feedback.label).toBe("Due now");
    expect(feedback.isBusy).toBe(true);
    expect(feedback.detail).toContain("YouTube Shorts");
  });

  test("a post past the grace window waits in the account's queue", () => {
    const feedback = describeSocialPost(
      post({
        scheduledFor: new Date(
          NOW - SOCIAL_PUBLISH_GRACE_MS - 4 * 60_000,
        ).toISOString(),
      }),
      NOW,
    );
    expect(feedback.label).toBe("In queue");
    expect(feedback.tone).toBe("accent");
    expect(feedback.isBusy).toBe(true);
    expect(feedback.detail).toContain("9 min ago");
    expect(feedback.detail).not.toContain("publisher may be down");
  });

  test("a post past the queue window is called out as late", () => {
    const feedback = describeSocialPost(
      post({
        scheduledFor: new Date(
          NOW - SOCIAL_QUEUE_GRACE_MS - 60_000,
        ).toISOString(),
      }),
      NOW,
    );
    expect(feedback.label).toBe("Late");
    expect(feedback.tone).toBe("warning");
    expect(feedback.detail).toContain("publisher may be down");
    expect(feedback.isLive).toBe(true);
  });

  test("safe automatic retry timing uses nextAttemptAt instead of the original slot", () => {
    const feedback = describeSocialPost(
      post({
        scheduledFor: new Date(NOW - 60 * 60_000).toISOString(),
        nextAttemptAt: new Date(NOW + 2 * 60_000).toISOString(),
        errorDisposition: "safe_retry",
        errorCode: "provider_rate_limited",
      }),
      NOW,
    );
    expect(feedback.label).toBe("Retry scheduled");
    expect(feedback.detail).toContain("in 2 min");
    expect(feedback.detail).not.toContain("publisher may be down");
    expect(feedback.isLive).toBe(true);
  });

  test("preparation, publishing, processing, and reconciliation stay visibly live", () => {
    const preparing = describeSocialPost(post({ status: "preparing_video" }), NOW);
    expect(preparing.label).toBe("Preparing video");
    expect(preparing.isBusy).toBe(true);

    const feedback = describeSocialPost(post({ status: "publishing" }), NOW);
    expect(feedback.label).toBe("Publishing");
    expect(feedback.isBusy).toBe(true);
    expect(feedback.isLive).toBe(true);

    const processing = describeSocialPost(post({ status: "processing" }), NOW);
    expect(processing.label).toBe("Processing on provider");
    expect(processing.detail).toContain("YouTube Shorts");

    const reconciling = describeSocialPost(post({ status: "reconciling" }), NOW);
    expect(reconciling.label).toBe("Checking outcome");
    expect(reconciling.tone).toBe("warning");
  });

  test("operator attention is terminal and never suggests an unsafe retry", () => {
    const feedback = describeSocialPost(
      post({
        status: "needs_attention",
        errorCode: "publication_outcome_unknown",
        errorDisposition: "attention",
      }),
      NOW,
    );
    expect(feedback.label).toBe("Needs attention");
    expect(feedback.isLive).toBe(false);
    expect(feedback.detail).toContain("could already be live");
    expect(feedback.error).not.toContain("Schedule it again");
  });

  test("names provider lookup limitations instead of implying automatic proof", () => {
    const linkedin = describeSocialPost(
      post({
        platform: "linkedin",
        status: "needs_attention",
        errorCode: "linkedin_reconciliation_permission_missing",
        errorDisposition: "attention",
      }),
      NOW,
    );
    expect(linkedin.error).toContain("read permission");
    expect(linkedin.error).toContain("author-and-video");

    const x = describeSocialPost(
      post({
        platform: "x",
        status: "needs_attention",
        errorCode: "x_reconciliation_permission_missing",
        errorDisposition: "attention",
      }),
      NOW,
    );
    expect(x.error).toContain("product tier");
    expect(x.error).toContain("recent-post lookup");
  });

  test("published shows when it went out and stops polling", () => {
    const feedback = describeSocialPost(
      post({
        status: "posted",
        postedAt: new Date(NOW - 6 * 60_000).toISOString(),
      }),
      NOW,
    );
    expect(feedback.label).toBe("Published");
    expect(feedback.tone).toBe("success");
    expect(feedback.detail).toContain("6 min ago");
    expect(feedback.isLive).toBe(false);
  });

  test("failure surfaces mapped guidance without exposing unknown provider codes", () => {
    const known = describeSocialPost(
      post({ status: "failed", errorCode: "social_publish_failed" }),
      NOW,
    );
    expect(known.tone).toBe("danger");
    expect(known.error).toBe(
      "We couldn't publish to that platform. Please try again.",
    );

    const unknown = describeSocialPost(
      post({ status: "failed", errorCode: "x_media_processing_timeout" }),
      NOW,
    );
    expect(unknown.error).not.toContain("x_media_processing_timeout");
    expect(unknown.error).toBe(
      "This post could not be published. Try again, or schedule it for later.",
    );

    const missing = describeSocialPost(
      post({ status: "failed", errorCode: null }),
      NOW,
    );
    expect(missing.error).toContain("YouTube Shorts rejected this post");
  });

  test("a TikTok refusal says TikTok is limiting the account, not to check it", () => {
    const limited = describeSocialPost(
      post({ status: "failed", platform: "tiktok", errorCode: "tiktok_rate_limit" }),
      NOW,
    );
    expect(limited.error).toBe(
      "TikTok is limiting posts from this account right now. Try again later, or post from the TikTok app.",
    );
  });

  test("no status renders its raw enum value", () => {
    const statuses: Post["status"][] = [
      "draft",
      "preparing_video",
      "scheduled",
      "publishing",
      "processing",
      "reconciling",
      "posted",
      "failed",
      "needs_attention",
      "cancelled",
    ];
    for (const status of statuses) {
      const feedback = describeSocialPost(post({ status }), NOW);
      expect(feedback.label).not.toBe(status);
      expect(feedback.detail.length).toBeGreaterThan(0);
    }
  });
});

describe("isLiveSocialPost", () => {
  test("every non-terminal publication state is live", () => {
    expect(isLiveSocialPost("preparing_video")).toBe(true);
    expect(isLiveSocialPost("scheduled")).toBe(true);
    expect(isLiveSocialPost("publishing")).toBe(true);
    expect(isLiveSocialPost("processing")).toBe(true);
    expect(isLiveSocialPost("reconciling")).toBe(true);
    expect(isLiveSocialPost("needs_attention")).toBe(false);
    expect(isLiveSocialPost("posted")).toBe(false);
    expect(isLiveSocialPost("failed")).toBe(false);
    expect(isLiveSocialPost("cancelled")).toBe(false);
    expect(isLiveSocialPost("draft")).toBe(false);
  });
});

describe("isLiveSocialPostSnapshot", () => {
  test("keeps an accepted YouTube post live until provider processing settles", () => {
    expect(
      isLiveSocialPostSnapshot(
        post({ status: "posted", providerProcessingStatus: "processing" }),
      ),
    ).toBe(true);
    expect(
      isLiveSocialPostSnapshot(
        post({ status: "posted", providerProcessingStatus: "succeeded" }),
      ),
    ).toBe(false);
    expect(isLiveSocialPostSnapshot(post({ status: "processing" }))).toBe(true);
  });
});


describe("a failed post after its account changed", () => {
  const failed = post({ status: "failed", platform: "tiktok", errorCode: "tiktok_permission_required" });

  test("still asks for the reconnect until the account changes", () => {
    expect(describeSocialPost({ ...failed, reconnectRequired: true }, NOW).error).toContain("Reconnect TikTok");
  });

  test("stops asking once the account changed, and says what to do next", () => {
    expect(describeSocialPost({ ...failed, reconnectRequired: false }, NOW).error).toBe(
      "Your TikTok connection was updated after this failed. Try this post again.",
    );
  });

  test("keeps a failure that has nothing to do with the account", () => {
    const refused = { ...failed, errorCode: "tiktok_audit_privacy_required", reconnectRequired: false };
    expect(describeSocialPost(refused, NOW).error).toContain("private accounts");
  });
});

describe("in flight and due", () => {
  const NOW = Date.parse("2026-12-22T12:00:00.000Z");
  const base = { status: "scheduled" as const, scheduledFor: null as string | null, errorDisposition: null as "safe_retry" | null, nextAttemptAt: null as string | null };

  test("a scheduled post with no due time (publish now, shown as Queued) is in flight now", () => {
    expect(isSocialPostInFlight(base, NOW)).toBe(true);
    expect(nextSocialPostDue([base], NOW)).toBeNull();
  });

  test("a safe retry is due at its next attempt, not its original schedule", () => {
    const retry = { ...base, scheduledFor: "2026-12-22T11:00:00.000Z", errorDisposition: "safe_retry" as const, nextAttemptAt: "2026-12-22T12:30:00.000Z" };
    expect(socialPostDueAt(retry)).toBe(Date.parse("2026-12-22T12:30:00.000Z"));
    expect(isSocialPostInFlight(retry, NOW)).toBe(false);
    expect(nextSocialPostDue([retry], NOW)).toBe(Date.parse("2026-12-22T12:30:00.000Z"));
    expect(isSocialPostInFlight(retry, Date.parse("2026-12-22T12:30:00.000Z"))).toBe(true);
    // The row copy reads the same due time.
    expect(describeSocialPost({ ...retry, platform: "youtube", postedAt: null, errorCode: null }, NOW).label).toBe("Retry scheduled");
  });

  test("a post scheduled for later is not in flight until its due time", () => {
    const later = { ...base, scheduledFor: "2026-12-29T12:00:00.000Z" };
    expect(isSocialPostInFlight(later, NOW)).toBe(false);
    expect(nextSocialPostDue([later], NOW)).toBe(Date.parse(later.scheduledFor));
    expect(isSocialPostInFlight(later, Date.parse(later.scheduledFor))).toBe(true);
  });
});
