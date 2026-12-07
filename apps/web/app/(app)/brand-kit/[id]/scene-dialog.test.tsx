import { describe, expect, mock, test } from "bun:test";
import { ChakraProvider } from "@chakra-ui/react";
import { system } from "@narriflow/ui/theme";
import { renderToStaticMarkup } from "react-dom/server";

mock.module("next/navigation", () => ({
  RedirectType: { push: "push", replace: "replace" },
  redirect: () => {},
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useParams: () => ({ id: "p1" }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/brand-kit/p1",
  notFound: () => {},
}));
const { StubBrandApi } = await import("../_components/brand-api.test-support");
const { SceneEditor } = await import("./scene-dialog");
const { mediaContent, textContent } = await import("../_components/scene-media");

type EditorProps = Parameters<typeof SceneEditor>[0];

const colors = { primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: "#2438E8" };
const image = { id: "11111111-1111-4111-8111-111111111111", title: "Sting", kind: "image", fingerprint: "a".repeat(64), accessUrl: "https://assets.test/sting.png", durationSec: null, missing: false, provenance: "uploaded" };
const video = { id: "22222222-2222-4222-8222-222222222222", title: "Reel", kind: "video", fingerprint: "b".repeat(64), accessUrl: "https://assets.test/reel.mp4", durationSec: 8, missing: false };

function context(overrides: Partial<EditorProps["context"]> = {}): EditorProps["context"] {
  return { profileId: "p1", scenes: [], assets: [image, video], colors, font: null, canManageDefaults: true, defaultsNotice: null, ...overrides };
}

const render = (props: Partial<EditorProps>) =>
  renderToStaticMarkup(
    <ChakraProvider value={system}>
      <StubBrandApi>
        <SceneEditor
          draft={{ name: "Intro", role: "intro", durationSec: 3, makeDefault: true, kind: "text", text: textContent(colors, null), media: null }}
          onChange={() => {}}
          context={context()}
          isNew
          heading={null}
          {...props}
        />
      </StubBrandApi>
    </ChakraProvider>,
  );

describe("the scene editor", () => {
  test("a new text card: content kinds, card text, brand swatches, role, duration and the default switch", () => {
    const html = render({});
    for (const label of ["Text card", "Image", "Video"]) expect(html).toContain(`>${label}<`);
    expect(html).toContain("Card text");
    expect(html).toContain('value="Opening title"');
    expect(html).toContain('aria-label="Background #111522"');
    expect(html).toContain('aria-label="Text #2438E8"');
    expect(html).toContain('aria-label="Scene role"');
    expect(html).toContain("Duration");
    expect(html).toContain("Use on every new clip");
  });

  test("an image scene picks from the brand's images, with upload and delete; videos are not offered", () => {
    const html = render({ draft: { name: "Intro", role: "intro", durationSec: 3, makeDefault: true, kind: "image", text: textContent(colors, null), media: mediaContent(image, "#000000") } });
    expect(html).toContain('aria-label="Use Sting"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('aria-label="Delete Sting"');
    expect(html).toContain('aria-label="Upload an image"');
    // The Asset Library's image types, animated GIF and SVG included.
    expect(html).toContain('accept=".png,.jpg,.jpeg,.webp,.svg,.gif,image/png,image/jpeg,image/webp,image/svg+xml,image/gif"');
    expect(html).not.toContain('aria-label="Use Reel"');
    expect(html).not.toContain("Card text");
    expect(html).toContain('src="https://assets.test/sting.png"');
  });

  test("only an upload offers Delete (the Asset Library's delete); a generated image is discarded with its generation", () => {
    const generated = { ...image, id: "44444444-4444-4444-8444-444444444444", title: "AI frame", provenance: "generated" };
    const html = render({
      draft: { name: "Intro", role: "intro", durationSec: 3, makeDefault: true, kind: "image", text: textContent(colors, null), media: null },
      context: context({ assets: [image, generated] }),
    });
    expect(html).toContain('aria-label="Use AI frame"');
    expect(html).toContain('aria-label="Delete Sting"');
    expect(html).not.toContain('aria-label="Delete AI frame"');
  });

  describe("on a plan without the upload entitlement", () => {
    const uploaded = { ...image, id: "33333333-3333-4333-8333-333333333333", title: "My photo", provenance: "uploaded" };
    const generated = { ...image, id: "55555555-5555-4555-8555-555555555555", title: "AI frame", provenance: "generated" };
    const uploadLock = { message: "Uploads are on Pro.", upgrade: { tier: "pro" as const, headline: "Upgrade to upload images and video" } };
    const imageDraft = (media: ReturnType<typeof mediaContent> | null) => ({ name: "Intro", role: "intro" as const, durationSec: 3, makeDefault: true, kind: "image" as const, text: textContent(colors, null), media });

    test("a new pick leaves uploads out, keeps generated images, and Upload opens the upgrade instead of a file picker", () => {
      const html = render({ draft: imageDraft(null), context: context({ assets: [uploaded, generated], uploadLock }) });
      expect(html).not.toContain('aria-label="Use My photo"');
      expect(html).toContain('aria-label="Use AI frame"');
      expect(html).toContain('aria-label="Upload an image (plan upgrade needed)"');
      expect(html).not.toContain('type="file"');
    });

    test("the upload the scene already shows stays in the picker and keeps displaying", () => {
      const html = render({ draft: imageDraft(mediaContent(uploaded, "#000000")), context: context({ assets: [uploaded, generated], uploadLock }) });
      expect(html).toContain('aria-label="Use My photo"');
      expect(html).toContain('aria-pressed="true"');
    });

    test("with nothing left to pick the plan's own message says why", () => {
      const html = render({ draft: imageDraft(null), context: context({ assets: [uploaded], uploadLock }) });
      expect(html).toContain("Uploads are on Pro.");
    });

    test("with the entitlement the picker offers every file and a real upload", () => {
      const html = render({ draft: imageDraft(null), context: context({ assets: [uploaded, generated] }) });
      expect(html).toContain('aria-label="Use My photo"');
      expect(html).toContain('type="file"');
    });
  });

  test("Image with nothing picked asks for one; a video scene plays its first seconds with its sound kept", () => {
    expect(render({ draft: { name: "Intro", role: "intro", durationSec: 3, makeDefault: true, kind: "image", text: textContent(colors, null), media: null } })).toContain("Pick or upload an image");
    const html = render({ draft: { name: "Outro", role: "outro", durationSec: 5, makeDefault: false, kind: "video", text: textContent(colors, null), media: mediaContent(video, "#000000") } });
    expect(html).toContain('aria-label="Use Reel"');
    expect(html).toContain("Plays the first");
    expect(html).toContain("Keep its sound");
  });

  test("on a plan without defaults the switch is replaced by the upgrade notice; an inline scene has neither", () => {
    const html = render({ context: context({ canManageDefaults: false, defaultsNotice: { message: "Default intros and outros are on Business.", upgrade: { tier: "business", headline: "Upgrade" } } }) });
    expect(html).not.toContain("Use on every new clip");
    expect(html).toContain("Default intros and outros are on Business.");
    const inline = render({ draft: { name: "Mid", role: "inline", durationSec: 3, makeDefault: false, kind: "text", text: textContent(colors, null), media: null } });
    expect(inline).not.toContain("Use on every new clip");
  });

  test("editing keeps the scene's kind: no kind switch", () => {
    expect(render({ isNew: false })).not.toContain('aria-label="Scene content"');
  });
});

describe("a finished upload", () => {
  test("selects itself only when no choice was made since it started", async () => {
    const { SceneChoiceClock } = await import("./scene-dialog");
    const clock = new SceneChoiceClock();
    const untouched = clock.choose();
    expect(clock.isLatest(untouched)).toBe(true);
    // Picked another image while this one was checked.
    clock.choose();
    expect(clock.isLatest(untouched)).toBe(false);
  });

  test("returning to the choice it started from still counts as a newer choice", async () => {
    const { SceneChoiceClock } = await import("./scene-dialog");
    const clock = new SceneChoiceClock();
    clock.choose(); // image A selected
    const upload = clock.choose(); // the upload starts from A
    clock.choose(); // B
    clock.choose(); // A again, on purpose
    expect(clock.isLatest(upload)).toBe(false);
  });

  test("a newer upload wins over an older one", async () => {
    const { SceneChoiceClock } = await import("./scene-dialog");
    const clock = new SceneChoiceClock();
    const first = clock.choose();
    const second = clock.choose();
    expect([clock.isLatest(first), clock.isLatest(second)]).toEqual([false, true]);
  });
});
