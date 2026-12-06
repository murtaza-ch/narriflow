import { describe, expect, test } from "bun:test";
import { DEFAULT_CAPTION_PRESET } from "./caption-preset";
import { brandTemplateSnapshotSchema } from "./brand-template";
import {
  brandFontFinalizeSchema,
  brandLogoSchema,
  brandProfileSnapshotSchema,
  brandVisualIdentitySchema,
  presignBrandLogoSchema,
  brandFontUploadSchema,
  brandProfileCreateSchema,
  brandProfileMembershipSchema,
  brandProfileProjectApplicationSchema,
  brandProfileUpdateSchema,
  visualAssetFinalizeSchema,
  visualAssetUploadSchema,
} from "./brand-profile";
import { DEFAULT_LAYOUT_PREFERENCES } from "./scene-layout";

const fingerprint = "a".repeat(64);

describe("Brand Profile contracts", () => {
  test("normalizes identity and voice guidance at creation", () => {
    const parsed = brandProfileCreateSchema.parse({
      name: "  Northstar Coffee  ",
      slug: "northstar-coffee",
      identity: { primaryColor: "#102A43", secondaryColor: "#F0B429" },
      voice: {
        audience: "Independent café owners",
        tone: ["warm", "specific"],
        preferredTerms: ["coffee bar"],
        blockedTerms: ["cheap"],
        hashtagGuidance: "Use two local tags",
      },
    });
    expect(parsed.name).toBe("Northstar Coffee");
    expect(parsed.voice?.tone).toEqual(["warm", "specific"]);
  });

  test("requires optimistic concurrency on profile updates", () => {
    expect(() => brandProfileUpdateSchema.parse({ name: "New name" })).toThrow();
    expect(brandProfileUpdateSchema.parse({ revision: 4, name: "New name" }).revision).toBe(4);
  });

  test("a profile update that omits the approval rule leaves it unset", () => {
    expect(brandProfileUpdateSchema.parse({ revision: 4, name: "New name" })).not.toHaveProperty("approvalRule");
    expect(brandProfileUpdateSchema.parse({ revision: 4, approvalRule: "approval_required" }).approvalRule).toBe("approval_required");
  });

  test("accepts supported visual uploads and rejects SVG", () => {
    expect(visualAssetUploadSchema.parse({ contentType: "video/quicktime", sizeBytes: 2048 }).contentType).toBe("video/quicktime");
    expect(() => visualAssetUploadSchema.parse({ contentType: "image/svg+xml", sizeBytes: 2048 })).toThrow();
    expect(visualAssetFinalizeSchema.parse({
      key: "workspaces/4d119c8d-acde-4d95-82a4-0e61210e61db/visual-assets/logo.webp",
      contentType: "image/webp",
      sizeBytes: 2048,
      fingerprint,
      title: "Primary logo",
    }).fingerprint).toBe(fingerprint);
  });

  test("provenance is server-owned: a finalize defaults to uploaded, accepts the uploaded literal and refuses generated", () => {
    const body = { key: "workspaces/w/visual-assets/a.png", contentType: "image/png", sizeBytes: 2048, fingerprint, title: "Hero" };
    expect(visualAssetFinalizeSchema.parse(body).provenance).toBe("uploaded");
    expect(visualAssetFinalizeSchema.parse({ ...body, provenance: "uploaded" }).provenance).toBe("uploaded");
    expect(visualAssetFinalizeSchema.safeParse({ ...body, provenance: "generated" }).success).toBe(false);
    expect(visualAssetFinalizeSchema.safeParse({ ...body, provenance: "extracted_frame" }).success).toBe(false);
  });

  test("requires font licensing and supports bounded font formats", () => {
    expect(() => brandFontUploadSchema.parse({ contentType: "font/ttf", sizeBytes: 1024, licenseConfirmed: false })).toThrow();
    expect(brandFontFinalizeSchema.parse({
      key: "workspaces/4d119c8d-acde-4d95-82a4-0e61210e61db/brand-fonts/display.woff2",
      contentType: "font/woff2",
      sizeBytes: 1024,
      fingerprint,
      licenseConfirmed: true,
    }).contentType).toBe("font/woff2");
  });

  test("the identity owns one logo with the template's old bounds, and no asset-id keys", () => {
    expect(brandVisualIdentitySchema.parse({}).logo).toBeNull();
    const logo = brandLogoSchema.parse({ storageKey: "workspaces/w/brand-logos/k.svg" });
    expect(logo).toEqual({ storageKey: "workspaces/w/brand-logos/k.svg", position: "bot-right", opacity: 80, scalePct: 15, center: null });
    expect(brandVisualIdentitySchema.parse({ logo: { ...logo, position: "top-left", opacity: 10, scalePct: 40 } }).logo?.position).toBe("top-left");
    expect(brandVisualIdentitySchema.parse({ logo: { ...logo, center: { xPct: 42.5, yPct: 8 } } }).logo?.center).toEqual({ xPct: 42.5, yPct: 8 });
    for (const bad of [{ opacity: 9 }, { opacity: 101 }, { scalePct: 4 }, { scalePct: 41 }, { position: "middle" }, { storageKey: "" }, { extra: true }, { center: { xPct: -1, yPct: 50 } }, { center: { xPct: 50, yPct: 101 } }]) {
      expect(brandVisualIdentitySchema.safeParse({ logo: { ...logo, ...bad } }).success).toBe(false);
    }
    expect(brandVisualIdentitySchema.safeParse({ primaryLogoAssetId: null }).success).toBe(false);
    expect(brandVisualIdentitySchema.safeParse({ alternateLogoAssetId: null }).success).toBe(false);
  });

  test("a logo upload accepts PNG, SVG, JPEG and WebP up to 2 MB", () => {
    for (const contentType of ["image/png", "image/svg+xml", "image/jpeg", "image/webp"]) {
      expect(presignBrandLogoSchema.safeParse({ contentType, sizeBytes: 2 * 1024 * 1024 }).success).toBe(true);
    }
    expect(presignBrandLogoSchema.safeParse({ contentType: "image/gif", sizeBytes: 10 }).success).toBe(false);
    expect(presignBrandLogoSchema.safeParse({ contentType: "image/png", sizeBytes: 2 * 1024 * 1024 + 1 }).success).toBe(false);
  });

  test("a frozen profile snapshot carries a logo-only style: no template, the profile's logo", () => {
    const style = brandTemplateSnapshotSchema.parse({
      templateId: null,
      captionPreset: DEFAULT_CAPTION_PRESET,
      logoStorageKey: "workspaces/w/brand-logos/k.png",
      logoPosition: "top-right",
      logoOpacity: 70,
      logoScalePct: 12,
      primaryColor: "#FFFFFF",
      secondaryColor: "#00FF88",
      accentColor: null,
    });
    const snapshot = brandProfileSnapshotSchema.parse({
      version: 1,
      profileId: "4d119c8d-acde-4d95-82a4-0e61210e61db",
      profileRevision: 2,
      name: "Acme",
      identity: { logo: { storageKey: "workspaces/w/brand-logos/k.png", position: "top-right", opacity: 70, scalePct: 12 } },
      voice: {},
      approvalRule: "none",
      style,
      audio: { music: [], sfx: [] },
    });
    expect(snapshot.style).toEqual(style);
    // A snapshot written before the migration rewrote its identity no longer parses.
    expect(brandProfileSnapshotSchema.safeParse({ ...snapshot, identity: { ...snapshot.identity, primaryLogoAssetId: null } }).success).toBe(false);
  });

  test("uses typed profile membership roles", () => {
    expect(() => brandProfileMembershipSchema.parse({ kind: "asset", resourceId: "4d119c8d-acde-4d95-82a4-0e61210e61db", role: "logo", position: 0 })).toThrow();
    expect(brandProfileMembershipSchema.parse({ kind: "font", resourceId: "4d119c8d-acde-4d95-82a4-0e61210e61db", role: "display", position: 0 }).role).toBe("display");
    expect(() => brandProfileMembershipSchema.parse({ kind: "font", resourceId: "4d119c8d-acde-4d95-82a4-0e61210e61db", role: "logo", position: 0 })).toThrow();
  });

  test("strictly validates project profile application identifiers", () => {
    const input = {
      projectId: "f9f090ac-fb8f-4d6a-a9d7-c30f1283d98d",
      profileId: "31a08ed5-b5ec-4caf-aeb7-458c3226797e",
      templateId: null,
    };
    expect(brandProfileProjectApplicationSchema.parse(input)).toEqual(input);
    expect(() =>
      brandProfileProjectApplicationSchema.parse({
        ...input,
        profileId: "not-a-profile-id",
      }),
    ).toThrow();
  });

  test("a profile update keeps the stored layout unless it sends one", () => {
    expect(brandProfileUpdateSchema.parse({ revision: 2, name: "Acme" })).not.toHaveProperty("layout");
    expect(brandProfileCreateSchema.parse({ name: "Acme" })).not.toHaveProperty("layout");
    const layout = { ...DEFAULT_LAYOUT_PREFERENCES, "9:16": { layouts: ["split", "fill"], fitCrop: "1:1" } };
    expect(brandProfileUpdateSchema.parse({ revision: 2, layout }).layout?.["9:16"]).toEqual({ layouts: ["split", "fill"], fitCrop: "1:1" });
  });

  test("a profile layout must be offered for its ratio and keep one layout", () => {
    const withRow = (row: unknown) => ({ revision: 2, layout: { ...DEFAULT_LAYOUT_PREFERENCES, "16:9": row } });
    expect(brandProfileUpdateSchema.safeParse(withRow({ layouts: ["split"], fitCrop: "original" })).success).toBe(false);
    expect(brandProfileUpdateSchema.safeParse(withRow({ layouts: [], fitCrop: "original" })).success).toBe(false);
    expect(brandProfileUpdateSchema.safeParse(withRow({ layouts: ["fit"], fitCrop: "1:1" })).success).toBe(false);
    expect(brandProfileUpdateSchema.safeParse(withRow({ layouts: ["fit"], fitCrop: "4:3" })).success).toBe(true);
  });

  test("a snapshot frozen before kits had layouts reads as the default layouts", () => {
    const snapshot = {
      version: 1,
      profileId: "4d119c8d-acde-4d95-82a4-0e61210e61db",
      profileRevision: 2,
      name: "Acme",
      identity: {},
      voice: {},
      approvalRule: "none",
      style: null,
      audio: { music: [], sfx: [] },
    };
    expect(brandProfileSnapshotSchema.parse(snapshot).layout).toEqual(DEFAULT_LAYOUT_PREFERENCES);
  });
});
