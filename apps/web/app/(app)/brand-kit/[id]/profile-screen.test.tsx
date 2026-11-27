import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_CAPTION_PRESET, type BrandVisualIdentity } from "@narriflow/validators";

// Every export the app imports from next/navigation: module mocks are shared across test files.
let search = new URLSearchParams();
mock.module("next/navigation", () => ({
  RedirectType: { push: "push", replace: "replace" },
  redirect: () => {},
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useParams: () => ({ id: "p1" }),
  useSearchParams: () => search,
  usePathname: () => "/brand-kit/p1",
  notFound: () => {},
}));
const { StubBrandApi } = await import("../_components/brand-api.test-support");
const { ProfileEditorProvider } = await import("../_components/profile-editor");
const { BrandStudio } = await import("./profile-screen");
const { BrandLookPreview } = await import("../_components/brand-look-preview");

type StudioProps = Parameters<typeof BrandStudio>[0];

const identity: BrandVisualIdentity = {
  primaryColor: "#FFFFFF",
  secondaryColor: "#111522",
  accentColor: "#2438E8",
  logo: { storageKey: "workspaces/w/brand-logos/k.png", position: "bot-right", opacity: 80, scalePct: 15 },
};

const look = {
  id: "t1",
  userId: "u1",
  name: "Bold pop",
  isBuiltIn: false,
  builtInKey: null,
  captionPreset: DEFAULT_CAPTION_PRESET,
  primaryColor: "#FFFFFF",
  secondaryColor: "#111522",
  accentColor: null,
  title: null,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
};

type Overrides = { looks?: boolean; isDefault?: boolean; createRequirement?: { message: string; requiredTier: string | null } | null };

function detail(role: "editor" | "viewer", { looks = true, isDefault = true, createRequirement = null }: Overrides = {}): StudioProps["detail"] {
  const editor = role === "editor";
  return {
    profile: {
      id: "p1",
      name: "Acme",
      slug: "acme",
      revision: 3,
      identity,
      logoUrl: "https://assets.test/logo.png",
      voice: { audience: "", tone: ["warm"], preferredTerms: [], blockedTerms: [], hashtagGuidance: "" },
      approvalRule: "none",
      defaultTemplateId: looks ? "t1" : null,
      defaultIntroSceneTemplateId: null,
      defaultOutroSceneTemplateId: null,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
      templates: looks ? [{ id: "t1", name: "Bold pop", position: 0, isBuiltIn: false, primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: null }] : [],
      assets: [],
      fonts: [],
      audio: [],
    },
    defaultProfileId: isDefault ? "p1" : "p2",
    isDefault,
    access: { canManageBrand: editor, canManageBilling: editor, canAttach: editor },
    plan: { profiles: null, customFonts: null, governance: null, scenes: null, defaultScenes: null },
    usage: editor ? { isDefault, recipes: [] } : null,
    replacements: [],
    fonts: [],
    scenes: [],
    styles: { templates: { builtIns: [], mine: looks ? [look] : [], defaultId: null }, available: [], createRequirement },
  } as unknown as StudioProps["detail"];
}

function render(role: "editor" | "viewer", overrides: Overrides = {}) {
  const data = detail(role, overrides);
  return renderToStaticMarkup(
    <ChakraProvider value={system}>
      <StubBrandApi>
        <ProfileEditorProvider profileId="p1" revision={3} identity={identity} logoUrl={data.profile.logoUrl}>
          <BrandStudio detail={data} workspace={{ role, status: "active" } as StudioProps["workspace"]} />
        </ProfileEditorProvider>
      </StubBrandApi>
    </ChakraProvider>,
  );
}

describe("the brand studio", () => {
  test("one page holds every section, in order, with no tab switching", () => {
    const html = render("editor");
    const ids = ["logo", "colors", "looks", "title", "intro-outro", "music", "fonts", "voice", "publishing"];
    const positions = ids.map((id) => html.indexOf(`id="brand-${id}"`));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(html).not.toContain("?section=");
  });

  test("an editor renames in place, gets the brand menu, and edits the logo and colours", () => {
    const html = render("editor");
    expect(html).toContain('aria-label="Brand name"');
    expect(html).toContain('value="Acme"');
    expect(html).toContain('aria-label="More brand actions"');
    expect(html).toContain('aria-label="Logo position"');
    expect(html).toContain("Replace");
    expect(html).toContain("Default");
  });

  test("on a narrow screen the name keeps the header row and Make default waits in the brand menu", () => {
    // Server markup renders the narrow layout (no media query matches before hydration).
    const html = render("editor", { isDefault: false });
    expect(html).toContain('aria-label="More brand actions"');
    expect(html).not.toContain("Make default");
  });

  test("progress counts the sections with real content", () => {
    // Logo, colours, looks, title (on by default), voice and publishing.
    expect(render("editor")).toContain("6 of 9");
  });

  test("on a narrow screen the preview is a strip above the sections that opens on tap", () => {
    const html = render("editor");
    expect(html).toContain('aria-expanded="false"');
    expect(html.indexOf(">Preview<")).toBeLessThan(html.indexOf('id="brand-logo"'));
  });

  test("a viewer sees the studio read-only with no dead controls", () => {
    const html = render("viewer");
    expect(html).toContain('<h1');
    expect(html).toContain(">Acme<");
    expect(html).not.toContain('aria-label="Brand name"');
    expect(html).not.toContain('aria-label="More brand actions"');
    expect(html).not.toContain('aria-label="Logo position"');
    expect(html).not.toContain("Replace");
    expect(html).not.toContain("Make default");
    expect(html).not.toContain('type="file"');
    expect(html).toContain("Bottom right · 15% wide · 80% opacity");
  });
});

