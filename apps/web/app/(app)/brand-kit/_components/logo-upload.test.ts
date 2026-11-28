import { describe, expect, test } from "bun:test";
import type { BrandVisualIdentity } from "@narriflow/validators";
import { createLogoUploader, type LogoUploadDeps } from "./logo-upload";

const base: BrandVisualIdentity = { primaryColor: "#FFFFFF", secondaryColor: "#111522", accentColor: null, logo: null };
const placement = { position: "bot-right", opacity: 80, scalePct: 15 } as const;

/** Uploads whose PUTs finish when the test says. */
function harness() {
  const puts = new Map<string, () => void>();
  const shown: Array<{ url: string; key: string | null } | null> = [];
  const saved: BrandVisualIdentity[] = [];
  const notes: string[] = [];
  const deps: LogoUploadDeps = {
    presign: async ({ contentType }) => ({ key: `pending-uploads/brand-logos/workspaces/w/${puts.size}`, uploadUrl: `https://upload.test/${puts.size}`, contentType }),
    put: (uploadUrl) => new Promise((resolve) => puts.set(uploadUrl, () => resolve(new Response(null, { status: 200 })))),
    showLocalLogo: (logo) => void shown.push(logo),
    editIdentity: async (change) => {
      saved.push(change(base));
      return true;
    },
    objectUrl: (file) => `blob:${file.name}`,
    notify: (title) => void notes.push(title),
  };
  const upload = createLogoUploader(() => deps, placement);
  const settle = async () => {
    for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
  };
  return { upload, puts, shown, saved, notes, settle };
}

const png = (name: string) => new File(["x"], name, { type: "image/png" });

describe("logo uploads", () => {
  test("the latest drop wins when the first upload finishes last", async () => {
    const { upload, puts, shown, saved, settle } = harness();
    const first = upload(png("a.png"));
    await settle();
    const second = upload(png("b.png"));
    await settle();
    puts.get("https://upload.test/1")!();
    await settle();
    puts.get("https://upload.test/0")!();
    await Promise.all([first, second]);
    expect(saved.map((identity) => identity.logo?.storageKey)).toEqual(["pending-uploads/brand-logos/workspaces/w/1"]);
    expect(shown.at(-1)).toEqual({ url: "blob:b.png", key: "pending-uploads/brand-logos/workspaces/w/1" });
  });

  test("a refused file never cancels the upload in flight", async () => {
    const { upload, puts, saved, notes, settle } = harness();
    const first = upload(png("a.png"));
    await settle();
    await upload(new File(["x"], "a.gif", { type: "image/gif" }));
    puts.get("https://upload.test/0")!();
    await first;
    expect(notes).toEqual(["Use a PNG, SVG, JPEG or WebP file"]);
    expect(saved.map((identity) => identity.logo)).toEqual([{ ...placement, storageKey: "pending-uploads/brand-logos/workspaces/w/0" }]);
  });
});
