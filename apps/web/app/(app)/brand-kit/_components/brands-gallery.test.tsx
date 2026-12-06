import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_CAPTION_PRESET, type BrandTemplateSummary } from "@narriflow/validators";

// Every export the app imports from next/navigation: module mocks are shared across test files.
mock.module("next/navigation", () => ({
  RedirectType: { push: "push", replace: "replace" },
  redirect: () => {},
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/brand-kit",
  notFound: () => {},
}));
const { StubBrandApi } = await import("./brand-api.test-support");
const { BrandsGallery, brandCardOf } = await import("./brands-gallery");

type GalleryProps = Parameters<typeof BrandsGallery>[0];
type KitProfile = GalleryProps["profiles"][number];

const look = {
  id: "t1",
  userId: "u1",
  name: "Bold pop",
  isBuiltIn: false,
  builtInKey: null,
  captionPreset: { ...DEFAULT_CAPTION_PRESET, primaryColor: "#FF3355" },
  primaryColor: "#FF3355",
  secondaryColor: "#111522",
  accentColor: null,
  title: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
} as BrandTemplateSummary;

function brand(id: string, name: string, overrides: Partial<KitProfile> = {}): KitProfile {
  return {
    id,
    name,
    slug: id,
    revision: 1,
    editable: true,
    identity: { primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: "#2438E8", logo: null },
    logoUrl: null,
    voice: { audience: "", tone: [], preferredTerms: [], blockedTerms: [], hashtagGuidance: "" },
    approvalRule: "none",
    defaultTemplateId: null,
    defaultIntroSceneTemplateId: null,
    defaultOutroSceneTemplateId: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    templates: [],
    assets: [],
    fonts: [],
    audio: [],
    ...overrides,
  } as KitProfile;
}

const acme = brand("p1", "Acme", {
  identity: { primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: "#2438E8", logo: { storageKey: "workspaces/w/brand-logos/k.png", position: "top-left", opacity: 60, scalePct: 12 } },
  logoUrl: "https://assets.test/acme.png",
  defaultTemplateId: "t1",
  defaultIntroSceneTemplateId: "s1",
  templates: [{ id: "t1", name: "Bold pop", position: 0, isBuiltIn: false, primaryColor: "#FF3355", secondaryColor: "#111522", accentColor: null }],
  audio: [{ id: "a1", title: "Theme", kind: "music", position: 0, durationSec: 30 }],
} as Partial<KitProfile>);
const north = brand("p2", "Northstar");

function render(props: Partial<GalleryProps> = {}) {
  return renderToStaticMarkup(
    <ChakraProvider value={system}>
      <StubBrandApi>
        <BrandsGallery profiles={[acme, north]} looks={[look]} defaultProfileId="p1" newBrand={{ kind: "create" }} planUpgrade={null} {...props} />
      </StubBrandApi>
    </ChakraProvider>,
  );
}

describe("brand cards", () => {
  test("a card carries the default look, the logo in its place and what the brand has set", () => {
    const card = brandCardOf(acme, [look], "p1");
    expect(card).toMatchObject({
      href: "/brand-kit/p1",
      isDefault: true,
      preset: look.captionPreset,
      logo: { url: "https://assets.test/acme.png", position: "top-left", opacity: 60, scalePct: 12 },
      summary: "Logo · 1 look · Title · Intro · Music",
    });
  });

  test("a brand without a look or logo shows the studio's starting look and says only its colours are set", () => {
    const card = brandCardOf(north, [look], "p1");
    expect(card).toMatchObject({ isDefault: false, preset: DEFAULT_CAPTION_PRESET, logo: null, summary: "Colors only" });
  });
});

describe("the Brands tab", () => {
  test("two brands show two cards that open their studios, the default marked, then New brand", () => {
    const html = render();
    expect(html).toContain('href="/brand-kit/p1"');
    expect(html).toContain('href="/brand-kit/p2"');
    expect(html.match(/>Default</g)).toHaveLength(1);
    expect(html.indexOf("Default")).toBeLessThan(html.indexOf("Northstar"));
    expect(html).toContain("Logo · 1 look · Title · Intro · Music");
    expect(html).toContain("acme.png");
    expect(html.lastIndexOf("New brand")).toBeGreaterThan(html.indexOf("Northstar"));
    expect(html).toContain("lucide-plus");
  });

  test("the cover's hover zoom takes 200 ms, within the motion limit", () => {
    const html = render();
    expect(html).toContain("transform 200ms");
    expect(html).not.toContain("transform 400ms");
  });

  test("at a limit an upgrade lifts, the last card opens the upgrade", () => {
    const html = render({ newBrand: { kind: "upgrade", prompt: { tier: "business", headline: "Upgrade to add more brands" } } });
    expect(html).toContain("New brand");
    expect(html).toContain("lucide-gem");
    expect(html).not.toContain("lucide-plus");
  });

  test("at a plain limit the notice replaces the card", () => {
    const html = render({ newBrand: { kind: "limit", message: "Your plan includes 2 brands. Delete a brand to add another." } });
    expect(html).toContain("Delete a brand to add another.");
    expect(html).not.toContain("New brand");
  });

  test("a viewer sees the cards and no way to create one", () => {
    expect(render({ newBrand: { kind: "none" } })).not.toContain("New brand");
  });

  test("no brands is the feature's hero with the create action", () => {
    const html = render({ profiles: [] });
    expect(html).toContain("No brands yet");
    expect(html).toContain("Create your first brand");
    expect(html).toContain('href="/docs/brand-kit"');
  });

  test("a plan without brands offers the upgrade", () => {
    const html = render({ profiles: [], newBrand: { kind: "none" }, planUpgrade: { tier: "pro", headline: "Upgrade to build your brand kit" } });
    expect(html).toContain("Keep every clip on brand");
    expect(html).not.toContain("Create your first brand");
  });
});

describe("locked kits in the gallery", () => {
  const locked = brand("p3", "Old campaign", { editable: false });

  test("a kit over the plan's editable count carries a Locked chip; editable kits do not", () => {
    const html = render({ profiles: [acme, locked] });
    expect(html.split("Locked")).toHaveLength(2);
    expect(brandCardOf(locked, [look], "p1", true).locked).toBe(true);
    expect(brandCardOf(acme, [look], "p1", true).locked).toBe(false);
  });

  test("it still opens: the card links to the studio, where it can be made the default or deleted", () => {
    expect(render({ profiles: [locked] })).toContain('href="/brand-kit/p3"');
  });

  test("on a plan without kits the upgrade explains it, and no card repeats it per kit", () => {
    const html = render({ profiles: [locked], planUpgrade: { tier: "creator", headline: "Upgrade to build your brand kit" } });
    expect(html).not.toContain(">Locked<");
    expect(brandCardOf(locked, [look], null, false).locked).toBe(false);
  });
});
