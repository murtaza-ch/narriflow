import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { buildGenerationContentPack, finishingSettingsSchema } from "@narriflow/validators";
import { ExpectedDomainFailureError } from "./expected-domain-failure";
import { admitFirstPartyFinishing } from "./first-party-finishing";
import { intakeContentPackData } from "./generation-finishing";
import { publishingQueue } from "./publishing-queue.service";
import { workspaceService } from "./workspace.service";

const ACTOR = { actorUserId: "00000000-0000-4000-8000-000000000001", workspaceId: "00000000-0000-4000-8000-0000000000aa" };
const ACCOUNT = "00000000-0000-4000-8000-0000000000c1";

type ActorContext = Awaited<ReturnType<typeof workspaceService.requireActor>>;
const member = (pricingTier: string, publishing = true) =>
  spyOn(workspaceService, "requireActor").mockImplementation(async (_user, _workspace, capability) => {
    if (capability === "publishing.manage" && !publishing) {
      throw new ExpectedDomainFailureError({ code: "workspace_access_denied", kind: "forbidden", message: "You do not have permission to perform this Workspace action" });
    }
    return { pricingTier } as ActorContext;
  });

const restores: Array<{ mockRestore(): void }> = [];
afterEach(() => {
  for (const spy of restores.splice(0)) spy.mockRestore();
});

describe("Finishing an import started in Narriflow", () => {
  test("a review round is refused before anything else: only Autopilot rules send them", async () => {
    const requireActor = member("pro");
    restores.push(requireActor);
    await expect(admitFirstPartyFinishing(ACTOR, finishingSettingsSchema.parse({ topClips: 2, delivery: "send_review_round" }), "9:16")).rejects.toMatchObject({
      code: "finishing_review_delivery_rule_only",
      kind: "invalid",
    });
    expect(requireActor).not.toHaveBeenCalled();
  });

  test("needs the plan that includes Finishing", async () => {
    restores.push(member("creator"));
    await expect(admitFirstPartyFinishing(ACTOR, finishingSettingsSchema.parse({ topClips: 2 }), "9:16")).rejects.toMatchObject({
      code: "plan_feature_required",
      kind: "payment_required",
      details: { feature: "campaign.operations" },
    });
  });

  test("stopping at review needs only the plan", async () => {
    restores.push(member("pro"));
    await admitFirstPartyFinishing(ACTOR, finishingSettingsSchema.parse({ topClips: 2 }), "9:16");
  });

  test("proposing to the queue needs the right to manage publishing", async () => {
    restores.push(member("pro", false));
    const accounts = spyOn(publishingQueue, "activeAccounts").mockResolvedValue([{ id: ACCOUNT, platform: "tiktok" }]);
    restores.push(accounts);
    await expect(
      admitFirstPartyFinishing(ACTOR, finishingSettingsSchema.parse({ topClips: 2, delivery: "propose_to_queue", queueAccountIds: [ACCOUNT] }), "9:16"),
    ).rejects.toMatchObject({ code: "workspace_access_denied", kind: "forbidden" });
    expect(accounts).not.toHaveBeenCalled();
  });

  test("checks the formats that will be exported: the import's own format when the Recipe names none", async () => {
    restores.push(member("pro"));
    // TikTok takes vertical video only.
    restores.push(spyOn(publishingQueue, "activeAccounts").mockResolvedValue([{ id: ACCOUNT, platform: "tiktok" }]));
    const queueing = finishingSettingsSchema.parse({ topClips: 2, delivery: "propose_to_queue", queueAccountIds: [ACCOUNT] });
    await admitFirstPartyFinishing(ACTOR, queueing, "9:16");
    await expect(admitFirstPartyFinishing(ACTOR, queueing, "16:9")).rejects.toMatchObject({ code: "finishing_queue_format_unsupported" });
  });
});

describe("the verified hand-off", () => {
  test("every accepted intake writes its pack, Finishing and Recipe together, and no Finishing without it", () => {
    const finishing = finishingSettingsSchema.parse({ topClips: 3, copyPlatforms: ["tiktok"] });
    const contentPack = buildGenerationContentPack({ clipCountTarget: 7 });
    const recipe = { id: "00000000-0000-4000-8000-0000000000c1", revision: 2 };
    const written = intakeContentPackData({ contentPack, finishing, recipe });
    expect(written).toMatchObject({ clipCountTarget: 7, finishing, recipe });
    // Every pack field reaches the row: nothing of the pack is dropped on the way.
    for (const [field, value] of Object.entries(contentPack)) expect(written).toHaveProperty(field, value);
    expect(intakeContentPackData({ contentPack, finishing: null })).not.toHaveProperty("finishing");
    expect(intakeContentPackData({ contentPack })).not.toHaveProperty("finishing");
  });
});
