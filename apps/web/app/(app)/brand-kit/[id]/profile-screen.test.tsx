import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_CAPTION_PRESET, DEFAULT_LAYOUT_PREFERENCES, type BrandVisualIdentity, type LayoutPreferences } from "@narriflow/validators";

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
const { FIT_CROP_HINT, LAYOUTS_AI_CAN_USE_HINT, LAYOUT_SECTION_COPY, LayoutPicker, withFitCrop } = await import("./studio-layout");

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
  revision: 1,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
};

type Requirement = { message: string; requiredTier: string | null };
type Overrides = {
  looks?: boolean;
  isDefault?: boolean;
  createRequirement?: Requirement | null;
  scenes?: unknown[];
  defaultIntro?: string | null;
  defaultScenes?: Requirement | null;
  audio?: { id: string; title: string; kind: string; position: number; durationSec: number }[];
  assets?: unknown[];
  layout?: LayoutPreferences;
  /** The plan lets this kit be edited (the default); false is a locked kit. */
  editable?: boolean;
  /** Why the plan has no upload entitlement (Free, Creator); null has it. */
  customFonts?: Requirement | null;
};

function detail(role: "editor" | "viewer", { looks = true, isDefault = true, createRequirement = null, scenes = [], defaultIntro = null, defaultScenes = null, audio = [], assets = [], layout = DEFAULT_LAYOUT_PREFERENCES, editable = true, customFonts = null }: Overrides = {}): StudioProps["detail"] {
  const editor = role === "editor";
  return {
    profile: {
      id: "p1",
      name: "Acme",
      slug: "acme",
      revision: 3,
      editable,
      identity,
      logoUrl: "https://assets.test/logo.png",
      voice: { audience: "", tone: ["warm"], preferredTerms: [], blockedTerms: [], hashtagGuidance: "" },
      approvalRule: "none",
      layout,
      defaultTemplateId: looks ? "t1" : null,
      defaultIntroSceneTemplateId: defaultIntro,
      defaultOutroSceneTemplateId: null,
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
      templates: looks ? [{ id: "t1", name: "Bold pop", position: 0, isBuiltIn: false, primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: null }] : [],
      assets,
      fonts: [],
      audio,
    },
    defaultProfileId: isDefault ? "p1" : "p2",
    isDefault,
    access: { canManageBrand: editor, canManageBilling: editor, canAttach: editor },
    plan: { profiles: null, customFonts, governance: null, scenes: null, defaultScenes },
    usage: editor ? { isDefault, recipes: [] } : null,
    replacements: [],
    fonts: [],
    scenes,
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
    const ids = ["logo", "colors", "looks", "title", "layout", "intro-outro", "music", "fonts", "voice", "publishing"];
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
    expect(html).toContain('aria-label="Logo actions"');
    expect(html).toContain("Default");
  });

  test("on a narrow screen the name keeps the header row and Make default waits in the brand menu", () => {
    // Server markup renders the narrow layout (no media query matches before hydration).
    const html = render("editor", { isDefault: false });
    expect(html).toContain('aria-label="More brand actions"');
    expect(html).not.toContain("Make default");
  });

  test("progress counts the sections with real content", () => {
    // Logo, colours, looks, title (on by default), layout, voice and publishing.
    expect(render("editor")).toContain("7 of 10");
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
    expect(html).not.toContain('aria-label="Logo actions"');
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
    // The heading counts the looks; the Default chip says which one new projects use.
    expect(looks).toMatch(/>Looks(<style[^>]*>[^<]*<\/style>)?<span[^>]*>1<\/span>/);
    expect(looks).not.toContain("new projects use");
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
    for (const label of ["Following", "For You", "northwind", "Discover"]) expect(html).toContain(`>${label}<`);
  });

  test("shows a zone's edge only while something sits under it", () => {
    const html = renderPreview(false);
    // TikTok's top bar, rail and caption, and a bar for each screen edge something can be cut off at.
    expect(html.match(/data-zone-edge=/g)?.length).toBe(7);
    expect(html).not.toContain("data-collided");
  });

  test("draws the measured phone, as tall as the viewport allows, and loads the speaker frame at once", () => {
    const html = renderPreview(false);
    expect(html).toContain("calc(clamp(320px, calc(100dvh - 372px), 533px) * 393 / 852)");
    expect(html).toContain("aspect-ratio:393 / 852");
    expect(html).toMatch(/<img[^>]*loading="eager"[^>]*caption-backdrops/);
  });

  test("marks the default intro and outro around the clip, only where one is set", () => {
    const marked = (scenes?: { introSec: number | null; outroSec: number | null }) =>
      renderToStaticMarkup(
        <ChakraProvider value={system}>
          <BrandLookPreview look={{ preset: DEFAULT_CAPTION_PRESET, title: { enabled: false, durationSec: 5, positionX: 50, positionY: 12, widthPct: 86, style: {} as never }, seed: "Acme" }} logo={null} scenes={scenes} />
        </ChakraProvider>,
      );
    const html = marked({ introSec: 3, outroSec: null });
    expect(html).toContain('aria-label="Default intro and outro"');
    expect(html).toContain("Intro 3 s");
    expect(html).not.toContain("Outro");
    expect(marked({ introSec: null, outroSec: null })).not.toContain('aria-label="Default intro and outro"');
  });

  test("draws the logo where the composition plan puts it, at its size and opacity", () => {
    const html = renderPreview(true);
    expect(html).toContain('data-preview-part="logo"');
    expect(html).toContain("width:20%");
    expect(html).toContain("opacity:0.6");
    // 112 px from the sides of a 1080 x 1920 export, clear of every app's side crop; 64 px from the top.
    expect(html).toContain(`left:${(112 / 1080) * 100}%`);
    expect(html).toContain(`top:${(64 / 1920) * 100}%`);
  });
});

