import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { CAPTION_PRESETS, DEFAULT_CAPTION_PRESET, applyBrandColorsToCaption, brandColorsFromCaption, type BrandTemplateSummary } from "@narriflow/validators";
import { renderToStaticMarkup } from "react-dom/server";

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
const { TemplateGallery } = await import("./template-gallery");
const { lookForBrand, styleFromCatalog } = await import("./catalog-looks");
const { StubBrandApi } = await import("./brand-api.test-support");

const mine: BrandTemplateSummary = {
  id: "10000000-0000-4000-8000-000000000001",
  userId: "u1",
  name: "Bold pop",
  isBuiltIn: false,
  builtInKey: null,
  captionPreset: DEFAULT_CAPTION_PRESET,
  primaryColor: "#FFFFFF",
  secondaryColor: "#000000",
  accentColor: null,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
} as BrandTemplateSummary;

const brand = {
  id: "20000000-0000-4000-8000-000000000002",
  name: "Acme",
  colors: { primaryColor: "#FF3355", secondaryColor: "#111522", accentColor: null },
  logoUrl: null,
  defaultTemplateId: null,
  lookNames: [] as string[],
};

function render(canManage: boolean, canSetDefault: boolean) {
  return renderToStaticMarkup(
    <ChakraProvider value={system}>
      <StubBrandApi>
        <TemplateGallery
          mine={[mine]}
          defaultId={null}
          access={{ canManage, canSetDefault, customUpgrade: null, duplicateBlocked: null }}
          catalog={{ brands: [brand], access: { canManage, createBlocked: null, brandUseBlocked: null } }}
        />
      </StubBrandApi>
    </ChakraProvider>,
  );
}

function radio(html: string) {
  return html.match(/<button[^>]*role="radio"[^>]*>/)?.[0] ?? "";
}

describe("Template gallery access", () => {
  test("a viewer sees styles without actions or a default control", () => {
    const html = render(false, false);
    expect(html).toContain("Bold pop");
    expect(html).not.toContain("Actions for Bold pop");
    expect(radio(html)).toContain("disabled");
  });

  test("an editor manages styles but can't choose the workspace default", () => {
    const html = render(true, false);
    expect(html).toContain("Actions for Bold pop");
    expect(radio(html)).toContain("disabled");
  });

  test("an owner or admin can choose the default", () => {
    const html = render(true, true);
    expect(radio(html)).not.toContain("disabled");
  });
});

describe("the built-in catalog", () => {
  test("lists every catalog look with categories and search, not seeded rows", () => {
    const html = render(true, true);
    expect(html).toContain(`>${CAPTION_PRESETS.length}<`);
    expect(html).toContain('aria-label="Search looks"');
    expect(html).toContain('aria-label="Look category"');
    for (const named of CAPTION_PRESETS) expect(html).toContain(`aria-label="${named.name.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`);
  });

  test("Use in a brand creates the look in that brand's colours, as its default when it has none", () => {
    const named = CAPTION_PRESETS[0]!;
    const body = lookForBrand(named, brand);
    expect(body).toMatchObject({ name: named.name, profileId: brand.id, makeDefault: true, primaryColor: "#FF3355", secondaryColor: "#111522" });
    expect(body.captionPreset).toEqual(applyBrandColorsToCaption(named.preset, "#FF3355", "#111522"));
    const withDefault = lookForBrand(named, { ...brand, defaultTemplateId: "t1", lookNames: [named.name] });
    expect(withDefault).not.toHaveProperty("makeDefault");
    expect(withDefault.name).toBe(`${named.name} 2`);
  });

  test("Duplicate keeps the look's own colours and joins no brand", () => {
    const named = CAPTION_PRESETS[0]!;
    const body = styleFromCatalog(named, [named.name]);
    expect(body).toMatchObject({ name: `${named.name} 2`, ...brandColorsFromCaption(named.preset) });
    expect(body).not.toHaveProperty("profileId");
  });
});
