import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import type { BrandTemplateSummary, PricingTier } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { UpgradeProvider } from "../../_components/upgrade";
import { BrandPanel, BrandTemplatePicker, type BrandTemplatePickerProps, type UploadBrandProfile } from "./brand-template-picker";

const BRAND: UploadBrandProfile = {
  id: "00000000-0000-4000-8000-0000000000b1",
  name: "Nightly",
  defaultTemplateId: null,
  templates: [],
  identity: { primaryColor: "#111111", secondaryColor: "#eeeeee", accentColor: null },
};

function render(tier: PricingTier, profiles: UploadBrandProfile[] = [], panel = true, extra: Partial<BrandTemplatePickerProps> = {}) {
  const props = {
    builtIns: [] as BrandTemplateSummary[],
    mine: [],
    profiles,
    profileValue: profiles[0]?.id ?? null,
    value: null,
    onProfileChange: () => {},
    onChange: () => {},
    noBrandTemplateId: null,
    ...extra,
  };
  return renderToStaticMarkup(
    <ChakraProvider value={system}>
      <UpgradeProvider currentTier={tier} billingMode="checkout" canManageBilling>
        {panel ? <BrandPanel {...props} onClose={() => {}} /> : <BrandTemplatePicker {...props} />}
      </UpgradeProvider>
    </ChakraProvider>,
  );
}

describe("BrandTemplatePicker", () => {
  test("a plan without Brand Profiles explains the empty list and offers the upgrade", () => {
    const markup = render("free");
    expect(markup).toContain("Brand Profiles need the Creator plan.");
    expect(markup).toContain("Upgrade");
  });

  test("a plan with Brand Profiles shows no upgrade notice and offers a new brand", () => {
    const markup = render("creator");
    expect(markup).not.toContain("need the");
    expect(markup).toContain("New brand");
  });

  test("with no brands yet, New brand opens the New brand dialog", () => {
    expect(render("creator")).toContain('href="/brand-kit?new=1"');
  });

  test("a brand with a logo and no default look shows its logo, not a placeholder", () => {
    const markup = render("creator", [{ ...BRAND, name: "Acme", logoUrl: "https://assets.test/acme.png" }]);
    expect(markup).toContain('src="https://assets.test/acme.png"');
    expect(markup).toContain('alt="Acme logo"');
  });

  test("the panel offers no brand, each brand, and the looks", () => {
    const markup = render("creator", [BRAND]);
    expect(markup).toContain("No brand");
    expect(markup).toContain("Nightly");
    expect(markup).toContain("Default");
  });

  test("the tile shows the chosen brand and its colors", () => {
    const markup = render("creator", [BRAND], false);
    expect(markup).toContain("Nightly");
    expect(markup).toContain("Standard captions");
  });

  test("no brand on the default look names the look intake will apply, without choosing it", () => {
    const karaoke = { id: "00000000-0000-4000-8000-00000000aa01", name: "Karaoke", captionPreset: "karaoke" } as BrandTemplateSummary;
    const markup = render("free", [], false, { builtIns: [karaoke], value: null, noBrandTemplateId: karaoke.id });
    expect(markup).toContain("Karaoke look");
  });
});
