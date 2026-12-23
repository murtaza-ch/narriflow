import { describe, expect, test } from "bun:test";
import type { RenderGroupStatus } from "@prisma/client";
import {
  deriveRenderGroupSettlement,
  deriveRenderParentSettlement,
  partitionRenderGroups,
  renderGroupChargeTransition,
  renderGroupConfigurationFromIdentity,
  renderGroupExportIdentity,
  renderGroupFunctionName,
  renderGroupExecutionInputHash,
  renderGroupOwnsMember,
  type RenderGroupMemberOutcome,
  type SettlingRenderGroup,
} from "./render-group-contract";

const now = new Date("2026-10-29T12:00:00.000Z");
test("render dispatch binds canonical frozen configuration and membership regardless of list order", async () => {
  const configuration = { clipId: "clip", exportId: null, editorRevision: 3, resolution: "1080p", watermark: true };
  const input = { parentInputHash: "a".repeat(64), workflowRunId: "run", groupId: "group", workSetGeneration: "work-set",
    exportIdentity: renderGroupExportIdentity(configuration), memberIds: ["b", "a"], configuration };
  const hash = await renderGroupExecutionInputHash(input);
  // Independently calculated from compact JSON with Python hashlib.sha256.
  expect(hash).toBe("03954e376ccdd312fe27be4afe1b938027e4fba5f275fb625c04c8d6f0cff851");
  expect(await renderGroupExecutionInputHash({ ...input, memberIds: ["a", "b"] })).toBe(hash);
  expect(await renderGroupExecutionInputHash({ ...input, configuration: { ...configuration, watermark: false } })).not.toBe(hash);
  expect(await renderGroupExecutionInputHash({ ...input, memberIds: ["a"] })).not.toBe(hash);
});
/** Values recorded before the Editor Package was added. Work already admitted is addressed by them, so they never change. */
test.each([
  [{ clipId: "clip", exportId: null, editorRevision: 7, resolution: "1080p", watermark: true }, '["automatic",null,7,"1080p",true]', "d42bfed1b84d60de2dba3cfd85c5b602f8f76114af6726ea398205147c04f348"],
  [{ clipId: "clip", exportId: "export-a", editorRevision: 7, resolution: "720p", watermark: false }, '["export","export-a",7,"720p",false]', "2c49b2fef4ce74623709d98ba9f52476ca4d2a82bf8d92c6d5914e0e23d3d3b5"],
  [{ clipId: "clip", exportId: "export-a", editorRevision: 7, resolution: "4k", watermark: false, aspectRatio: "ratio_9_16" }, '["export","export-a",7,"4k",false,"ratio_9_16"]', "cfa3e9ff6e6b57e3b88f9d3011ee0f4c7b1f17409c8e8756571253113e0e04ea"],
])("an ordinary group's identity and dispatch hash are pinned: %j", async (configuration, identity, hash) => {
  expect(renderGroupExportIdentity(configuration)).toBe(identity);
  expect(renderGroupConfigurationFromIdentity("clip", identity)).toEqual(configuration);
  expect(await renderGroupExecutionInputHash({ parentInputHash: "a".repeat(64), workflowRunId: "run", groupId: "group", workSetGeneration: "work-set",
    exportIdentity: identity, memberIds: ["a"], configuration })).toBe(hash);
});
const unstarted = { startedAt: null, finishedAt: null, charged: false };
const started = { startedAt: now, finishedAt: null, charged: true };
const member = (id: string, status: RenderGroupMemberOutcome["status"],
  failureDisposition: RenderGroupMemberOutcome["failureDisposition"] = null): RenderGroupMemberOutcome =>
  ({ clipRenderId: id, status, failureDisposition });
const settle = (members: RenderGroupMemberOutcome[], chargedAttemptCount = 1) =>
  deriveRenderGroupSettlement({ members, chargedAttemptCount, databaseNow: now });

const attempt = { workflowRunId: "run", workSetGeneration: "generation", groupId: "group", token: "token", owner: "replica-a" };
function ownership() {
  return {
    attempt,
    parent: { workflowRunId: "run", stage: "clip_rendering", status: "running", workSetGeneration: "generation" },
    group: { ...attempt, status: "running" as RenderGroupStatus, attemptToken: "token", leaseOwner: "replica-a", leaseExpiresAt: new Date(now.getTime() + 1) },
    clipRenderId: "variant",
    member: { ...attempt, clipRenderId: "variant", invalidatedAt: null as Date | null },
    databaseNow: now,
  };
}

