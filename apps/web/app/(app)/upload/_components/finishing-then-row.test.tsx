import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { finishingSettingsSchema } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import type { ImportFinishing } from "../_lib/upload-recipe-form";
import { FinishingThenRow } from "./finishing-then-row";

const finishing = finishingSettingsSchema.parse({ topClips: 3, copyPlatforms: ["tiktok"], delivery: "ready_to_review" });

function render(plan: ImportFinishing, blockedReason: string | null = null) {
  return renderToStaticMarkup(
    <ChakraProvider value={system}>
      <FinishingThenRow plan={plan} mode="clip" onSkippedChange={() => {}} blockedReason={blockedReason} />
    </ChakraProvider>,
  );
}

describe("the Then row", () => {
  test("says what happens after the clips are ready, with a switch to skip it", () => {
    const markup = render({ kind: "runs", finishing, skipped: false, reviewRoundsOnlyInAutopilot: false });
    expect(markup).toContain("Finish top 3 for review");
    expect(markup).toContain("1080p export · copy for TikTok");
    expect(markup).toContain("Run this recipe&#x27;s finishing for this import");
    expect(markup).not.toContain("Skipped for this import");
  });

  test("a skipped import says so", () => {
    expect(render({ kind: "runs", finishing, skipped: true, reviewRoundsOnlyInAutopilot: false })).toContain("Skipped for this import.");
  });

  test("a recipe that sends review rounds says they come only from Autopilot", () => {
    expect(render({ kind: "runs", finishing, skipped: false, reviewRoundsOnlyInAutopilot: true })).toContain("sends review rounds only from Autopilot");
  });

  test("someone who can't run it is told why, without a switch", () => {
    const markup = render({ kind: "runs", finishing, skipped: false, reviewRoundsOnlyInAutopilot: false }, "Only the person who started this import can run its finishing.");
    expect(markup).toContain("Only the person who started this import can run its finishing.");
    expect(markup).not.toContain("Run this recipe&#x27;s finishing for this import");
  });

  test("below Pro it shows the upgrade line; with no Finishing there is no row", () => {
    expect(render({ kind: "upgrade" })).toContain("This recipe finishes its clips on the Pro plan.");
    expect(render({ kind: "none" })).not.toContain("Finish top");
    expect(render({ kind: "none" })).not.toContain("Pro plan");
  });
});
