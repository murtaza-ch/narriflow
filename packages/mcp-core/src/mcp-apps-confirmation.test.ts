import { bindServiceTestEnvironment } from "@narriflow/services/runtime-test-support";
import { describe, expect, test } from "bun:test";
import { ActionRefused, actionRefusal, createPublicationDecision, isPublicationDeclined } from "./mcp-apps/v2/publication-decision";

describe("MCP App publication decision", () => {
  test("an in-flight decision and successful scheduling prevent another decision", bindServiceTestEnvironment(async () => {
    const decision = createPublicationDecision();
    let release!: () => void;
    let calls = 0;
    const pending = decision.decide(true, async () => { calls++; await new Promise<void>((resolve) => { release = resolve; }); });
    expect(decision.canConfirm).toBe(false);
    expect(decision.canDecline).toBe(false);
    await decision.decide(false, async () => { calls++; });
    release();
    await pending;
    await decision.decide(true, async () => { calls++; });
    await decision.decide(false, async () => { calls++; });
    expect(calls).toBe(1);
    expect(decision.state).toBe("scheduled");
    expect(decision.canConfirm).toBe(false);
    expect(decision.canDecline).toBe(false);
  }));

  test("a declined intent is terminal; an unavailable decision remains retryable", bindServiceTestEnvironment(async () => {
    const declined = createPublicationDecision();
    await declined.decide(false, async () => {
      expect(isPublicationDeclined({ isError: true, structuredContent: { data: { error: "mcp_confirmation_declined" } } })).toBe(true);
    });
    expect(declined.state).toBe("declined");
    expect(declined.canDecline).toBe(false);
    expect(declined.canConfirm).toBe(false);
    const unavailable = createPublicationDecision();
    await expect(unavailable.decide(true, async () => { throw new Error("Unavailable"); })).rejects.toThrow("Unavailable");
    expect(unavailable.canConfirm).toBe(true);
    expect(unavailable.canDecline).toBe(true);
    expect(isPublicationDeclined({ isError: true, structuredContent: { data: { error: "mcp_confirmation_expired" } } })).toBe(false);
  }));

  test("a lost scheduling response prevents decline and retries the same accepted intent", bindServiceTestEnvironment(async () => {
    const decision = createPublicationDecision();
    await expect(decision.decide(true, async (markSchedulingAttempted) => {
      markSchedulingAttempted();
      throw new Error("Lost response");
    })).rejects.toThrow("Lost response");
    expect(decision.state).toBe("uncertain");
    expect(decision.canDecline).toBe(false);
    expect(decision.canConfirm).toBe(true);
    let declined = false;
    await decision.decide(false, async () => { declined = true; });
    expect(declined).toBe(false);
    await decision.decide(true, async () => {});
    expect(decision.state).toBe("scheduled");
    expect(decision.canConfirm).toBe(false);
  }));

  test("a refused post is never shown as maybe scheduled", bindServiceTestEnvironment(async () => {
    const failed = (data: object) => ({ isError: true, structuredContent: { data } });
    const refusal = actionRefusal(failed({ error: "publication_video_not_accepted", kind: "invalid", message: "Facebook Reels can't be longer than 90 seconds." }))!;
    expect(refusal).toBeInstanceOf(ActionRefused);
    // Checked before a post is written, so its "unavailable" kind settles the outcome too.
    expect(actionRefusal(failed({ error: "publication_media_preparation_failed", kind: "unavailable", message: "Prepare the selected video before submitting." }))).toBeInstanceOf(ActionRefused);
    // These leave the outcome open.
    for (const data of [{ error: "database_busy", kind: "unavailable", message: "Busy" }, { error: "x", kind: "rate_limited", message: "Wait" }, { error: "narriflow_tool_failed", message: "Failed" }])
      expect(actionRefusal(failed(data))).toBeNull();
    expect(actionRefusal({ structuredContent: { data: { kind: "invalid", message: "Fine" } } })).toBeNull();

    const decision = createPublicationDecision();
    const schedule = (error: Error) => decision.decide(true, async (markSchedulingAttempted) => { markSchedulingAttempted(); throw error; });
    await expect(schedule(refusal)).rejects.toThrow("90 seconds");
    expect([decision.state, decision.canDecline]).toEqual(["prepared", true]);
    // After a lost response a retry can be refused before it looks for that post, so it may still exist.
    await expect(schedule(new Error("Lost"))).rejects.toThrow("Lost");
    expect(decision.state).toBe("uncertain");
    await expect(schedule(refusal)).rejects.toThrow("90 seconds");
    expect([decision.state, decision.canDecline]).toEqual(["uncertain", false]);
  }));
});