function terminal(overrides: Partial<SettlingRenderGroup> = {}): SettlingRenderGroup {
  return { requested: 1, succeeded: 1, failed: 0, superseded: 0, status: "completed", leaseExpiresAt: null, nextAttemptAt: null, ...overrides };
}
function parent(groups: SettlingRenderGroup[], requestedCount = groups.reduce((n, g) => n + g.requested, 0)) {
  return deriveRenderParentSettlement({ frozen: true, requestedCount, groups, databaseNow: now });
}

describe("Render Group identity and fencing", () => {
  test("a durable waiting parent remains unleased while a live child owns its members", () => {
    const input = ownership();
    input.parent.status = "waiting";
    expect(renderGroupOwnsMember(input)).toBe(true);
  });
  test("aspects share configuration identity, while frozen revisions and exports stay separate", () => {
    const config = { clipId: "clip", exportId: "export-a", editorRevision: 7, resolution: "1080p", watermark: false };
    const identity = renderGroupExportIdentity(config);
    expect(renderGroupExportIdentity({ ...config })).toBe(identity);
    for (const changed of [
      { ...config, exportId: "export-b" }, { ...config, exportId: null },
      { ...config, editorRevision: 8 }, { ...config, resolution: "720p" }, { ...config, watermark: true },
    ]) expect(renderGroupExportIdentity(changed)).not.toBe(identity);
  });

  test("a 4K export is one group per aspect ratio, each naming its own; 720p and 1080p identities are unchanged", () => {
    const row = (id: string, aspectRatio: string, resolution: string, exportId: string | null = "export-a") => ({ id, clipId: "clip", aspectRatio, resolution, editorRevision: 7,
      clip: { editorRevision: 9 }, exportVariant: exportId ? { exportId, watermark: false, export: { kind: "video" as const } } : null });
    const sealed = (rows: ReturnType<typeof row>[]) => partitionRenderGroups(rows, true).map(group => [renderGroupExportIdentity(group.configuration), group.variantIds]);
    expect(sealed([row("a", "ratio_9_16", "1080p"), row("b", "ratio_1_1", "1080p"), row("c", "ratio_9_16", "1080p", null)])).toEqual([
      ['["export","export-a",7,"1080p",false]', ["a", "b"]], ['["automatic",null,7,"1080p",true]', ["c"]]]);
    expect(sealed([row("a", "ratio_9_16", "4k"), row("b", "ratio_1_1", "4k")])).toEqual([
      ['["export","export-a",7,"4k",false,"ratio_9_16"]', ["a"]], ['["export","export-a",7,"4k",false,"ratio_1_1"]', ["b"]]]);
  });

  test("a replay rebuilds the sealed configuration, and refuses an identity whose shape does not fit its resolution", () => {
    const sharp = { clipId: "clip", exportId: "export-a", editorRevision: 7, resolution: "4k", watermark: false, aspectRatio: "ratio_9_16" };
    const full = { clipId: "clip", exportId: null, editorRevision: 7, resolution: "1080p", watermark: true };
    for (const configuration of [sharp, full])
      expect(renderGroupConfigurationFromIdentity("clip", renderGroupExportIdentity(configuration))).toEqual(configuration);
    for (const identity of ['["export","export-a",7,"4k",false]', '["export","export-a",7,"1080p",false,"ratio_9_16"]', '["export","export-a",7,"4k",false,""]', '["export",null,7,"1080p",false]', '"text"'])
      expect(() => renderGroupConfigurationFromIdentity("clip", identity)).toThrow("render_group_configuration_invalid");
  });

  test("an Editor Package is a group of its own: one unmarked 1080p export, rebuilt from its identity", () => {
    const config = { clipId: "clip", exportId: "export-a", editorRevision: 7, resolution: "1080p", watermark: false, deliverable: "editor_package" as const };
    const identity = renderGroupExportIdentity(config);
    expect(identity).toBe('["editor_package","export-a",7,"1080p",false]');
    expect(renderGroupConfigurationFromIdentity("clip", identity)).toEqual(config);
    expect(renderGroupFunctionName(config)).toBe("editor_package");
    expect(renderGroupFunctionName({ ...config, deliverable: undefined })).toBe("render_group");
    for (const changed of [{ exportId: null }, { resolution: "720p" }, { resolution: "4k", aspectRatio: "ratio_9_16" }, { watermark: true }])
      expect(() => renderGroupExportIdentity({ ...config, ...changed })).toThrow("render_group_configuration_invalid");
    expect(() => renderGroupConfigurationFromIdentity("clip", '["editor_package",null,7,"1080p",false]')).toThrow("render_group_configuration_invalid");
    const row = { id: "a", clipId: "clip", aspectRatio: "ratio_9_16", resolution: "1080p", editorRevision: 7, clip: { editorRevision: 9 },
      exportVariant: { exportId: "export-a", watermark: false, export: { kind: "editor_package" as const } } };
    expect(partitionRenderGroups([row], true)).toEqual([{ configuration: config, variantIds: ["a"] }]);
  });

  test("the dispatch hash tells two aspect ratios of one 4K export apart", async () => {
    const hash = (aspectRatio: string) => {
      const configuration = { clipId: "clip", exportId: "export-a", editorRevision: 7, resolution: "4k", watermark: false, aspectRatio };
      return renderGroupExecutionInputHash({ parentInputHash: "a".repeat(64), workflowRunId: "run", groupId: "group", workSetGeneration: "work-set",
        exportIdentity: renderGroupExportIdentity(configuration), memberIds: ["a"], configuration });
    };
    expect(await hash("ratio_9_16")).not.toBe(await hash("ratio_1_1"));
  });

  test("coordinator reclaim leaves the same generation and healthy child valid", () => {
    const input = ownership();
    expect(renderGroupOwnsMember(input)).toBe(true);
    // The coordinator may be queued between claims. Its lease/attempt is not
    // in this contract, so reclaim cannot revoke this child.
    input.parent.status = "queued";
    expect(renderGroupOwnsMember(input)).toBe(true);
  });

  test.each(["token", "owner", "generation", "member", "cancelled", "expired", "wrong_run", "group", "stage", "wrong_variant"])("refuses invalid %s ownership", (change) => {
    const input = ownership();
    if (change === "token") input.attempt = { ...attempt, token: "stale" };
    if (change === "owner") input.attempt = { ...attempt, owner: "replica-b" };
    if (change === "generation") input.parent.workSetGeneration = "superseding-generation";
    if (change === "member") input.member.invalidatedAt = now;
    if (change === "cancelled") input.parent.status = "cancelled";
    if (change === "expired") input.group.leaseExpiresAt = now;
    if (change === "wrong_run") input.member.workflowRunId = "other-run";
    if (change === "group") input.group.groupId = "other-group";
    if (change === "stage") input.parent.stage = "dubbing";
    if (change === "wrong_variant") input.member.clipRenderId = "other-variant";
    expect(renderGroupOwnsMember(input)).toBe(false);
  });
});

