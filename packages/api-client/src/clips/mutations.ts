import type { QueryClient } from "@tanstack/query-core";
import type { InferRequestType } from "hono/client";
import type {
  AnalyzeSpeechCleanupRequest,
  CreateClipFromSelection,
  RegenerateClipsRequest,
  SuggestClipEmojis,
} from "@narriflow/validators/api/clips";
import {
  CAMPAIGN_RETRY_OF_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  invalidateScoped,
  type WorkspaceScope,
} from "../core";
import { invalidateProject, invalidateProjectCollections } from "../projects";
import { invalidateWorkspaceUsage } from "../workspace/queries";
import type { ClipsClient } from "./index";
import { CLIP_RESOURCES } from "./queries";

/** The JSON body an endpoint accepts, inferred from the route chain (and so from its shared schema). */
type JsonBody<Endpoint extends (...args: never[]) => Promise<unknown>> =
  InferRequestType<Endpoint> extends { json: infer Body } ? Body : never;

type Campaign = ClipsClient["projects"][":id"]["campaign-operations"];

const withKey = (idempotencyKey: string, retryOfId?: string) => ({
  headers: {
    [IDEMPOTENCY_KEY_HEADER]: idempotencyKey,
    ...(retryOfId ? { [CAMPAIGN_RETRY_OF_HEADER]: retryOfId } : {}),
  },
});

/**
 * Clip, campaign and thumbnail commands. Retryable acceptance takes the
 * intent's Idempotency-Key (`runtime.createIntent()`) and keeps it through
 * timeouts and token refreshes; a changed payload is a new intent. Campaign
 * commands pass `retryOfId` to retry one earlier operation. Deleting is
 * naturally idempotent and carries no key.
 */
export const clipCommands = {
  /** Copies the clip and its media. A replay with the same key returns the accepted copy. */
  duplicate(client: ClipsClient, projectId: string, clipId: string, idempotencyKey: string) {
    return client.projects[":id"].clips[":clipId"].duplicate
      .$post({ param: { id: projectId, clipId } }, withKey(idempotencyKey))
      .then((response) => response.json());
  },

  /** A clip over a transcript range of the Project (library search "make a clip"). */
  createFromRange(client: ClipsClient, projectId: string, range: CreateClipFromSelection, idempotencyKey: string) {
    return client.projects[":id"].clips["create-from-range"]
      .$post({ param: { id: projectId }, json: range }, withKey(idempotencyKey))
      .then((response) => response.json());
  },

  /** A clip carved out of the source clip's transcript selection. A replay with the same key returns the accepted clip. */
  createFromSelection(
    client: ClipsClient,
    projectId: string,
    clipId: string,
    range: CreateClipFromSelection,
    idempotencyKey: string,
  ) {
    return client.projects[":id"].clips[":clipId"]["create-from-selection"]
      .$post({ param: { id: projectId, clipId }, json: range }, withKey(idempotencyKey))
      .then((response) => response.json());
  },

  /** Adds a spare moment as a clip and renders it: `{ clip, workflowRunId }`, with a null run when someone else had added it.
   * The moment's id is the idempotency key, so a retry is safe. Errors: `spare_moment_unavailable`, `spare_moment_conflict` (try again). */
  addSpareMoment(client: ClipsClient, projectId: string, spareId: string) {
    return client.projects[":id"]["spare-moments"][":spareId"].add
      .$post({ param: { id: projectId, spareId } })
      .then((response) => response.json());
  },

  /** Permanent. Refused with `clip_has_scheduled_posts` while posts are scheduled or publishing, and with `clip_has_publication_history` once it has review or publishing history. */
  remove(client: ClipsClient, projectId: string, clipId: string) {
    return client.projects[":id"].clips[":clipId"].$delete({ param: { id: projectId, clipId } }).then((response) => response.json());
  },

  suggestTitles(client: ClipsClient, projectId: string, clipId: string) {
    return client.projects[":id"].clips[":clipId"]["title-suggestions"]
      .$post({ param: { id: projectId, clipId } })
      .then((response) => response.json());
  },

  /** AI Caption Emojis by Word Key (`{ emojis }`); writes nothing. Errors: `openai_not_configured`, `openai_rate_limited`, `clip_emoji_suggestion_failed`. */
  suggestEmojis(client: ClipsClient, projectId: string, clipId: string, input: SuggestClipEmojis) {
    return client.projects[":id"].clips[":clipId"].emojis.suggest
      .$post({ param: { id: projectId, clipId }, json: input })
      .then((response) => response.json());
  },

  /**
   * AI speech cleanup of the clip's saved window: every guarded removal by kind, filtered by level in
   * the Studio. A settled analysis replays free (`charge.cached`); `fallback` and `nothing` charge
   * nothing. Save pending edits first: `editorRevision` names the saved document. Errors:
   * `credits_exhausted` (with the usage details the upgrade prompt reads), `editor_revision_conflict`.
   */
  analyzeSpeechCleanup(client: ClipsClient, projectId: string, clipId: string, input: AnalyzeSpeechCleanupRequest) {
    return client.projects[":id"].clips[":clipId"]["speech-cleanup"].analyze
      .$post({ param: { id: projectId, clipId }, json: input })
      .then((response) => response.json());
  },

  regenerate(client: ClipsClient, projectId: string, input: RegenerateClipsRequest, idempotencyKey: string) {
    return client.projects[":id"].clips.regenerate
      .$post({ param: { id: projectId }, json: input }, withKey(idempotencyKey))
      .then((response) => response.json());
  },

  render(client: ClipsClient, projectId: string, input: JsonBody<ClipsClient["projects"][":id"]["clips"]["render"]["$post"]>, idempotencyKey: string) {
    return client.projects[":id"].clips.render
      .$post({ param: { id: projectId }, json: input }, withKey(idempotencyKey))
      .then((response) => response.json());
  },

  requestThumbnailFrame(client: ClipsClient, projectId: string, input: JsonBody<ClipsClient["projects"][":id"]["thumbnail-frames"]["$post"]>) {
    return client.projects[":id"]["thumbnail-frames"]
      .$post({ param: { id: projectId }, json: input })
      .then((response) => response.json());
  },

  retryThumbnailFrame(client: ClipsClient, projectId: string, operationId: string) {
    return client.projects[":id"]["thumbnail-frames"][":operationId"].retry
      .$post({ param: { id: projectId, operationId } })
      .then((response) => response.json());
  },

  previewEditorAction(client: ClipsClient, projectId: string, input: JsonBody<Campaign["preview-editor-action"]["$post"]>) {
    return client.projects[":id"]["campaign-operations"]["preview-editor-action"]
      .$post({ param: { id: projectId }, json: input })
      .then((response) => response.json());
  },

  applyBrandProfile(
    client: ClipsClient,
    projectId: string,
    input: JsonBody<Campaign["apply-brand-profile"]["$post"]>,
    idempotencyKey: string,
    retryOfId?: string,
  ) {
    return client.projects[":id"]["campaign-operations"]["apply-brand-profile"]
      .$post({ param: { id: projectId }, json: input }, withKey(idempotencyKey, retryOfId))
      .then((response) => response.json());
  },

  applyStyle(
    client: ClipsClient,
    projectId: string,
    input: JsonBody<Campaign["apply-style"]["$post"]>,
    idempotencyKey: string,
    retryOfId?: string,
  ) {
    return client.projects[":id"]["campaign-operations"]["apply-style"]
      .$post({ param: { id: projectId }, json: input }, withKey(idempotencyKey, retryOfId))
      .then((response) => response.json());
  },
};

