import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { planLimits } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("./studio-shell", () => ({ useStudio: () => ({}) }));

const { ResolutionChoices } = await import("./studio-export-menu");
const {
  generatedImagesExhaustedCopy,
  generatedImagesUpgradePrompt,
  resolutionAction,
  studioUpgradePrompts,
} = await import("./studio-upgrade");

describe("Studio upgrade prompts", () => {
  test("Free sees Creator locks for every plan-gated tool", () => {
    const prompts = studioUpgradePrompts("free", { requiredTier: "creator" });
    for (const key of ["export1080p", "watermark", "motionGraphics", "transitions", "scenes", "censoring"] as const) {
      expect(prompts[key]?.tier).toBe("creator");
      expect(prompts[key]?.highlight).toBeTruthy();
    }
  });

  test("Pro and above have nothing locked", () => {
    const prompts = studioUpgradePrompts("pro", null);
    expect(prompts).toEqual({
      export1080p: null,
      export4k: null,
      watermark: null,
      motionGraphics: null,
      transitions: null,
      autoZoom: null,
      scenes: null,
      censoring: null,
      uploads: null,
    });
  });

  test("uploads follow the upload entitlement the server reports, and none means nothing is locked", () => {
    const locked = studioUpgradePrompts("creator", null, { requiredTier: "pro" }).uploads;
    expect(locked?.tier).toBe("pro");
    expect(locked?.headline).toBe("Upgrade to add your own uploads");
    // The catalog's Asset library line, so the prompt names storage and fonts, never an audio file count.
    expect(locked?.highlight).toBe("Asset library: 100 GB and 3 custom fonts");
    expect(studioUpgradePrompts("pro", null, { requiredTier: "business" }).uploads?.highlight).toBe("Asset library: 250 GB and 20 custom fonts");
    expect(studioUpgradePrompts("pro", null, null).uploads).toBeNull();
    expect(studioUpgradePrompts("creator", null).uploads).toBeNull();
  });

  test("Free is asked to upgrade to use motion graphics", () => {
    expect(studioUpgradePrompts("free", null).motionGraphics?.headline).toBe("Upgrade to use motion graphics");
  });

  test("Free is asked to upgrade to add transitions, and Creator already has them", () => {
    expect(studioUpgradePrompts("free", null).transitions?.headline).toBe("Upgrade to add transitions");
    expect(studioUpgradePrompts("free", null).transitions?.tier).toBe("creator");
    expect(studioUpgradePrompts("creator", null).transitions).toBeNull();
  });

  test("Creator is asked to upgrade to Pro for Auto zoom, and Pro already has it", () => {
    expect(studioUpgradePrompts("creator", null).autoZoom).toMatchObject({ tier: "pro", headline: "Upgrade to use Auto zoom" });
    expect(studioUpgradePrompts("free", null).autoZoom?.tier).toBe("pro");
    expect(studioUpgradePrompts("pro", null).autoZoom).toBeNull();
  });

  test("scenes follow the brand scope requirement, and none means no lock", () => {
    expect(studioUpgradePrompts("creator", { requiredTier: "pro" }).scenes?.tier).toBe("pro");
    expect(studioUpgradePrompts("free", { requiredTier: null }).scenes).toBeNull();
  });

  test("AI image upgrades need room for the next image and end at the top tier", () => {
    // Free's sample is lifetime, so only a monthly allowance is a candidate.
    expect(generatedImagesUpgradePrompt("free", 1)?.tier).toBe("creator");
    expect(generatedImagesUpgradePrompt("creator", 10)?.tier).toBe("pro");
    expect(generatedImagesUpgradePrompt("business", 60)).toBeNull();
  });

  test("AI image upgrades use actual usage after a downgrade", () => {
    // Creator after 30 images on Pro: Pro's 30 are spent, so the offer must be Business.
    const prompt = generatedImagesUpgradePrompt("creator", 30);
    expect(prompt?.tier).toBe("business");
    expect(planLimits("business").generatedImages.count).toBeGreaterThan(30);
    expect(generatedImagesUpgradePrompt("pro", 60)).toBeNull();
    expect(generatedImagesUpgradePrompt("creator", 60)).toBeNull();
  });

  test("Free's exhausted sample is lifetime; a paid month renews", () => {
    const prompt = generatedImagesUpgradePrompt("free", 1);
    const lifetime = generatedImagesExhaustedCopy({ period: "lifetime", renewsAt: null }, prompt);
    expect(lifetime.message).toContain("sample");
    expect(lifetime.message).not.toContain("period");
    expect(lifetime.upgrade).toBe(true);
    const monthly = generatedImagesExhaustedCopy({ period: "month", renewsAt: "2026-11-01T00:00:00.000Z" }, null);
    expect(monthly.message).toContain("renew on Nov 1");
    expect(monthly.upgrade).toBe(false);
  });
});

describe("Resolution choices", () => {
  const free = { can1080pExport: false, canExport4k: false };
  const pro = { can1080pExport: true, canExport4k: true };
  const choices = (props: Partial<Parameters<typeof ResolutionChoices>[0]>) =>
    renderToStaticMarkup(
      <ChakraProvider value={system}>
        <ResolutionChoices plan={pro} refusal4k={null} prompts={studioUpgradePrompts("pro", null)} resolution="1080p" onSelect={() => undefined} onUpgrade={() => undefined} {...props} />
      </ChakraProvider>,
    );

  test("a locked choice never selects, and a 4K the clip can't have never sells an upgrade", () => {
    expect(resolutionAction("720p", free, null)).toBe("select");
    expect(resolutionAction("1080p", free, null)).toBe("upgrade");
    expect(resolutionAction("4k", free, null)).toBe("upgrade");
    expect(resolutionAction("4k", { ...free, can1080pExport: true }, null)).toBe("upgrade");
    expect(resolutionAction("4k", free, "source_resolution")).toBe("unavailable");
    expect(resolutionAction("1080p", pro, "source_resolution")).toBe("select");
    expect(resolutionAction("4k", pro, "clip_length")).toBe("unavailable");
    expect(resolutionAction("4k", pro, null)).toBe("select");
  });

  test("locked choices stay visible with a gem and the required plan", () => {
    const markup = choices({ plan: free, prompts: studioUpgradePrompts("free", null), resolution: "720p" });
    expect(markup).toContain("1080p");
    expect(markup).toContain("needs Creator");
    expect(markup).toContain("needs Pro");
    expect(markup.match(/aria-haspopup="dialog"/g)).toHaveLength(2);
  });

  test("entitled choices show no lock", () => {
    const markup = choices({ resolution: "4k" });
    expect(markup).not.toContain("needs");
    expect(markup).not.toContain("aria-disabled");
  });

  test("an unavailable 4K is disabled, not locked, and names its reason", () => {
    for (const [refusal, reason] of [["source_resolution", "4K needs a source video in 4K."], ["clip_length", "4K works for clips up to 90 seconds."]] as const) {
      const markup = choices({ plan: free, prompts: studioUpgradePrompts("free", null), resolution: "720p", refusal4k: refusal });
      expect(markup).toContain('aria-disabled="true"');
      expect(markup).toContain(reason);
      const id = /aria-describedby="([^"]+)"/.exec(markup)?.[1];
      expect(id && markup.includes(`id="${id}"`)).toBe(true);
      expect(markup).not.toContain("needs Pro");
    }
  });
});
