import { expect, test } from "bun:test";
import { socialPostFinishedEvent } from "./social-post-finished";

const post = { id: "post-1", workspaceId: "workspace-1", projectId: "project-1", clipId: "clip-1", platform: "tiktok" as const };

// `publish_failures` and the report count these events, so every failing path must produce one.
test("a failure a provider webhook settles is a failed social_post.finished, named by its attempt's settlement", () => {
  const terminalAt = new Date("2026-12-20T09:30:00.000Z");
  const event = socialPostFinishedEvent({ ...post, status: "failed" }, { id: "attempt-1", terminalAt });
  expect(event?.type).toBe("social_post.finished");
  expect(event?.subject.state).toBe("failed");
  expect(event?.dedupeKey).toBe(`social_post.finished:post-1:attempt-1:failed:${terminalAt.getTime()}`);
});

test("a post that fails before any attempt exists is still a failed social_post.finished, once", () => {
  const event = socialPostFinishedEvent({ ...post, status: "failed" }, null);
  expect(event?.subject).toEqual({ socialPostId: "post-1", projectId: "project-1", clipId: "clip-1", platform: "tiktok", state: "failed" });
  expect(event?.dedupeKey).toBe("social_post.finished:post-1:none:failed:none");
});

test("only final statuses emit, and an inbox delivery is reported as sent_to_inbox", () => {
  expect(socialPostFinishedEvent({ ...post, status: "publishing" }, null)).toBeNull();
  expect(socialPostFinishedEvent({ ...post, status: "inbox_delivered" }, null)?.subject.state).toBe("sent_to_inbox");
  // A post outside any Workspace has no event stream to report to.
  expect(socialPostFinishedEvent({ ...post, workspaceId: null, status: "failed" }, null)).toBeNull();
});