describe("Render Group charged starts", () => {
  test("claim and spawn rejection before execution consume no budget", () => {
    expect(renderGroupChargeTransition(0, unstarted, "release")).toEqual({ charged: false, delta: 0, chargedAttemptCount: 0 });
    expect(renderGroupChargeTransition(0, unstarted, "expire").chargedAttemptCount).toBe(0);
  });
  test("a durable start charges once and crash recovery retains that charge", () => {
    expect(renderGroupChargeTransition(0, unstarted, "start")).toEqual({ charged: true, delta: 1, chargedAttemptCount: 1 });
    expect(renderGroupChargeTransition(1, started, "start").delta).toBe(0);
    expect(renderGroupChargeTransition(1, started, "expire").chargedAttemptCount).toBe(1);
  });
  test("graceful shutdown retains a started token's charge through replay", () => {
    expect(renderGroupChargeTransition(1, started, "release")).toEqual({ charged: true, delta: 0, chargedAttemptCount: 1 });
    const released = { ...started, finishedAt: now };
    expect(renderGroupChargeTransition(1, released, "release").delta).toBe(0);
    expect(renderGroupChargeTransition(1, released, "start").delta).toBe(0);
  });
  test("an exhausted group cannot start a fourth charged attempt", () => {
    expect(() => renderGroupChargeTransition(3, unstarted, "start")).toThrow();
    expect(() => renderGroupChargeTransition(0, started, "release")).toThrow();
  });
});

