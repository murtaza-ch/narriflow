/** Maps internal error codes to user-facing copy. Keep messages calm,
 *  specific, and actionable. Fall back to a generic message for unknowns. */
export const USER_ERROR_MESSAGES: Record<string, string> = {
	youtube_upload_limit_exceeded:
		"YouTube says this channel has reached its upload limit. Try again later.",
	youtube_quota_exceeded:
		"Narriflow has reached YouTube's publishing quota. Try again later.",
	workspace_name_invalid:
		"Workspace names must be between 1 and 80 characters.",
	workspace_timezone_invalid:
		"Enter a valid IANA timezone, such as America/New_York.",
	workspace_collaboration_disabled:
		"Workspace collaboration is not enabled for this account.",
	workspace_admin_invite_owner_required:
		"Only Workspace owners can invite admins.",
	workspace_invite_email_invalid: "Enter a valid email address.",
	workspace_member_already_exists: "This person is already a Workspace member.",
	workspace_invite_unavailable: "This invitation is no longer available.",
	workspace_api_name_required: "Enter a name for this API key.",
	workspace_api_scope_invalid:
		"One or more requested API key permissions are unsupported.",
	callback_url_invalid:
		"Use a public HTTPS URL on port 443, such as https://hooks.example.com/narriflow.",
	callback_secret_required:
		"Create a callback signing secret first. Webhooks are signed with it.",
	webhook_exists:
		"This workspace already has a webhook for that URL. Delete it first to change its events.",
	webhook_limit_reached: "A workspace can have 10 webhooks. Delete one first.",
	webhook_not_found: "This webhook no longer exists.",
	webhook_test_throttled:
		"A test event was just sent to this webhook. Wait a few seconds and try again.",
	workspace_paid_members_unavailable:
		"This Workspace cannot add paid members right now.",
	workspace_billing_action_required:
		"Resolve Workspace billing before adding a paid member.",
	workspace_invite_invalid: "This invitation is invalid or has expired.",
	workspace_invite_email_mismatch:
		"Sign in with the email address this invitation was sent to.",
	workspace_members_unavailable:
		"This Workspace cannot accept members right now.",
	workspace_admin_promotion_owner_required:
		"Only Workspace owners can promote admins.",
	workspace_member_not_found: "This member is no longer available.",
	workspace_owner_role_immutable: "The Workspace owner role cannot be changed.",
	workspace_admin_peer_forbidden: "Admins cannot manage other admins.",
	workspace_owner_removal_forbidden: "The Workspace owner cannot be removed.",
	workspace_creation_disabled:
		"Workspace creation is not enabled for this account.",
	workspace_user_not_found: "Your account is no longer available.",
	workspace_limit_reached: "This account has reached the Workspace limit.",
	workspace_checkout_state_invalid:
		"This Workspace must be kept. Open billing to manage its checkout.",
	workspace_no_longer_exists:
		"This Workspace no longer exists. Start a new workspace checkout.",
	workspace_folder_name_taken: "A folder with this name already exists.",
	upload_session_idempotency_conflict:
		"This upload was already started with different settings. Start a new upload.",
	upload_session_not_found:
		"This upload is no longer available. Choose the file again to restart it.",
	upload_session_invalid_state:
		"This upload changed state. Refresh its status before trying again.",
	upload_session_integrity_failed:
		"The uploaded file could not be verified. Choose the file again to restart it.",
	ingest_max_duration_exceeded:
		"This video is longer than your plan allows. Upgrade or trim it and try again.",
	source_live_unsupported:
		"That video is live or hasn't started yet. Import it after the stream ends.",
	source_media_invalid:
		"We couldn't read that file. It may be damaged or not a real video or audio file. Export it again and retry.",
	source_audio_video_mismatch:
		"The sound and the picture of this video have different lengths. Export it again and retry.",
	ingest_download_failed:
		"We couldn't download that source. Check the link and try again.",
	ingest_unsupported_format:
		"That media format isn't supported. Please upload an MP4, MOV, or common audio file.",
	ingest_job_failed:
		"We couldn't process that upload. Please try again, or contact support if it keeps failing.",
	upload_finalize_missing_key:
		"We lost track of the uploaded file while finishing setup. Please upload again.",
	worker_unhandled_error:
		"An unexpected error interrupted processing — often a brief network hiccup. Retry ingest; if it keeps failing, contact support.",
	worker_unknown_job_type:
		"We hit an unexpected internal error preparing this project. Please contact support.",
	storage_metadata_invalid:
		"We hit an internal storage error preparing this project. Please contact support; retrying the same upload won't resolve it.",
	source_download_failed:
		"We couldn't download that source. Check the link and try again.",
	remote_media_download_failed:
		"We couldn't download that media. Check the link and try again.",
	remote_url_unsafe:
		"That media link isn't safe to download. Choose another source.",
	remote_fetch_timeout:
		"The media download timed out. Try again or choose another source.",
	remote_media_too_large:
		"That media file is too large to process. Choose a smaller file and try again.",
	remote_media_invalid_content_type:
		"That link didn't return a supported audio or video file. Choose another source.",
	media_duration_unavailable:
		"We couldn't verify the media duration. Check the file and try again.",
	source_has_no_speech:
		"We couldn't find any speech in this video, so there is nothing to pick clips from. Try Caption only, or upload a video with audio.",
	clip_length_exceeds_source:
		"The video, or the part of it you chose, is too short for these clip lengths. Choose Auto or a shorter length. Clips of 3 to 5 minutes need 6 minutes of video, 5 to 10 need 10, and 10 to 15 need 20.",
	source_video_unavailable:
		"The original video isn't available, so we can't make clips from it. Upload the video again to make more.",
	source_audio_unavailable:
		"This video was imported without its audio because its captions were supplied or turned off. Import it again to make clips from its speech.",
	whole_source_too_long:
		"Caption-only videos can be up to 3 minutes. Trim the video and try again.",
	whole_source_too_short:
		"Caption-only videos must be at least 1 second long.",
	rss_feed_too_large:
		"That RSS feed is too large to import. Choose a feed with fewer entries.",
	rss_download_failed:
		"We couldn't fetch that RSS feed. Check the link and try again.",
	rss_invalid_xml:
		"That URL did not return valid XML. Check the feed address and try again.",
	rss_unsupported_document: "That URL is not a supported RSS or Atom feed.",
	rss_no_media_episodes:
		"That feed does not contain downloadable audio or video episodes.",
	rss_episode_not_found:
		"That episode is no longer present in the feed. Refresh the feed and choose another episode.",
	autopilot_rule_limit_reached:
		"This workspace already has ten Autopilot rules. Remove an old rule before creating another.",
	rss_missing_enclosure:
		"That RSS episode doesn't have a downloadable audio file. Choose a different episode.",
	upload_too_long:
		"This video is longer than your plan allows per video. Choose a shorter video; Billing lists each plan's per-video limit.",
	credits_exhausted:
		"This video needs more credits than your workspace has left this month. Credits renew on the 1st (UTC), then retry the import; Billing lists each plan's monthly credits.",
	credits_reservation_released:
		"This video's credit reservation was released before processing started. Retry the import to reserve credits again.",
	workspace_processing_capacity_reached:
		"Your workspace is already processing as many videos as your plan allows. Try again when one finishes.",
	upload_source_changed:
		"The uploaded file changed after it was checked. Start a fresh upload.",
	transcription_failed:
		"Transcription didn't complete. Please retry — if it keeps failing, contact support.",
	transcription_run_failed:
		"Transcription didn't complete. Please retry — if it keeps failing, contact support.",
	elevenlabs_transcription_submit_failed:
		"Transcription didn't complete. Please retry — if it keeps failing, contact support.",
	elevenlabs_transcript_fetch_failed:
		"Transcription didn't complete. Please retry — if it keeps failing, contact support.",
	elevenlabs_transcription_failed:
		"Transcription didn't complete. Please retry — if it keeps failing, contact support.",
	elevenlabs_source_fetch_failed:
		"Transcription didn't complete. Please retry — if it keeps failing, contact support.",
	elevenlabs_transcription_timeout:
		"Transcription didn't complete. Please retry — if it keeps failing, contact support.",
	elevenlabs_submission_unconfirmed:
		"Transcription didn't complete. Please retry — if it keeps failing, contact support.",
	elevenlabs_result_invalid:
		"Transcription didn't complete. Please retry — if it keeps failing, contact support.",
	elevenlabs_api_key_missing:
		"Transcription is temporarily unavailable on our side. Retry transcription in a little while.",
	elevenlabs_webhook_not_configured:
		"Transcription is temporarily unavailable on our side. Retry transcription in a little while.",
	elevenlabs_auth_failed:
		"Transcription is temporarily unavailable on our side. Retry transcription in a little while.",
	elevenlabs_quota_exhausted:
		"Transcription is temporarily unavailable on our side. Retry transcription in a little while.",
	elevenlabs_invalid_media:
		"We couldn't read the audio in this video. Check that the file plays, then upload it again.",
	elevenlabs_invalid_language:
		"The chosen language isn't supported for transcription. Pick another language or use Auto-detect, then retry.",
	moment_detection_failed:
		"Clip detection didn't complete. Please retry generation.",
	clip_detection_run_failed:
		"Clip detection didn't complete. Please retry generation.",
	clip_rendering_failed: "A clip failed to render. Try rendering it again.",
	clip_rendering_run_failed: "A clip failed to render. Try rendering it again.",
	clip_render_group_failed: "A clip failed to render. Try rendering it again.",
	clip_render_variant_failed:
		"A clip failed to render. Try rendering it again.",
	ffmpeg_render_failed: "A clip failed to render. Try rendering it again.",
	render_deadline_exceeded:
		"This clip took too long to render. Try again, or choose 1080p if you exported in 4K.",
	hdr_dolby_vision_unsupported:
		"This video uses a Dolby Vision format we can't convert yet. Export it from your camera or editor as standard HDR or SDR and upload again.",
	auto_render_queue_failed:
		"We couldn't queue your clips for rendering. Please try again.",
	dubbing_failed: "Voiceover dubbing didn't complete. Please try again.",
	dub_failed: "Voiceover dubbing didn't complete. Please try again.",
	dubbing_run_failed: "Voiceover dubbing didn't complete. Please try again.",
	dub_provider_outcome_unknown:
		"We lost the connection to the voice service before the dub was ready. You weren't charged. Please try again.",
	dub_credits_not_reserved:
		"This dub couldn't start. You weren't charged. Please try again.",
	dub_price_changed:
		"This clip changed, so the dub costs a different amount now. Check the new price, then try again.",
	dub_transcript_empty:
		"This clip has no spoken words to dub. Pick a clip with speech.",
	dub_transcript_untimed_cut:
		"A cut in this clip falls inside a line without word timing, so it can't be dubbed. Move the cut to a sentence boundary in the editor, then try again.",
	dub_transcript_too_long:
		"This clip has too many sentences to dub. Trim it in the editor, then try again.",
	dubbing_censor_unsupported:
		"Dubbing isn't available for clips with Auto Censor edits. Turn Auto Censor off for this clip, then try again.",
	dubbing_clip_too_long:
		"Dubs work on clips of up to 3 minutes. Trim this clip in the editor, then try again.",
	dub_narration_unfit:
		"The translated narration is too long to fit this clip's timing. Try again or pick another language.",
	dub_provider_rejected:
		"The voice service couldn't dub this clip. Try again or pick another voice or language.",
	dub_clip_superseded:
		"This clip was edited after the dub was made. Dub the new version: it's free while the words are the same.",
	dubbing_clip_superseded:
		"This clip was edited after the dub was made. Dub the new version: it's free while the words are the same.",
	dub_delete_in_progress:
		"This dub is still being made. Delete it once it's finished.",
	dub_video_not_started:
		"The dub video couldn't start. Use Render again to try once more.",
	export_bundle_source_superseded: "The bundle source changed. Create a new export bundle.",
	export_delete_in_progress:
		"This export is still being made. Delete it once it's finished.",
	export_delete_busy:
		"An editor package, a ZIP or a thumbnail is being made from this export. Delete the export once that's finished.",
	export_has_open_proposal:
		"A post waiting in your publishing queue uses this export. Reject the post in your calendar's Queue, then delete the export.",
	export_has_publication_history:
		"This export was scheduled, posted or sent for review, so it's kept as the record. Delete the project to remove it.",
	editor_package_source_not_ready:
		"This format hasn't finished rendering yet. Prepare the editor package once its video is ready.",
	editor_package_unsupported_source:
		"Editor packages need a video source. This project only has audio.",
	editor_package_unsupported_frame_rate:
		"Premiere Pro can't open this video's frame rate as a sequence, so it has no editor package. Download the video instead.",
	editor_package_clip_too_long:
		"Editor packages work on clips of up to 10 minutes. Trim this clip in the editor, then export it again.",
	editor_package_busy:
		"Other editor packages are still being prepared. Try again in a few minutes.",
	editor_package_not_ready: "This editor package isn't ready to download yet.",
	editor_package_expired:
		"This editor package is no longer stored. Prepare it again to download it.",
	editor_package_too_large:
		"This clip's layers are too large for one editor package. Trim the clip, then export it again.",
	editor_package_too_many_layers:
		"This clip has too many captions, titles and graphics for one editor package. Trim the clip, then export it again.",
	editor_package_incomplete:
		"The editor package came out incomplete, so it wasn't saved. Try again.",
	// L10: `music_download_failed`/`sfx_download_failed` are RESERVED — render-
	// clips.ts's music/SFX download failures are log-and-skip (the track is
	// silently dropped from the render, never fails the clip; see the
	// `clip_music_download_failed`/`clip_sfx_download_failed` structured logs
	// there), so these codes never actually reach a user-facing error surface
	// today. Kept mapped here anyway in case a future caller starts
	// surfacing them (e.g. a synchronous "add to my clip now" flow that
	// fails fast instead of skipping).
	music_download_failed: "We couldn't add that music track. Please try again.",
	sfx_download_failed: "We couldn't add that sound effect. Please try again.",
	broll_download_failed: "We couldn't add that b-roll clip. Please try again.",
	checkout_failed: "We couldn't start checkout. Please try again.",
	social_publish_failed:
		"We couldn't publish to that platform. Please try again.",
	social_post_publish_failed:
		"We couldn't publish that post. Please try again.",
	social_platform_unsupported: "That social platform isn't supported yet.",
	social_provider_failed:
		"The platform rejected the upload. Please try again shortly.",
	social_account_missing:
		"That account is no longer connected. Reconnect it in Settings → Social, then schedule the post again.",
	social_asset_missing:
		"The rendered clip for this post is no longer available. Re-render the clip, then schedule it again.",
	social_post_schedule_failed:
		"We couldn't schedule that post. Check the account connection and try again.",
	review_approval_required:
		"This exact clip export needs approval before it can be scheduled.",
	posting_schedule_missing:
		"Add posting slots to this account before accepting posts into its queue.",
	posting_schedule_exhausted:
		"This account's posting slots are all taken for the next year. Add slots, or clear some posts.",
	campaign_schedule_posting_schedule_missing:
		"Add posting slots to every selected account, or choose a date and time instead.",
	social_proposal_not_found: "This proposal was already accepted or rejected.",
	social_proposal_unavailable: "This proposal was already accepted or rejected.",
	social_proposal_tiktok_options_required:
		"Choose how this post goes to TikTok, and its visibility, before accepting it.",
	social_proposal_caption_required:
		"Write a caption for this post before accepting it.",
	social_proposal_caption_too_long:
		"This caption is longer than the platform allows. Shorten it.",
	social_proposal_variant_unavailable:
		"This export has no finished format that the platform accepts. Export another format, then propose it again.",
	social_proposal_limit_reached:
		"A Workspace can hold 200 proposals. Accept or reject some first.",
	standing_grant_not_found: "This grant no longer exists.",
	standing_grant_rule_not_found:
		"Choose one of this Workspace's Autopilot rules.",
	standing_grant_account_unavailable:
		"Choose a connected account of this Workspace. Reconnect it first if it needs attention.",
	standing_grant_tiktok_excluded:
		"TikTok needs the creator's choices on every post, so it can't hold a standing grant. Accept its proposals yourself.",
	standing_grant_duplicate:
		"This rule already has a grant for that destination. Renew or revoke it instead.",
	standing_grant_closed:
		"This grant was revoked. Create a new one.",
	standing_grant_not_active: "Only an active grant can be paused.",
	standing_grant_unavailable:
		"The grant that covered this post is no longer active.",
	standing_grant_rule_changed:
		"The Autopilot rule changed after this was granted. Renew the grant to approve the new settings.",
	standing_grant_cap_reached:
		"The grant's daily or weekly cap is reached, so this stays a proposal for you to accept.",
	review_override_forbidden:
		"Only a Workspace Owner or Admin can override review approval.",
	review_override_reason_invalid:
		"Add an override reason between 1 and 500 characters.",
	review_override_conflict:
		"This approval override changed. Start a new scheduling attempt.",
	review_export_not_found:
		"The exact clip export is no longer available. Refresh and choose the clip again.",
	review_approval_policy_invalid:
		"This project's approval policy is invalid. Reapply the Brand profile before publishing.",
	social_post_cancel_failed:
		"We couldn't cancel that post — it may have already started publishing. Check its current status above.",
	link_missing_url: "No video link was provided. Paste a link and try again.",
	link_unsupported_source:
		"We can't import that link. Paste a YouTube video or Dropbox link, or upload the file.",
	drive_token_expired:
		"Your Google Drive access expired. Choose the file again.",
	drive_token_invalid:
		"That Google Drive sign-in can't be used here. Choose the file again.",
	drive_file_unavailable:
		"We couldn't read that file from Google Drive. Choose the file again.",
	drive_file_not_video:
		"That Google Drive file isn't a video. Choose a video file.",
	worker_command_timeout:
		"That step took too long and timed out. Please try again.",
	worker_command_failed:
		"We couldn't fetch that video. Make sure it's public and still available, then try again.",
	source_provider_access_denied:
		"The video provider refused this import. Upload the video file instead.",
	source_link_unavailable:
		"This video isn't available. Check the link, or upload the file instead.",
	worker_command_missing:
		"Our processing service is temporarily unavailable. Please try again shortly, or contact support if this continues.",
	link_download_missing_file:
		"We couldn't download that video — it may be too large, private, or no longer available.",
	rate_limited:
		"You're doing that a bit too fast. Please wait a moment and try again.",
	upload_session_unavailable:
		"That saved upload is no longer available. We'll start a fresh upload safely.",
	upload_completion_reconciliation_required:
		"Your upload may already be complete, but we couldn't confirm it yet. Don't start another upload; try again later or contact support.",
	upload_presign_failed: "We couldn't prepare the upload. Please try again.",
	upload_complete_failed:
		"We couldn't confirm the upload completed. Re-select the same file to check its status.",
	ingest_retry_limit_exceeded:
		"You've reached the retry limit for this failed upload. Start a new upload, or contact support if the problem continues.",
	ingest_not_failed:
		"This project's status just changed — refresh the page to see its latest state.",
	source_storage_key_missing:
		"The original source for this project is no longer available. Re-upload the source to render again.",
	workflow_source_missing:
		"The original source for this project is no longer available. Re-upload the source to continue.",
	workflow_content_pack_invalid:
		"The saved generation settings are missing or invalid. Review the clip settings and start generation again.",
	social_oauth_env_missing:
		"This platform's connection isn't configured on this server yet. Add the provider API credentials and try again.",
	social_oauth_origin_invalid:
		"This server's app URL isn't configured correctly. Contact the workspace administrator.",
	social_oauth_start_failed:
		"We couldn't start the connection flow. Please try again.",
	project_access_denied: "You don't have access to this project.",
	project_has_active_workflow:
		"This project has a run in progress. Wait for it to finish, then try deleting again.",
	project_has_active_publication:
		"Resolve the project's live or uncertain social publication before deleting it.",
	publication_frozen_media_missing:
		"The exact video frozen for this post is unavailable. Create a new scheduled post.",
	publication_media_capability_mismatch:
		"This video is longer, shorter or larger than the platform allows. Edit the clip, then schedule it again.",
	publication_media_preparation_failed:
		"The exact video for this post could not be prepared. Review the clip export and create a new scheduled post.",
	tiktok_publication_invalid:
		"TikTok no longer takes this video, caption or cover for this account. Change the clip, then schedule a new post.",
	tiktok_daily_post_limit:
		"TikTok says this account has reached its daily post limit. Try again tomorrow, or post from the TikTok app.",
	tiktok_rate_limit:
		"TikTok is limiting posts from this account right now. Try again later, or post from the TikTok app.",
	tiktok_pending_drafts_limit:
		"TikTok has too many pending inbox uploads. Open TikTok to publish or remove pending uploads, then schedule this delivery again.",
	tiktok_account_restricted:
		"TikTok is restricting uploads from this account. Resolve the restriction in TikTok before trying again.",
	tiktok_permission_required:
		"Reconnect TikTok and allow the permissions required for this delivery mode.",
	tiktok_audit_privacy_required:
		"TikTok only lets apps it hasn't reviewed post to private accounts. Make this TikTok account private and try again, or send the video to your TikTok inbox.",
	tiktok_privacy_setting_changed:
		"The privacy option chosen for this post is no longer available on TikTok. Schedule it again and choose another.",
	tiktok_authentication_required:
		"Your TikTok connection expired or was revoked. Reconnect the account before trying again.",
	social_account_reconnect_required:
		"Reconnect the selected social account before creating a new scheduled post.",
	publication_capability_version_mismatch:
		"This post was prepared with an older publishing setup. Create a new scheduled post.",
	ingest_handoff_unavailable:
		"Your video was imported, but we couldn't start making clips from it. Its credits were returned. Retry the import, or contact support if it keeps happening.",
	ingest_retries_exhausted:
		"We retried this upload automatically a few times and it kept failing. Try again, or contact support if it keeps happening.",
	workflow_retries_exhausted:
		"We retried this step automatically a few times and it kept failing. Please try again, or contact support if it keeps happening.",
	worker_stalled:
		"Processing was interrupted unexpectedly. Please try again, or contact support if it keeps happening.",
	clip_not_found:
		"That clip is no longer available. Refresh the page to see this project's current clips.",
	spare_moment_unavailable:
		"That moment is no longer available. Refresh the page to see this project's current clips.",
	spare_moment_conflict:
		"This project's clips changed while we were adding that moment. Please try again.",
	editor_boundaries_invalid:
		"That clip range is outside the editable source or duration limits. Choose a different start or end point.",
	editor_document_empty_timeline:
		"That edit would remove the entire clip. Keep at least one frame of footage.",
	retryable_contention:
		"This clip changed while you were editing it. Try saving your changes again.",
	persistence_unavailable:
		"Clip editing is temporarily unavailable. Please try again shortly.",
	clip_title_update_failed: "We couldn't rename this clip. Please try again.",
	clip_title_suggestion_failed:
		"We couldn't come up with title ideas just now. Please try again.",
	clip_emoji_suggestion_failed:
		"We couldn't add emojis just now. Please try again.",
	transcript_not_ready:
		"The transcript isn't ready yet. Try again when transcription finishes.",
	// Configuration, not a transient fault — telling someone to "try again" sends
	// them in a loop until an operator sets the key. Also thrown by the content
	// suite, which previously fell through to the generic message.
	openai_not_configured:
		"AI features aren't configured on this server yet. Add an OpenAI API key and try again.",
	// Provider accounts are ours, not the customer's: say it's on our side and
	// how to retry. Workers log the provider detail at error level for operators.
	openai_quota_exhausted:
		"Clip detection is temporarily unavailable on our side. Retry detection in a little while.",
	openai_rate_limited:
		"Our AI provider is busy right now. Please try again in a minute.",
	openai_request_failed:
		"Our AI provider didn't respond. Please try again in a moment.",
	openai_bad_output:
		"The AI returned something we couldn't use. Please try again.",
	clip_duplicate_failed: "We couldn't duplicate this clip. Please try again.",
	clip_delete_failed: "We couldn't delete this clip. Please try again.",
	clip_storage_delete_incomplete:
		"Some clip media could not be deleted. The clip is still here, so try deleting it again.",
	clip_selection_invalid:
		"That selection is too close to the edge of the transcript to create a clip. Select a bit more and try again.",
	clip_create_from_selection_failed:
		"We couldn't create a clip from that selection. Please try again.",
	clip_source_missing:
		"Generate clips for this project first, then you can create clips from its transcript.",
	library_search_unavailable:
		"Library search is temporarily unavailable. Please try again in a moment.",
	library_search_query_invalid: "Search for 2 to 300 characters.",
	clip_has_publication_history:
		"This clip has review or publishing history, so it can't be deleted on its own. Delete the project to remove it.",
	clip_has_scheduled_posts:
		"This clip has scheduled or publishing social posts. Cancel them in Publish, then delete the clip.",
	scene_template_document_limit:
		"This scene exceeds this clip's editing limits. Adjust the clip in Studio first.",
	campaign_clip_stale:
		"This clip changed after selection. Refresh the project before retrying it.",
	campaign_clip_not_found:
		"This clip is no longer in the project. Refresh the project to update the selection.",
	plan_feature_required:
		"Your plan doesn't include this. See Billing for the plans that do.",
	plan_limit_reached:
		"This goes past your plan's limit. Remove one you no longer use, or see Billing for plans that include more.",
	brand_kit_locked:
		"This Brand Profile is locked on your plan. Make it the default, or delete another one, to edit it. You can still use it on new projects.",
	brand_font_cap_reached:
		"Your plan's custom font limit is reached, so this font wasn't added. Delete a font you no longer use, or see Billing for plans with more.",
	publication_plan_required:
		"This post wasn't sent: the workspace's plan no longer includes social publishing. Change the plan, then schedule it again.",
	publication_thumbnail_plan_required:
		"This post wasn't sent: its custom thumbnail needs a plan with custom thumbnails. Schedule it again without the thumbnail, or change the plan.",
	publication_account_beyond_plan:
		"This post wasn't sent: the plan publishes to fewer accounts than are connected. Disconnect an older account, then schedule it again.",
	scene_visual_asset_invalid:
		"A scene uses an image or video that was deleted or changed. Replace or remove it.",
	scene_visual_asset_range_invalid:
		"A scene plays past the end of its video. Shorten it or choose another video.",
	visual_broll_asset_invalid:
		"A B-roll image was deleted or changed. Remove it from the clip.",
	media_overlay_asset_invalid:
		"An overlay's file was deleted, changed or is too short for its place on the timeline. Remove it from the clip.",
	library_media_missing:
		"A file in this clip was deleted from your library. Remove it from the clip to keep saving.",
	library_font_missing:
		"A font in this clip was deleted from your library. Choose another font to keep saving.",
	// Extend as new codes appear.
};

export function hasUserErrorMessage(code: string): boolean {
	return Object.hasOwn(USER_ERROR_MESSAGES, code);
}

export function userErrorMessage(
	code: string | null | undefined,
): string | null {
	if (!code) return null;
	return (
		USER_ERROR_MESSAGES[code] ??
		"Something went wrong. Please try again or contact support."
	);
}