/** Mutations never retry on their own; spread into `useMutation` options. */
export const clipMutationOptions = { retry: false } as const;

/** Clip rows changed: the Project's clip list, spare moments, grants, operations and its screen. */
export async function invalidateProjectClips(queryClient: QueryClient, scope: WorkspaceScope, projectId: string) {
  await Promise.all([
    invalidateScoped(queryClient, scope, "clips", CLIP_RESOURCES.list, projectId),
    invalidateScoped(queryClient, scope, "clips", CLIP_RESOURCES.spareMoments, projectId),
    invalidateScoped(queryClient, scope, "clips", CLIP_RESOURCES.previews, { id: projectId }),
    invalidateScoped(queryClient, scope, "clips", CLIP_RESOURCES.campaignOperations, projectId),
    invalidateProject(queryClient, scope, projectId),
  ]);
}

/**
 * After a clip was created, copied or deleted, or an operation was accepted:
 * the clip reads above, project counts and Workspace usage (render and
 * generation spend credits on acceptance).
 */
export async function invalidateAfterClipChange(queryClient: QueryClient, scope: WorkspaceScope, projectId: string) {
  await Promise.all([
    invalidateProjectClips(queryClient, scope, projectId),
    // Home and explorer show each Project's clip count.
    invalidateProjectCollections(queryClient, scope),
    invalidateWorkspaceUsage(queryClient, scope),
  ]);
}

/** After a thumbnail frame request or retry: its operation poll. */
export function invalidateAfterThumbnailFrame(queryClient: QueryClient, scope: WorkspaceScope, projectId: string) {
  return invalidateScoped(queryClient, scope, "clips", CLIP_RESOURCES.thumbnailFrame, { id: projectId });
}
