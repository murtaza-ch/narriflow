import { type ClipAspectRatio, type FinishingSettings, freezeFinishingSettings } from "@narriflow/validators";
import type { ActorScope } from "./actor-scope";
import { ExpectedDomainFailureError } from "./expected-domain-failure";
import { requirePlanFeature } from "./plan-features";
import { assertFinishingQueue } from "./publishing-queue.service";
import { workspaceService } from "./workspace.service";

/**
 * Accepts Finishing that an import started in Narriflow asks for (file upload,
 * manual RSS, or Configure on a link or Drive import). Every browser path calls
 * it once, on new acceptance only; a replay keeps what was accepted.
 *
 * A Review Round is what an Autopilot rule's standing grant sends, so the
 * browser can stop at review or propose to the queue. Finishing needs the plan
 * that includes it. Proposing needs the right to manage publishing and active,
 * publishable accounts whose platforms take one of the formats that will
 * actually be exported: the listed formats, or the import's own default.
 * Ingest credit and capacity admission, and the rechecks when Finishing runs,
 * are unchanged.
 */
export async function admitFirstPartyFinishing(
  scope: ActorScope,
  finishing: FinishingSettings,
  defaultAspectRatio: ClipAspectRatio,
): Promise<void> {
  if (finishing.delivery === "send_review_round") {
    throw new ExpectedDomainFailureError({
      code: "finishing_review_delivery_rule_only",
      kind: "invalid",
      message: "Review rounds are sent only by Autopilot rules. Imports started here end ready to review or propose to the queue.",
    });
  }
  const actor = await workspaceService.requireActor(scope.actorUserId, scope.workspaceId, "processing.consume");
  requirePlanFeature(actor.pricingTier, "campaign.operations");
  await assertFinishingQueue(scope, { ...finishing, aspectRatios: freezeFinishingSettings(finishing, defaultAspectRatio).aspectRatios });
}