const textScene = (id: string, name: string, role: "intro" | "outro" | "inline", createdAt = "2026-11-02T00:00:00.000Z") => ({
  id,
  profileId: "p1",
  name,
  role,
  revision: 1,
  fingerprint: "f".repeat(64),
  createdAt,
  definition: { schemaVersion: 1, durationSec: 3, content: { kind: "text", text: `${name} card`, fontFamily: "Archivo", fontAsset: null, color: "#FFFFFF", backgroundColor: "#111522" }, motion: { entrance: "fade", exit: "fade", durationSec: 0.5 } },
});
const IMAGE_ID = "44444444-4444-4444-8444-444444444444";
const imageScene = {
  ...textScene("s-img", "Logo sting", "outro"),
  definition: { schemaVersion: 1, durationSec: 5, content: { kind: "image", asset: { kind: "visual_asset", id: IMAGE_ID, fingerprint: "a".repeat(64) }, fit: "cover", backgroundColor: "#000000" }, motion: { entrance: "fade", exit: "fade", durationSec: 0.5 } },
};
const imageAsset = { id: IMAGE_ID, title: "Sting", kind: "image", role: "image", position: 0, width: 1080, height: 1920, durationSec: null, fingerprint: "a".repeat(64), accessUrl: "https://assets.test/sting.png", missing: false };

describe("the Intro & outro section", () => {
  const scenesOf = (html: string) => html.slice(html.indexOf('id="brand-intro-outro"'), html.indexOf('id="brand-music"'));

  test("an empty brand shows two named slots to add, not a tall empty box", () => {
    const section = scenesOf(render("editor"));
    expect(section).toContain("Add intro");
    expect(section).toContain("Add outro");
    expect(section).not.toContain("More scenes");
  });

  test("a default intro fills its slot with the switch on; an image outro shows its file", () => {
    const html = render("editor", { scenes: [textScene("s1", "Opener", "intro"), imageScene, textScene("s3", "Mid card", "inline")], defaultIntro: "s1", assets: [imageAsset] });
    const section = scenesOf(html);
    expect(section).toContain(">Opener<");
    expect(section).toContain("Text card · 3 s");
    expect(section).toContain("Use on every new clip");
    expect(section).toContain('src="https://assets.test/sting.png"');
    expect(section).toContain("More scenes");
    expect(section).toContain(">Mid card<");
  });

  test("a slot holds only the role's default: an intro that isn't the default is under More scenes", () => {
    const section = scenesOf(render("editor", { scenes: [textScene("s1", "Opener", "intro"), textScene("s2", "Newer", "intro", "2026-11-03T00:00:00.000Z")] }));
    expect(section).toContain("Add intro");
    expect(section).toContain("More scenes");
    expect(section).toContain(">Opener<");
    expect(section).toContain(">Newer<");
    expect(section).not.toContain("New intro");
  });

  test("without default scenes on the plan, an empty slot offers the upgrade inline instead of adding a scene", () => {
    const plan = { defaultScenes: { message: "Default intros and outros are on Business.", requiredTier: "business" } };
    const empty = scenesOf(render("editor", { scenes: [textScene("s1", "Opener", "intro")], ...plan }));
    expect(empty).not.toContain("Add intro");
    expect(empty).not.toContain("Add outro");
    expect(empty.match(/Default intros and outros are on Business\./g)).toHaveLength(2);
    expect(empty).toContain("Upgrade");
    expect(empty).toContain("More scenes");
    // Scenes are still made from the section's New scene.
    expect(empty).toContain("New scene");
  });

  test("a default kept from a higher plan stays visible, says it isn't applied, and can still be switched off", () => {
    const plan = { defaultScenes: { message: "Default intros and outros are on Business.", requiredTier: "business" } };
    const leftover = scenesOf(render("editor", { scenes: [textScene("s1", "Opener", "intro")], defaultIntro: "s1", ...plan }));
    expect(leftover).toContain(">Opener<");
    expect(leftover).toContain("Use on every new clip");
    expect(leftover).toContain("Not applied on your plan");
    const viewed = scenesOf(render("viewer", { scenes: [textScene("s1", "Opener", "intro")], defaultIntro: "s1", ...plan }));
    expect(viewed).toContain("Not applied on your plan");
    expect(viewed).not.toContain("Used on every new clip");
  });

  test("a viewer sees the scenes without controls", () => {
    const section = scenesOf(render("viewer", { scenes: [textScene("s1", "Opener", "intro")], defaultIntro: "s1" }));
    expect(section).toContain(">Opener<");
    expect(section).toContain("Used on every new clip");
    expect(section).toContain("No outro");
    expect(section).not.toContain("Add outro");
    expect(section).not.toContain("Edit");
    expect(section).not.toContain("New scene");
  });
});

