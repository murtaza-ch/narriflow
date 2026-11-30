import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import type { BrandVisualIdentity } from "@narriflow/validators";

mock.module("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  notFound: () => {},
}));
const { StubBrandApi } = await import("./brand-api.test-support");
const { ProfileEditorProvider } = await import("./profile-editor");
const { ProfileLogoPanel } = await import("./profile-logo");

const colors = { primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: null };
const logo = { storageKey: "workspaces/w/brand-logos/k.png", position: "bot-right" as const, opacity: 80, scalePct: 15 };

const render = (identity: BrandVisualIdentity, logoUrl: string | null, node: React.ReactNode) =>
  renderToStaticMarkup(
    <ChakraProvider value={system}>
      <StubBrandApi>
        <ProfileEditorProvider profileId="p1" revision={1} identity={identity} logoUrl={logoUrl}>
          {node}
        </ProfileEditorProvider>
      </StubBrandApi>
    </ChakraProvider>,
  );

describe("the brand's logo section", () => {
  test("without a logo the section is the drop target; it accepts the logo's types", () => {
    const html = render({ ...colors, logo: null }, null, <ProfileLogoPanel access={{ mode: "edit" }} canClear />);
    expect(html).toContain("Drop your logo here, or choose a file");
    expect(html).toContain('accept="image/png,image/svg+xml,image/jpeg,image/webp"');
    expect(html).not.toContain("Remove");
  });

  test("with a logo an editor places it, sizes it, fades it, replaces or removes it", () => {
    const html = render({ ...colors, logo }, "https://assets.test/logo.png", <ProfileLogoPanel access={{ mode: "edit" }} canClear />);
    expect(html).toContain('src="https://assets.test/logo.png"');
    expect(html).toContain('aria-label="Logo position"');
    expect(html).toMatch(/aria-checked="true"[^>]*aria-label="Bottom right"/);
    expect(html).toContain("Size");
    expect(html).toContain("Opacity");
    // Replace and Remove live in the logo's menu.
    expect(html).toContain('aria-label="Logo actions"');
    expect(html).toContain('type="file"');
  });

  test("a plan without profiles can still remove the logo but not replace or move it", () => {
    const html = render(
      { ...colors, logo },
      "https://assets.test/logo.png",
      <ProfileLogoPanel access={{ mode: "locked", upgrade: { tier: "creator", headline: "Upgrade", canManageBilling: false } }} canClear />,
    );
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain('aria-label="Logo position"');
    // The menu holds only Remove here.
    expect(html).toContain('aria-label="Logo actions"');
    expect(html).toContain("Bottom right · 15% wide · 80% opacity");
  });

  test("a reader sees the logo and where it sits, with no controls", () => {
    const html = render({ ...colors, logo }, "https://assets.test/logo.png", <ProfileLogoPanel access={{ mode: "read" }} canClear={false} />);
    expect(html).toContain('alt="Brand logo"');
    expect(html).not.toContain('aria-label="Logo actions"');
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain("Drop your logo");
  });

  test("a reader of a brand without a logo gets no drop target", () => {
    const html = render({ ...colors, logo: null }, null, <ProfileLogoPanel access={{ mode: "read" }} canClear={false} />);
    expect(html).toContain("No logo yet.");
    expect(html).not.toContain("type=\"file\"");
  });
});
