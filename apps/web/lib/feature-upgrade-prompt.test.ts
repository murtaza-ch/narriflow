import { describe, expect, test } from "bun:test";
import { featureUpgradePrompt } from "./feature-upgrade-prompt";

describe("featureUpgradePrompt", () => {
  test("names the cheapest plan with the first missing feature", () => {
    const prompt = featureUpgradePrompt("free", ["campaign.operations", "export.bundles"], "Upgrade");
    expect(prompt?.tier).toBe("pro");
    expect(prompt?.headline).toBe("Upgrade");
    expect(prompt?.highlight).toBeTruthy();
  });

  test("is null once the plan has every feature", () => {
    expect(featureUpgradePrompt("pro", ["campaign.operations", "export.bundles"], "Upgrade")).toBeNull();
  });

  test("skips features the plan already has", () => {
    expect(featureUpgradePrompt("creator", ["publishing.assistedCopy", "publishing.customThumbnails"], "Upgrade")?.tier).toBe("pro");
  });
});