describe("the Music section", () => {
  const musicOf = (html: string) => html.slice(html.indexOf('id="brand-music"'), html.indexOf('id="brand-fonts"'));
  const audio = [
    { id: "a1", title: "First beat", kind: "music", position: 0, durationSec: 90 },
    { id: "a2", title: "Whoosh", kind: "sfx", position: 1, durationSec: 2 },
    { id: "a3", title: "Second beat", kind: "music", position: 2, durationSec: 120 },
  ];

  test("an empty brand says what the default track does beside the one action", () => {
    const music = musicOf(render("editor"));
    expect(music).toContain("New clips start with the brand&#x27;s default track.");
    expect(music).toContain("Add audio");
  });

  test("the first music track is marked Default; other music tracks offer Make default", () => {
    const music = musicOf(render("editor", { audio }));
    expect(music.match(/>Default</g)?.length).toBe(1);
    expect(music.indexOf(">Default<")).toBeLessThan(music.indexOf("Whoosh"));
    expect(music).toContain('aria-label="Make default: Second beat"');
    expect(music).not.toContain('aria-label="Make default: First beat"');
    expect(music).not.toContain('aria-label="Make default: Whoosh"');
  });

  test("a viewer hears the tracks but can't reorder or remove them", () => {
    const music = musicOf(render("viewer", { audio }));
    expect(music).toContain('aria-label="Play Second beat"');
    expect(music).not.toContain("Make default");
    expect(music).not.toContain('aria-label="Remove');
    expect(music).not.toContain("Add audio");
  });
});

