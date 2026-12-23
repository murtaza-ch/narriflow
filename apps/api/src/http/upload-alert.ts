import { postToDiscord } from "@narriflow/services/operational-health";
import { withServiceEnvironment } from "@narriflow/services/runtime-environment";
import type { ApiWorkerBindings } from "../worker-bindings";
import { workerServiceEnvironment } from "../worker-services";

/** The routes a video upload calls: the Upload Session of the browser and of an MCP client, and the
 * public API's. The capture is a fixed word, so the message never carries an ID from the URL. */
const UPLOAD_ROUTE = /^(?:\/(?:api|mcp\/integrations\/[^/]+)\/upload-sessions\/(open|finalize|grants|status|discard)|\/api\/v1\/uploads(?:\/[^/]+(?:\/(grants|finalize))?)?)$/;

/** Posts one Discord message when an upload request ends in a server error. Without
 * `ALERT_WEBHOOK_URL` it does nothing. A planned drain is not a failure. */
export function alertUploadFailure(input: {
  request: Request;
  status: number;
  requestId: string | undefined;
  bindings: ApiWorkerBindings;
  waitUntil(work: Promise<unknown>): void;
}): void {
  const { request, status, requestId, bindings } = input;
  if (status < 500 || bindings.ADMISSION_STATE === "fenced" || bindings.ADMISSION_STATE === "closed") return;
  const route = UPLOAD_ROUTE.exec(new URL(request.url).pathname);
  if (!route) return;
  const url = typeof bindings.ALERT_WEBHOOK_URL === "string" ? bindings.ALERT_WEBHOOK_URL : undefined;
  if (!url) return;
  const step = route[1] ?? route[2] ?? (request.method === "POST" ? "open" : request.method === "DELETE" ? "discard" : "status");
  input.waitUntil(withServiceEnvironment(workerServiceEnvironment(bindings), () => postToDiscord(url,
    `🟠 Warning \`upload_request_failed\`: a video upload's "${step}" request answered ${status}. The upload may have been retried and finished. Request ${requestId ?? "unknown"}`)));
}
