/*
 * Sample text for the three automation demos. Nothing here is sent anywhere.
 * Every sequence follows the product as documented:
 * - Assistant: `content/docs/ai/tools.mdx`. Call `narriflow_list_workspaces` first and pass its `workspaceId`;
 *   `narriflow_submit_video` imports a link and returns an operation; `narriflow_get_operation` follows it;
 *   `narriflow_list_clips` lists a Project's clips ranked by virality.
 * - Autopilot: `app/(app)/autopilot/autopilot-panel.tsx` (rule card: name, "Active", feed URL, "Daily",
 *   "Recipe: …" chips) and `content/docs/recipes.mdx` (starter Recipe "Podcast to Shorts", Deliver
 *   "Ready to review"). Daily checks and three episodes a run are the documented defaults.
 * - API: `content/docs/api/quickstart.mdx` ("Submit a video link" cURL, `$BASE`, the `202` with
 *   `projectId` and `operation`) and `content/docs/api/callbacks.mdx` (`"callback": {"url"}` on
 *   `POST /projects`, `callback.eventId` in the response, the signed `operation.completed` event).
 */

export const IDS = {
  workspace: "ws_sample",
  project: "prj_ep113",
  operation: "op_5kd9q2",
  event: "5b1c3a52-9f0e-5d6a-8c1b-2e7d4f9a0b13",
  clips: ["clp_quit97", "clp_ship95", "clp_aud91"],
} as const;

export const NEXT_EPISODE = "Episode 113 · The second year";

/** The chat's earlier exchange, already on screen when the visitor arrives: a question about last week's clips. */
export const EARLIER_ASK = "Which clips from Episode 111 should I post first?";
export const EARLIER_REPLY = "These two. Best first:";

/** Its clips: the show's two hosts (`.scratch/landing-v6/footage/README.md`), sample scores and lengths. */
export const EARLIER_CLIPS = [
  { id: "ep111-a", video: "/landing/v6/studio-conversation-left.mp4", poster: "/landing/v6/studio-conversation-left.webp", alt: "The red-mic host mid-answer", score: 93, durationSec: 31 },
  { id: "ep111-b", video: "/landing/v6/studio-conversation-right.mp4", poster: "/landing/v6/studio-conversation-right.webp", alt: "The yellow-mic host listening", score: 87, durationSec: 44 },
] as const;

export const AUTOPILOT = {
  rule: "Podcast autopilot",
  feed: "feeds.example.com/podcast.xml",
  interval: "Daily",
  recipe: "Podcast to Shorts",
} as const;

/** What the visitor sees: the documented request, with a callback, the key read from the environment. */
export const API_REQUEST = `curl -X POST "$BASE/projects" \\
  -H "Authorization: Bearer $NARRIFLOW_API_KEY" \\
  -H "Idempotency-Key: episode-113:submit" \\
  -H "Content-Type: application/json" \\
  -d '{"url": "https://www.youtube.com/watch?v=VIDEO_ID",
       "callback": {"url": "https://you.example/narriflow"}}'`;

export const API_ACCEPTED = `{
  "projectId": "${IDS.project}",
  "operation": {
    "operationId": "${IDS.operation}",
    "statusUrl":
      "https://api.narriflow.example/api/v1/operations/${IDS.operation}"
  },
  "callback": {
    "eventId": "${IDS.event}"
  }
}`;

export const API_CALLBACK = `{
  "id": "${IDS.event}",
  "type": "operation.completed",
  "data": {
    "operationId": "${IDS.operation}",
    "kind": "intake",
    "state": "completed",
    "projectId": "${IDS.project}",
    "clipIds": ["${IDS.clips.join('", "')}"]
  }
}`;
