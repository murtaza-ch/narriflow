import { expect, test } from "bun:test";
import { failureName } from "./failure-names";

test("turns a failure's kind and code into words", () => {
  expect(failureName("execution:clip_selection_window", "executor_lease_expired")).toEqual({ stage: "Clip selection", cause: "Lease expired" });
  expect(failureName("workflow:link_import", "source_url_blocked")).toEqual({ stage: "Link import", cause: "Source URL blocked" });
  expect(failureName("workflow:upload_finalize", "ingest_unsupported_format")).toEqual({ stage: "Upload", cause: "Unsupported format" });
  expect(failureName("publish", "youtube_quota_exceeded")).toEqual({ stage: "Publishing", cause: "YouTube quota exceeded" });
  expect(failureName("render", "render_deadline_exceeded")).toEqual({ stage: "Render", cause: "Deadline exceeded" });
  expect(failureName("render", "MCP_CANCELLED")).toEqual({ stage: "Render", cause: "MCP cancelled" });
});

test("keeps an unnamed kind or code readable", () => {
  expect(failureName("execution:new_function", "unknown")).toEqual({ stage: "New function", cause: "Unknown cause" });
});
