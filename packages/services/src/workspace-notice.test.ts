import { afterEach, describe, expect, spyOn, test } from "bun:test";
import type { PrismaClient } from "@prisma/client";
import type { WorkspaceNotice } from "@narriflow/validators/api/progress";
import type { ExecutionDispatchReference } from "@narriflow/validators/execution";
import { type ProgressDeliveryPort, withProgressDelivery } from "./progress-delivery";
import { noticeJobWake, sendWorkspaceNotices, workspaceEventNotices } from "./workspace-notice";

const WORKSPACE = "10000000-0000-4000-8000-000000000001";
const PROJECT = "20000000-0000-4000-8000-000000000001";
const JOB = "30000000-0000-4000-8000-000000000001";

function port(sent: Array<{ workspaceId: string; notices: readonly WorkspaceNotice[] }>, fail = false): ProgressDeliveryPort {
  return {
    publish: async () => {}, revoke: async () => {}, resync: async () => {}, registerContinuations: async () => {},
    notify: async (workspaceId, notices) => { sent.push({ workspaceId, notices }); if (fail) throw new Error("throttled"); },
  };
}

const warn = spyOn(console, "warn").mockImplementation(() => {});
afterEach(() => warn.mockClear());

describe("Workspace notices", () => {
  test("send once per distinct notice, and a failure only logs", async () => {
    const sent: Array<{ workspaceId: string; notices: readonly WorkspaceNotice[] }> = [];
    const notice: WorkspaceNotice = { kind: "publishing", id: PROJECT };
    await withProgressDelivery(port(sent, true), () => sendWorkspaceNotices(WORKSPACE, [notice, notice]));
    expect(sent).toEqual([{ workspaceId: WORKSPACE, notices: [notice] }]);
    // Other suites in the same process may log too: find this one's line.
    const logged = warn.mock.calls.map((call) => JSON.parse(String(call[0]))).filter((line) => line.message === "workspace_notice_failed");
    expect(logged).toEqual([{ level: "warn", message: "workspace_notice_failed", workspaceId: WORKSPACE, kinds: ["publishing"] }]);
    // Outside a Worker there is no channel, and nothing to send.
    await sendWorkspaceNotices(WORKSPACE, [notice]);
  });

  test("Workspace Events name the publishing and finishing notices of their Project", () => {
    expect(workspaceEventNotices([
      { type: "social_post.proposed", subject: { projectId: PROJECT } },
      { type: "social_post.finished", subject: { projectId: PROJECT } },
      { type: "finishing.finished", subject: { projectId: PROJECT } },
      { type: "operation.finished", subject: { projectId: PROJECT } },
      { type: "grant.paused", subject: {} },
    ])).toEqual([{ kind: "publishing", id: PROJECT }, { kind: "publishing", id: PROJECT }, { kind: "finishing", id: PROJECT }]);
  });

  test("a job's state wake sends its notice; a lease wake or a deadline sends none", async () => {
    const reads: string[] = [];
    const database = {
      generatedMediaJob: { findUnique: async () => { reads.push("generated"); return { workspaceId: WORKSPACE, projectId: PROJECT }; } },
      outboundDelivery: { findUnique: async () => { reads.push("delivery"); return { workspaceId: WORKSPACE, targetKind: reads.length > 2 ? "webhook_event" : "webhook_test" }; } },
    } as unknown as PrismaClient;
    const record = (kind: "generated_media" | "outbound_delivery", wakeKind: string | null, deadlineKind: string | null = null) => ({
      reference: { subject: { kind, id: JOB } } as ExecutionDispatchReference, wakeKind, deadlineKind,
    });
    const sent: Array<{ workspaceId: string; notices: readonly WorkspaceNotice[] }> = [];
    await withProgressDelivery(port(sent), async () => {
      await noticeJobWake(database, record("generated_media", "generated_ready"));
      await noticeJobWake(database, record("outbound_delivery", "notification_delivered"));
      // A webhook event delivery is not a test.
      await noticeJobWake(database, record("outbound_delivery", "notification_terminal"));
      await noticeJobWake(database, record("generated_media", "generated_acquired", "lease"));
      await noticeJobWake(database, record("generated_media", null));
    });
    expect(reads).toEqual(["generated", "delivery", "delivery"]);
    expect(sent).toEqual([
      { workspaceId: WORKSPACE, notices: [{ kind: "generated_media", id: PROJECT }] },
      { workspaceId: WORKSPACE, notices: [{ kind: "webhook_test", id: JOB }] },
    ]);
  });

  test("a failed job read never fails the wake", async () => {
    const database = { generatedMediaJob: { findUnique: async () => { throw new Error("database busy"); } } } as unknown as PrismaClient;
    await noticeJobWake(database, { reference: { subject: { kind: "generated_media", id: JOB } } as ExecutionDispatchReference, wakeKind: "generated_failed", deadlineKind: null });
    expect(warn.mock.calls.some((call) => String(call[0]).includes("workspace_notice_failed"))).toBe(true);
  });
});
