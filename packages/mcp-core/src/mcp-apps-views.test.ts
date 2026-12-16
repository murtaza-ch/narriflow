import { bindServiceTestEnvironment } from "@narriflow/services/runtime-test-support";
import { describe, expect, test } from "bun:test";
import { CAPTION_PRESETS } from "@narriflow/validators";
import { clipView, uploadView, progressView, confirmationView } from "./mcp-apps/v2/views";

describe("Assistant card product projections", () => {
  test("clip review escapes user text and excludes identifiers, URLs and unrelated response fields", bindServiceTestEnvironment(() => {
    const card = clipView({ clip: { title: '<img src=x onerror="alert(1)">', hookText: "A < B & C", clipId: "private-clip-id", projectId: "private-project-id", reviewUrl: "https://narriflow.test/private-link", storageKey: "private-storage", hasPreview: true, editorRevision: 3, startSec: 47.385, endSec: 66.428, durationSec: 19, scores: { virality: 80, hookStrength: 96, pacing: 90, storyCompleteness: 80, emotionalIntensity: 58, durationOptimality: 71 } } });
    expect(card.title).toBe('<img src=x onerror="alert(1)">'); // Assigned through textContent by the bridge.
    expect(card.html).toContain("A &lt; B &amp; C");
    expect(card.html).not.toContain("private-");
    expect(card.html).not.toContain("onerror");
    expect(card.html).toContain("0:47–1:06");
    expect(card.html).toContain('aria-valuenow="96"');
  }));
  test("the upload card says how much video each long clip length needs", () => {
    const card = (clipLengthRanges: string[], recipeId?: string, mode = "clip") => uploadView({}, { recipeId, generationContext: { contentPack: { clipLengthRanges, mode } } }).html;
    expect(card(["under_30s", "5_to_10m", "10_to_15m"])).toContain("5–10m clips need a video of at least 10 minutes. 10–15m clips need a video of at least 20 minutes.");
    expect(card(["90s_to_3m"])).not.toContain("need a video");
    expect(card(["10_to_15m"], "recipe")).not.toContain("need a video");
    expect(card(["10_to_15m"], undefined, "caption_only")).not.toContain("need a video");
  });
  test("a clip too long to be a Short is named a fit for YouTube", () => {
    const fit = (durationSec: number) => clipView({ clip: { startSec: 0, endSec: durationSec, durationSec, platformFit: ["youtube_shorts"], scores: {} } }).html;
    expect(fit(180)).toContain('aria-label="Best on YouTube Shorts"');
    expect(fit(720)).toContain('aria-label="Best on YouTube"');
  });
  test("upload displays choices without exposing signed continuations or replay identity", bindServiceTestEnvironment(() => {
    const card = uploadView({ workspaceId: "private-workspace", handoffUrl: "https://narriflow.test/?intent=private-token", localUploadCommand: "private-command" }, { clientIdempotencyKey: "private-key", generationContext: { contentPack: { defaultAspectRatio: "9:16", maxClips: 5, clipLengthRanges: ["under_30s", "60_to_89s"], captionPreset: "minimal" } } });
    expect(card.html).not.toContain("private-");
    expect(card.html).toContain("<dt>Number of clips</dt><dd>Up to 5</dd>");
    expect(card.html).toContain("<dt>Clip length</dt><dd>&lt;30s, 60–89s</dd>");
    expect(card.html).toContain("Minimal captions");
    expect(card.html).toContain('type="file"');
    const received = uploadView({ outcome: "queued_for_ingest" }, {});
    expect(received.badge).toBe("Upload received");
    expect(received.html).not.toContain('type="file"');
  }));
  test("upload names each Dynamic caption style as the catalog does", bindServiceTestEnvironment(() => {
    for (const named of CAPTION_PRESETS.filter((preset) => preset.group === "Dynamic")) {
      const card = uploadView({}, { generationContext: { contentPack: { captionPreset: named.id } } });
      expect(card.html).toContain(`<dd>${named.name}</dd>`);
    }
  }));
  test("confirmation shows the selected destination, exact format/version, caption and settings without tokens", bindServiceTestEnvironment(() => {
    const card = confirmationView({ accountDisplayName: "Narriflow demo", preparationToken: "private-token", intent: { caption: "<script>bad()</script>", platform: "tiktok", aspectRatio: "9:16", resolution: "1080p", expectedEditorRevision: 4, scheduledFor: "2026-10-06T14:00:00Z", deliveryMode: "direct", accountId: "private-account", clipExportId: "private-export", providerSettings: { disableComments: true } } }, "en-US");
    expect(card.html).toContain("Narriflow demo");
    expect(card.html).toContain("9:16 / 1080p / Version 4");
    expect(card.html).toContain("&lt;script&gt;bad()&lt;/script&gt;");
    expect(card.html).toContain("Disable Comments");
    expect(card.html).not.toContain("private-");
  }));
  test("export progress reflects the export and warns about an earlier edit", bindServiceTestEnvironment(() => {
    const card = progressView({ project: { title: "Unrelated project" }, export: { status: "ready", progress: 100, resolution: "1080p", editorRevision: 0, isOlderVersion: true, variants: [{ aspectRatio: "9:16" }] } });
    expect(card.title).toBe("Your export is ready");
    expect(card.html).toContain("earlier edit");
    expect(card.html).not.toContain("Unrelated project");
  }));
  test("an incomplete confirmation result never claims approval or scheduling", bindServiceTestEnvironment(() => {
    const card = confirmationView({ status: "confirmation_required" });
    expect(card.badge).toBe("Review required");
    expect(card.html).not.toContain("Post scheduled");
  }));
  test("a retry that finds its post says what became of it, not that it is scheduled", bindServiceTestEnvironment(() => {
    const card = (status: string) => confirmationView({ socialPostId: "post", status });
    expect([card("scheduled").title, card("preparing_video").title]).toEqual(Array(2).fill("Your post is scheduled"));
    expect(card("cancelled").badge).toBe("Cancelled");
    expect(card("failed").title).toBe("This post failed");
    expect(card("needs_attention").html).toContain("It may already be live.");
    expect(card("reconciling").html).toContain("It may already be live.");
    expect(card("posted").title).toBe("The platform accepted this post");
    expect(card("processing").badge).toBe("In progress");
    for (const status of ["cancelled", "failed", "needs_attention", "posted", "reconciling", "processing"]) expect(card(status).html).not.toContain("Post scheduled");
  }));
});