describe("the Fonts section", () => {
  const fontsOf = (html: string) => html.slice(html.indexOf('id="brand-fonts"'), html.indexOf('id="brand-voice"'));

  test("says what roles do today, offers each slot its own upload and links to the Asset library", () => {
    const fonts = fontsOf(render("editor"));
    expect(fonts).toContain("come first in the look editor");
    for (const role of ["Display", "Body", "Caption", "Fallback"]) expect(fonts).toContain(`aria-label="Upload a ${role} font"`);
    expect(fonts).toContain('accept=".ttf,.otf,.woff2,font/ttf,font/otf,font/woff2"');
    expect(fonts).toContain("Manage fonts");
    expect(fonts).toContain('href="/asset-library"');
    expect(fonts).not.toContain("System typography");
  });

  test("a viewer sees the slots read-only, with no upload control", () => {
    const fonts = fontsOf(render("viewer"));
    expect(fonts).toContain("System font");
    expect(fonts).not.toContain("Upload a Display font");
    expect(fonts).not.toContain('type="file"');
  });

  test("on a narrow screen each slot puts its picker and upload on a second line, one row from md up", async () => {
    // Role label, sample, picker and upload need ~332 px in one row; a 360 px phone has ~318 px inside the panel.
    const { Window } = await import("happy-dom");
    const page = new Window();
    page.document.body.innerHTML = render("editor");
    const css = [...page.document.querySelectorAll("style")].map((style) => style.textContent).join("\n");
    const rules = (element: { className: string }) =>
      element.className
        .split(/\s+/)
        .filter((name) => name.startsWith("css-"))
        .flatMap((name) => css.match(new RegExp(`(@media[^{]*\\{)?\\.${name}\\{[^}]*\\}`, "g")) ?? [])
        .join("");
    for (const role of ["Display", "Body", "Caption", "Fallback"]) {
      const upload = page.document.querySelector(`[aria-label="Upload a ${role} font"]`);
      const controls = upload?.parentElement;
      const row = controls?.parentElement;
      if (!upload || !controls || !row) throw new Error(`No ${role} slot`);
      // The upload sits with the picker, apart from the role and its sample.
      expect(controls.textContent).not.toContain(role);
      const first = [...row.children].find((child) => child.tagName !== "STYLE");
      expect(first?.textContent).toContain(role);
      expect(first?.contains(upload)).toBe(false);
      const rowRules = rules(row);
      expect(rowRules).toMatch(/^\.css-[^{]+\{[^}]*flex-wrap:wrap/);
      expect(rowRules).toMatch(/@media[^{]*48rem[^{]*\{\.css-[^{]+\{[^}]*flex-wrap:nowrap/);
      expect(rules(controls)).toMatch(/^\.css-[^{]+\{[^}]*width:(100%|var\(--chakra-sizes-full\))/);
    }
    await page.happyDOM.close();
  });

  test("without the upload entitlement the slots keep no upload", () => {
    const fonts = fontsOf(render("editor", { customFonts: { message: "Uploads are on Pro.", requiredTier: "pro" } }));
    expect(fonts).toContain("Uploads are on Pro.");
    expect(fonts).not.toContain("Upload a Display font");
  });
});

describe("the Layout section", () => {
  /** The Layout section's markup, up to the Intro & outro section. */
  const layoutOf = (html: string) => html.slice(html.indexOf('id="brand-layout"'), html.indexOf('id="brand-intro-outro"'));
  const renderPicker = (aspect: "9:16" | "16:9", preference: LayoutPreferences["9:16"]) =>
    renderToStaticMarkup(
      <ChakraProvider value={system}>
        <LayoutPicker aspect={aspect} preference={preference} edit={{ toggle: () => {}, crop: () => {} }} />
      </ChakraProvider>,
    );

  test("an editor gets four ratio rows, each opening its picker from the summary of its layouts", () => {
    const section = layoutOf(render("editor", { layout: { ...DEFAULT_LAYOUT_PREFERENCES, "4:5": { layouts: ["fit"], fitCrop: "4:3" } } }));
    expect(section).toContain(">Layout<");
    expect(section).toContain(LAYOUT_SECTION_COPY);
    expect(section.match(/data-layout-ratio="/g)).toHaveLength(4);
    expect(section).toContain('aria-label="9:16 layouts: Fill, Fit, Split, ScreenShare, Gameplay"');
    expect(section).toContain('aria-label="16:9 layouts: Fill, Fit"');
    expect(section).toContain('aria-label="1:1 layouts: Fill, Fit"');
    expect(section).toContain('aria-label="4:5 layouts: Fit"');
    expect(section).toContain('aria-haspopup="dialog"');
  });

  test("a viewer reads the summaries with no picker to open", () => {
    const section = layoutOf(render("viewer"));
    expect(section.match(/data-layout-ratio="/g)).toHaveLength(4);
    expect(section).toContain(">Fill, Fit, Split, ScreenShare, Gameplay<");
    expect(section).not.toContain("aria-haspopup");
  });

  test("9:16 offers all seven layouts and three Fit crops while Fit is selected", () => {
    const html = renderPicker("9:16", { layouts: ["fill", "fit", "split"], fitCrop: "4:3" });
    expect(html).toContain(">Layouts AI can use<");
    expect(html).toContain(`aria-label="${LAYOUTS_AI_CAN_USE_HINT}"`);
    for (const label of ["Fill", "Fit", "Split", "Three", "Four", "ScreenShare", "Gameplay"]) expect(html).toContain(`>${label}<`);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(3);
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(4);
    expect(html).toContain(">Fit layout: Crop ratio<");
    expect(html).toContain(`aria-label="${FIT_CROP_HINT}"`);
    expect(html.match(/role="radio"/g)).toHaveLength(3);
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
  });

  test("other ratios offer Fill and Fit with two crops; without Fit the crop row is hidden", () => {
    const wide = renderPicker("16:9", { layouts: ["fill", "fit"], fitCrop: "original" });
    expect(wide).not.toContain(">Split<");
    expect(wide.match(/aria-pressed=/g)).toHaveLength(2);
    expect(wide.match(/role="radio"/g)).toHaveLength(2);
    expect(wide).not.toContain(">1:1<");
    const fillOnly = renderPicker("16:9", { layouts: ["fill"], fitCrop: "4:3" });
    expect(fillOnly).not.toContain("Fit layout: Crop ratio");
    expect(fillOnly).not.toContain('role="radio"');
  });

  test("choosing a crop changes only that ratio and keeps it while Fit is off", () => {
    const next = withFitCrop(DEFAULT_LAYOUT_PREFERENCES, "9:16", "1:1");
    expect(next["9:16"]).toEqual({ layouts: ["fill", "fit", "split", "screenshare", "gameplay"], fitCrop: "1:1" });
    expect(next["16:9"]).toBe(DEFAULT_LAYOUT_PREFERENCES["16:9"]);
    expect(withFitCrop(next, "9:16", "1:1")).toBe(next);
  });
});

describe("a locked kit", () => {
  const LOCK_LINE = "Your plan lets you edit";

  test("says Locked in one quiet line with the plan's editable count, and an editable kit says nothing", () => {
    const locked = render("editor", { editable: false });
    expect(locked).toContain("Locked.");
    expect(locked).toContain(LOCK_LINE);
    expect(locked).toContain("Make this kit the default or delete another to edit it.");
    expect(locked.split(LOCK_LINE)).toHaveLength(2);
    expect(render("editor")).not.toContain(LOCK_LINE);
  });

  test("edit controls step aside: no rename, logo drop, looks, scene or font controls", () => {
    const html = render("editor", { editable: false, scenes: [textScene("s1", "Opener", "intro")], defaultIntro: "s1" });
    expect(html).not.toContain('aria-label="Brand name"');
    expect(html).not.toContain('aria-label="Logo position"');
    expect(html).not.toContain("New look");
    expect(html).not.toContain("Add outro");
    expect(html).not.toContain("New scene");
    expect(html).not.toContain('aria-label="Edit Opener"');
    expect(html).not.toContain("Upload a Display font");
    expect(html).not.toContain('type="file"');
  });

  test("a switch on a scene's default is disabled, but deleting the scene and the kit stay available", () => {
    const html = render("editor", { editable: false, scenes: [textScene("s1", "Opener", "intro")], defaultIntro: "s1" });
    const section = html.slice(html.indexOf('id="brand-intro-outro"'), html.indexOf('id="brand-music"'));
    expect(section).toContain("Use on every new clip");
    expect(section).toMatch(/<input[^>]*type="checkbox"[^>]*disabled/);
    expect(section).toContain('aria-label="Delete Opener"');
    // The brand menu still carries Delete brand, and Make default stays open to the editor.
    expect(html).toContain('aria-label="More brand actions"');
    expect(render("editor", { editable: false, isDefault: false })).toContain('aria-label="More brand actions"');
  });

  test("a viewer is never shown the lock: they could not edit it anyway", () => {
    expect(render("viewer", { editable: false })).not.toContain(LOCK_LINE);
  });
});

describe("the logo on a plan without the upload entitlement", () => {
  const logoOf = (html: string) => html.slice(html.indexOf('id="brand-logo"'), html.indexOf('id="brand-colors"'));
  const noUploads = { customFonts: { message: "Uploads are on Pro.", requiredTier: "pro" } };

  test("the logo already on the brand keeps its place controls but offers no file to pick", () => {
    const section = logoOf(render("editor", noUploads));
    expect(section).toContain('aria-label="Logo position"');
    expect(section).not.toContain('type="file"');
  });

  test("the populated logo panel explains the missing Replace and offers the upgrade", () => {
    const section = logoOf(render("editor", noUploads));
    expect(section).toContain("Uploads are on Pro.");
    expect(section).toContain("Your current logo stays on this brand.");
    expect(section).toContain("Pro");
    expect(logoOf(render("editor"))).not.toContain("Your current logo stays on this brand.");
    expect(logoOf(render("viewer", noUploads))).not.toContain("Your current logo stays on this brand.");
  });

  test("with the entitlement the logo can be replaced", () => {
    expect(logoOf(render("editor"))).toContain('type="file"');
  });
});
