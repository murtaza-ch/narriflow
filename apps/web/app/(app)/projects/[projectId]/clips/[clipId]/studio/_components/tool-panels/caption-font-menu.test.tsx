import { describe, expect, test } from "bun:test";
import { ChakraProvider, defaultSystem } from "@chakra-ui/react";
import { renderToStaticMarkup } from "react-dom/server";
import { captionFontFace } from "@narriflow/validators";
import { BrandFontsProvider, type BrandFontChoice } from "@/app/(app)/brand-kit/_components/brand-fonts";
import { UpgradeProvider } from "@/app/(app)/_components/upgrade";
import { CaptionFontMenu } from "./caption-font-menu";

const font: BrandFontChoice = {
  id: "10000000-0000-4000-8000-000000000003",
  family: "My uploaded font",
  style: "Regular",
  weight: 400,
  fingerprint: "a".repeat(64),
  accessUrl: "https://storage.example.test/font.ttf",
  face: captionFontFace("Anton"),
};

function render(requirement: string | null, upload: BrandFontChoice | null = null) {
  return renderToStaticMarkup(
    <ChakraProvider value={defaultSystem}>
      <UpgradeProvider currentTier="free" billingMode="checkout" canManageBilling>
        <BrandFontsProvider fonts={[font]} requirement={requirement} upgrade={requirement ? { tier: "creator", headline: "Custom fonts" } : null}>
          <CaptionFontMenu
            label="Text font"
            value={{ face: null, upload: upload ? { kind: "brand_font", id: upload.id, fingerprint: upload.fingerprint } : null }}
            templateFace="Inter Tight Bold"
            brand
            onChange={() => {}}
          />
        </BrandFontsProvider>
      </UpgradeProvider>
    </ChakraProvider>,
  );
}

describe("caption font menu plan gating", () => {
  test("Free users see the shared upgrade notice", () => {
    const html = render("Custom fonts need the Creator plan.");
    expect(html).toContain("Custom fonts need the Creator plan.");
    expect(html).toContain('aria-haspopup="dialog"');
  });

  test("paid users see no upgrade notice, and a chosen upload is named in the trigger", () => {
    const html = render(null, font);
    expect(html).not.toContain("Custom fonts need the Creator plan.");
    expect(html).toContain('aria-label="Text font: My uploaded font"');
  });
});