describe("Render Group outcomes and retries", () => {
  const mixed = [member("done", "completed"), member("bad", "failed", "permanent"),
    member("transient", "failed", "retryable"), member("interrupted", "rendering"), member("old", "superseded")];
  test.each([1, 2])("preserves successful/permanent siblings through charged attempt %i", (count) => {
    const outcome = settle(mixed, count);
    expect(outcome).toEqual({ status: "queued", requested: 5, succeeded: 1, failed: 1, superseded: 1,
      retryVariantIds: ["transient", "interrupted"], nextAttemptAt: new Date(now.getTime() + count * 30_000) });
  });
  test("third charged attempt exhausts only this group's unsettled members", () => {
    expect(settle(mixed, 3)).toEqual({ status: "partial", requested: 5, succeeded: 1, failed: 3, superseded: 1, retryVariantIds: [], nextAttemptAt: null });
    expect(settle([member("healthy-other-group", "completed")], 1).status).toBe("completed");
  });
  test("pre-start release is immediately due unless shutdown drain defers it", () => {
    expect(settle([member("pending", "pending")], 0).nextAttemptAt).toEqual(now);
    const releaseNotBefore = new Date(now.getTime() + 45_000);
    expect(deriveRenderGroupSettlement({ members: [member("pending", "pending")], chargedAttemptCount: 0, databaseNow: now, releaseNotBefore }).nextAttemptAt).toEqual(releaseNotBefore);
  });
  test("content failures settle immediately; all superseded work stays distinct", () => {
    expect(settle([member("bad", "failed", "permanent")]).status).toBe("failed");
    expect(settle([member("old", "superseded")]).status).toBe("superseded");
    expect(settle([member("done", "completed"), member("old", "superseded")]).status).toBe("completed");
  });
  test("rejects duplicate/empty membership and invalid budgets", () => {
    expect(() => settle([])).toThrow();
    expect(() => settle([member("a", "completed"), member("a", "pending")])).toThrow();
    expect(() => settle(mixed, -1)).toThrow();
  });
});

describe("Render parent settlement", () => {
  test("all groups settle once, with one parent notification decision", () => {
    expect(parent([terminal(), terminal({ status: "failed", succeeded: 0, failed: 1 })])).toEqual({ eligible: true, status: "partial", notify: true, requested: 2, succeeded: 1, failed: 1, superseded: 0 });
    expect(parent([terminal({ status: "superseded", succeeded: 0, superseded: 1 })])).toEqual({ eligible: true, status: "completed", notify: false, requested: 1, succeeded: 0, failed: 0, superseded: 1 });
    expect(parent([terminal({ status: "failed", succeeded: 0, failed: 1 })])).toMatchObject({ eligible: true, status: "failed", notify: true });
  });
  test("membership must be frozen and fully partitioned before settlement", () => {
    expect(deriveRenderParentSettlement({ frozen: false, requestedCount: 0, groups: [], databaseNow: now })).toEqual({ eligible: false, reason: "not_frozen" });
    expect(parent([terminal()], 2)).toEqual({ eligible: false, reason: "membership_incomplete" });
    expect(parent([terminal({ succeeded: 0 })])).toEqual({ eligible: false, reason: "membership_incomplete" });
    expect(parent([terminal({ status: "failed" })])).toEqual({ eligible: false, reason: "membership_incomplete" });
    expect(parent([], 0)).toMatchObject({ eligible: true, status: "completed", notify: false });
  });
  test("a healthy child lease blocks coordinator settlement", () => {
    expect(parent([terminal({ leaseExpiresAt: new Date(now.getTime() + 1) })])).toEqual({ eligible: false, reason: "live_lease" });
  });
  test.each([-1, 60_000])("a retry due at offset %i must settle before the parent", (offset) => {
    expect(parent([terminal({ status: "queued", nextAttemptAt: new Date(now.getTime() + offset) })])).toEqual({ eligible: false, reason: "retry_scheduled" });
  });
  test("expired child ownership still needs reaping rather than implicit parent completion", () => {
    expect(parent([terminal({ status: "running", leaseExpiresAt: now })])).toEqual({ eligible: false, reason: "unsettled_groups" });
  });
});

test("uncharged failures back off exponentially without spending a charged attempt", () => {
  const databaseNow = new Date("2026-11-04T00:00:00Z");
  const members = [{ clipRenderId: "a", status: "pending" as const, failureDisposition: null }];
  const delay = (unchargedAttemptCount: number, chargedAttemptCount = 0) =>
    deriveRenderGroupSettlement({ members, chargedAttemptCount, databaseNow, unchargedAttemptCount }).nextAttemptAt!.getTime() - databaseNow.getTime();
  expect([1, 2, 3].map(count => delay(count))).toEqual([5_000, 10_000, 20_000]);
  expect(delay(0)).toBe(0);
  expect(delay(1, 1)).toBe(30_000);
});