describe("the Looks and Title sections", () => {
  /** The Looks section's markup, up to the Title section. */
  const looksOf = (html: string) => html.slice(html.indexOf('id="brand-looks"'), html.indexOf('id="brand-title"'));
  const titleOf = (html: string) => html.slice(html.indexOf('id="brand-title"'), html.indexOf('id="brand-intro-outro"'));

  test("an editor sees the brand's looks playing, the default marked, a menu per look and New look", () => {
    const looks = looksOf(render("editor"));
    expect(looks).toContain('aria-label="Open Bold pop"');
    expect(looks).toContain(">Default<");
    expect(looks).toContain('aria-label="Actions for Bold pop"');
    expect(looks).toContain("New look");
    expect(looks).toContain("1 look · new projects use Bold pop");
    // Nothing is edited yet: no editor, no Modified mark, no save bar.
    expect(looks).not.toContain('aria-label="Look name"');
    expect(looks).not.toContain(">Modified<");
    expect(render("editor")).not.toContain("Save look");
  });

  test("the Title section edits the current look's title", () => {
    const title = titleOf(render("editor"));
    expect(title).toContain("Add the clip title to new clips");
    expect(title).toContain(">Bold pop<");
  });

  test("a style opened from its old editor link arrives selected, its editor open", () => {
    search = new URLSearchParams("section=looks&template=t1");
    try {
      const looks = looksOf(render("editor"));
      expect(looks).toContain('aria-label="Look name"');
      expect(looks).toContain('value="Bold pop"');
      expect(looks).toContain("Change captions");
      expect(looks).toContain("Font size");
      expect(looks).not.toContain(">Accent<");
    } finally {
      search = new URLSearchParams();
    }
  });

  test("a brand with no look starts one from the gallery", () => {
    const html = render("editor", { looks: false });
    const looks = looksOf(html);
    expect(looks).toContain("No looks yet");
    expect(looks).toContain("New look");
    expect(titleOf(html)).toContain("The title comes with a look");
  });

  test("at the plan's look limit New look opens the upgrade, never a dead button", () => {
    const looks = looksOf(render("editor", { createRequirement: { message: "Your plan includes 3 caption styles.", requiredTier: "business" } }));
    expect(looks).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>New look/);
    expect(looks).not.toMatch(/<button[^>]*disabled=""[^>]*>[^<]*New look/);
  });

  test("at the top plan's limit the section says why instead of offering New look", () => {
    const looks = looksOf(render("editor", { createRequirement: { message: "Your plan includes 30 caption styles.", requiredTier: null } }));
    expect(looks).not.toContain("New look");
    expect(looks).toContain("Delete a look to add another.");
  });

  test("a viewer sees the looks and the title without controls", () => {
    const html = render("viewer");
    const looks = looksOf(html);
    expect(looks).toContain('aria-label="Open Bold pop"');
    expect(looks).not.toContain("New look");
    expect(looks).not.toContain('aria-label="Actions for Bold pop"');
    expect(titleOf(html)).toContain("New clips open with their AI title at the top");
    expect(titleOf(html)).not.toContain("Add the clip title to new clips");
  });
});

describe("the brand look preview", () => {
  const renderPreview = (logo: boolean) =>
    renderToStaticMarkup(
      <ChakraProvider value={system}>
        <BrandLookPreview
          look={{ preset: DEFAULT_CAPTION_PRESET, title: { enabled: false, durationSec: 5, positionX: 50, positionY: 12, widthPct: 86, style: {} as never }, seed: "Acme" }}
          logo={logo ? { url: "https://assets.test/logo.png", position: "top-left", opacity: 60, scalePct: 20 } : null}
        />
      </ChakraProvider>,
    );

  test("offers every format and platform overlay, TikTok drawn first", () => {
    const html = renderPreview(false);
    for (const label of ["9:16", "1:1", "16:9", "4:5", "TikTok", "Reels", "Shorts", "Off"]) expect(html).toContain(`>${label}<`);
    expect(html).toContain('aria-label="Platform overlay"');
    expect(html).toContain('data-platform-chrome="tiktok"');
    for (const label of ["Following", "For You", "@northwind"]) expect(html).toContain(`>${label}<`);
  });

  test("shows a zone's edge only while something sits under it", () => {
    const html = renderPreview(false);
    expect(html.match(/data-zone-edge=/g)?.length).toBe(3);
    expect(html).not.toContain("data-collided");
  });

  test("sizes the frame from the viewport's height and loads the speaker frame at once", () => {
    const html = renderPreview(false);
    expect(html).toContain("calc(clamp(320px, calc(100dvh - 372px), 533px) * 1080 / 1920)");
    expect(html).toMatch(/<img[^>]*loading="eager"[^>]*caption-backdrops/);
  });

  test("draws the logo where the composition plan puts it, at its size and opacity", () => {
    const html = renderPreview(true);
    expect(html).toContain('data-preview-part="logo"');
    expect(html).toContain("width:20%");
    expect(html).toContain("opacity:0.6");
    // 24 px of a 1080 x 1920 export.
    expect(html).toContain(`left:${(24 / 1080) * 100}%`);
    expect(html).toContain(`top:${(24 / 1920) * 100}%`);
  });
});
