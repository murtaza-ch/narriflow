import { describe, expect, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import type { PricingTier } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";
import { UpgradeProvider } from "../../_components/upgrade";
import { BrandTemplatePicker } from "./brand-template-picker";

type Profile = { id: string; name: string; defaultTemplateId: string | null; templates: []; logoUrl?: string | null; identity?: { primaryColor: string; secondaryColor: string; accentColor: string | null } };

function render(tier: PricingTier, profiles: Profile[] = [], profileValue: string | null = null) {
  return renderToStaticMarkup(
    <ChakraProvider value={system}>
      <UpgradeProvider currentTier={tier} billingMode="checkout" canManageBilling>
        <BrandTemplatePicker builtIns={[]} mine={[]} value={null} onChange={() => {}} profiles={profiles} profileValue={profileValue} />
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

  test("a brand with a logo and no default style shows its logo, not a placeholder", () => {
    const acme = { id: "p1", name: "Acme", defaultTemplateId: null, templates: [] as [], logoUrl: "https://assets.test/acme.png", identity: { primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: null } };
    const markup = render("creator", [acme], "p1");
    expect(markup).toContain('src="https://assets.test/acme.png"');
    expect(markup).toContain('alt="Acme logo"');
  });

  test("a plan with Brand Profiles shows no upgrade notice", () => {
    expect(render("creator")).not.toContain("need the");
  });

  test("with no brands yet, Create a Brand Profile opens the New brand dialog", () => {
    expect(render("creator")).toContain('href="/brand-kit?new=1"');
  });
});
