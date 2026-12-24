import { describe, expect, test } from "bun:test";
import { hasUserErrorMessage, userErrorMessage, USER_ERROR_MESSAGES } from ".";

describe("userErrorMessage", () => {
  test("explains selection-scoped campaign attention states", () => {
    expect(userErrorMessage("campaign_clip_stale")).toContain("changed");
  });

  test("a missing or private linked video says so, apart from a provider refusal", () => {
    const unavailable = userErrorMessage("source_link_unavailable");
    expect(unavailable).toBe("This video isn't available. Check the link, or upload the file instead.");
    expect(unavailable).not.toContain("refused");
    expect(userErrorMessage("source_provider_access_denied")).toContain("refused");
  });

  test("returns friendly copy for a known code", () => {
    expect(userErrorMessage("credits_exhausted")).toBe(
      USER_ERROR_MESSAGES.credits_exhausted,
    );
    expect(userErrorMessage("credits_exhausted")).toContain("credits");
    expect(userErrorMessage("credits_reservation_released")).toContain("Retry the import");
  });

  test("exhausted provider credits read as our outage, with the retry step", () => {
    const detection = userErrorMessage("openai_quota_exhausted");
    expect(detection).toBe(USER_ERROR_MESSAGES.openai_quota_exhausted);
    expect(detection).toContain("on our side");
    expect(detection).toContain("Retry detection");
    const transcription = userErrorMessage("elevenlabs_quota_exhausted");
    expect(transcription).toContain("on our side");
    expect(transcription).toContain("Retry transcription");
    // The customer can't top up our provider accounts.
    expect(`${detection} ${transcription}`).not.toMatch(/OpenAI|ElevenLabs|Scribe|add credits/i);
  });

  test("every Scribe failure code has safe copy that never names the provider", () => {
    for (const code of [
      "elevenlabs_api_key_missing",
      "elevenlabs_webhook_not_configured",
      "elevenlabs_auth_failed",
      "elevenlabs_quota_exhausted",
      "elevenlabs_invalid_media",
      "elevenlabs_invalid_language",
      "elevenlabs_result_invalid",
      "elevenlabs_submission_unconfirmed",
      "elevenlabs_transcription_submit_failed",
      "elevenlabs_transcript_fetch_failed",
      "elevenlabs_transcription_timeout",
      "elevenlabs_transcription_failed",
      "elevenlabs_source_fetch_failed",
    ]) {
      expect(hasUserErrorMessage(code)).toBe(true);
      expect(userErrorMessage(code)).not.toMatch(/OpenAI|ElevenLabs|Scribe/i);
    }
  });

  test("explains recovery from missing or invalid generation settings", () => {
    expect(userErrorMessage("workflow_content_pack_invalid")).toBe(
      "The saved generation settings are missing or invalid. Review the clip settings and start generation again.",
    );
  });

  test("distinguishes invalid clip lengths from retryable edit contention", () => {
    const invalid = userErrorMessage("editor_boundaries_invalid");
    const contention = userErrorMessage("retryable_contention");
    expect(invalid).toBe(USER_ERROR_MESSAGES.editor_boundaries_invalid);
    expect(invalid).toContain("range");
    expect(contention).toBe(USER_ERROR_MESSAGES.retryable_contention);
    expect(contention).toContain("changed while");
    expect(contention).not.toBe(invalid);
  });

  test("returns friendly copy for the shared plan refusals", () => {
    expect(userErrorMessage("plan_feature_required")).toBe(
      USER_ERROR_MESSAGES.plan_feature_required,
    );
    expect(userErrorMessage("plan_limit_reached")).toBe(
      USER_ERROR_MESSAGES.plan_limit_reached,
    );
  });

  test("missing library media names the way out: remove it from the clip", () => {
    for (const code of ["library_media_missing", "media_overlay_asset_invalid"]) {
      expect(hasUserErrorMessage(code)).toBe(true);
      expect(userErrorMessage(code)).toContain("Remove it from the clip");
      expect(userErrorMessage(code)).not.toContain("_");
    }
  });

  test("returns friendly copy for the Brand kit lock and font cap", () => {
    expect(userErrorMessage("brand_kit_locked")).toContain("default");
    expect(userErrorMessage("brand_font_cap_reached")).toContain("font limit");
  });

  test("returns friendly copy for the social OAuth codes", () => {
    expect(userErrorMessage("social_oauth_env_missing")).toBe(
      USER_ERROR_MESSAGES.social_oauth_env_missing,
    );
    expect(userErrorMessage("social_oauth_env_missing")).toContain(
      "configured on this server",
    );
    expect(userErrorMessage("social_oauth_start_failed")).toBe(
      USER_ERROR_MESSAGES.social_oauth_start_failed,
    );
    expect(userErrorMessage("social_oauth_start_failed")).toContain(
      "couldn't start the connection",
    );
    expect(userErrorMessage("social_oauth_origin_invalid")).toBe(
      USER_ERROR_MESSAGES.social_oauth_origin_invalid,
    );
    expect(userErrorMessage("social_oauth_origin_invalid")).toContain(
      "app URL",
    );
  });

  test("distinguishes safe stale-upload recovery from ambiguous completion", () => {
    const unavailable = userErrorMessage("upload_session_unavailable");
    expect(unavailable).toBe(
      USER_ERROR_MESSAGES.upload_session_unavailable,
    );
    expect(unavailable).toContain("fresh upload");

    const reconciliation = userErrorMessage(
      "upload_completion_reconciliation_required",
    );
    expect(reconciliation).toBe(
      USER_ERROR_MESSAGES.upload_completion_reconciliation_required,
    );
    expect(reconciliation).toContain("Don't start another upload");

    const completionFailure = userErrorMessage("upload_complete_failed");
    expect(completionFailure).toBe(
      USER_ERROR_MESSAGES.upload_complete_failed,
    );
    expect(completionFailure).toContain("Re-select the same file");
  });

  test.each([
    "remote_url_unsafe",
    "remote_fetch_timeout",
    "remote_media_too_large",
    "remote_media_invalid_content_type",
    "media_duration_unavailable",
    "rss_feed_too_large",
  ])("returns actionable copy for remote media code %s", (code) => {
    const message = userErrorMessage(code);
    expect(message).toBe(USER_ERROR_MESSAGES[code]);
    expect(message).not.toContain("localhost");
    expect(message).not.toContain("provider");
  });

  test("every dub refusal and failure code has specific copy that names the next step", () => {
    for (const code of [
      "dub_transcript_empty",
      "dub_transcript_untimed_cut",
      "dub_transcript_too_long",
      "dubbing_censor_unsupported",
      "dubbing_clip_too_long",
      "dub_narration_unfit",
      "dub_provider_rejected",
      "dub_provider_outcome_unknown",
      "dub_credits_not_reserved",
      "dub_price_changed",
      "dub_clip_superseded",
      "dubbing_clip_superseded",
      "dub_video_not_started",
    ]) {
      expect(hasUserErrorMessage(code)).toBe(true);
      expect(userErrorMessage(code)).toMatch(/try again|Trim|pick|Pick|Dub the new|Render again|Turn Auto Censor off/);
    }
    expect(userErrorMessage("dub_narration_unfit")).toContain("too long to fit");
  });

  test("a delete that is refused says why and what to do", () => {
    for (const code of ["export_delete_in_progress", "export_delete_busy", "export_has_open_proposal", "export_has_publication_history", "dub_delete_in_progress"]) {
      expect(hasUserErrorMessage(code)).toBe(true);
      expect(userErrorMessage(code)).toMatch(/[Dd]elete the (export|project)|Delete it once/);
    }
  });

  test("returns the generic fallback for an unknown code", () => {
    expect(userErrorMessage("totally_unknown_code")).toBe(
      "Something went wrong. Please try again or contact support.",
    );
  });

  test("distinguishes explicitly supported codes from generic fallback copy", () => {
    expect(hasUserErrorMessage("credits_exhausted")).toBe(true);
    expect(hasUserErrorMessage("P2024")).toBe(false);
  });

  test("does not tell users to retry deterministic storage metadata failures", () => {
    const message = userErrorMessage("storage_metadata_invalid");
    expect(message).toBe(USER_ERROR_MESSAGES.storage_metadata_invalid);
    expect(message).toContain("contact support");
    expect(message).toContain("won't resolve");
  });

  test("keeps an incomplete Clip deletion retryable without exposing storage details", () => {
    const message = userErrorMessage("clip_storage_delete_incomplete");
    expect(message).toBe(
      "Some clip media could not be deleted. The clip is still here, so try deleting it again.",
    );
    expect(message).not.toContain("object key");
    expect(message).not.toContain("provider");
  });

  test("keeps recovery copy free of internal editing and publishing terms", () => {
    for (const code of [
      "publication_capability_version_mismatch",
      "scene_template_document_limit",
    ]) {
      const message = userErrorMessage(code);
      expect(message).not.toMatch(/Editor Document|publishing adapter/i);
    }
  });

  test("returns null for null and undefined", () => {
    expect(userErrorMessage(null)).toBeNull();
    expect(userErrorMessage(undefined)).toBeNull();
  });
});
