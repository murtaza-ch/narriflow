import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("next/navigation", () => ({
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  notFound: () => {},
}));
const { StubBrandApi } = await import("./brand-api.test-support");
const { ProfileEditorProvider, ProfileLogoPanel } = await import("./profile-editor");

const colors = { primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: null };
const logo = { storageKey: "workspaces/w/brand-logos/k.png", position: "bot-right" as const, opacity: 80, scalePct: 15 };

const render = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <ChakraProvider value={system}>
      <StubBrandApi>
        <ProfileEditorProvider profileId="p1" revision={1}>{node}</ProfileEditorProvider>
      </StubBrandApi>
    </ChakraProvider>,
  );

describe("the profile's logo control", () => {
  test("without a logo an editor uploads one; the accepted types are the logo's", () => {
    const html = render(<ProfileLogoPanel identity={{ ...colors, logo: null }} logoUrl={null} access={{ mode: "edit" }} canClear />);
    expect(html).toContain("Upload logo");
    expect(html).toContain('accept="image/png,image/svg+xml,image/jpeg,image/webp"');
    expect(html).not.toContain("Remove logo");
  });

  test("with a logo an editor sees it and can replace or remove it", () => {
    const html = render(<ProfileLogoPanel identity={{ ...colors, logo }} logoUrl="https://assets.test/logo.png" access={{ mode: "edit" }} canClear />);
    expect(html).toContain('src="https://assets.test/logo.png"');
    expect(html).toContain("Replace logo");
    expect(html).toContain("Remove logo");
  });

  test("a plan without profiles can still remove the logo but not upload one", () => {
    const html = render(
      <ProfileLogoPanel
        identity={{ ...colors, logo }}
        logoUrl={null}
        access={{ mode: "locked", upgrade: { tier: "creator", headline: "Upgrade", canManageBilling: false } }}
        canClear
      />,
    );
    expect(html).not.toContain("Replace logo");
    expect(html).toContain("Remove logo");
  });

  test("a reader sees the logo and no controls", () => {
    const html = render(<ProfileLogoPanel identity={{ ...colors, logo }} logoUrl="https://assets.test/logo.png" access={{ mode: "read" }} canClear={false} />);
    expect(html).toContain('alt="Brand logo"');
    expect(html).not.toContain("Replace logo");
    expect(html).not.toContain("Remove logo");
  });
});
