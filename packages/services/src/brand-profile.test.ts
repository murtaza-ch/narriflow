import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { brandProfileSnapshotSchema, brandTemplateSnapshotSchema, DEFAULT_CAPTION_PRESET } from "@narriflow/validators";
import type { BrandActorScope } from "./brand-ownership";
import {
  BrandProfileLogoError,
  BrandProfileMembershipError,
  BrandProfileService,
  brandAudioSnapshot,
  buildBrandProfileSnapshot,
  effectiveBrandStyle,
  isOwnedBrandLogoKey,
  resolveProfileStyleSelection,
} from "./brand-profile.service";
import * as storage from "./r2-storage";

const profile = {
  id: "4d119c8d-acde-4d95-82a4-0e61210e61db",
  name: "Northstar",
  revision: 3,
  visualIdentity: { primaryColor: "#102A43" },
  voiceGuidance: { tone: ["warm"] },
  approvalRule: "approval_required",
};

const template = {
  id: "e521bff1-8f56-43da-9868-1adf1d42dc5d",
  captionPreset: DEFAULT_CAPTION_PRESET,
  primaryColor: "#102A43",
  secondaryColor: "#F0B429",
  accentColor: null,
  title: null,
};

describe("Brand Profile project resolution", () => {
  test("freezes versioned identity and the selected style preset", () => {
    expect(buildBrandProfileSnapshot(profile, template, brandAudioSnapshot([]))).toMatchObject({
      version: 1,
      profileId: "4d119c8d-acde-4d95-82a4-0e61210e61db",
      profileRevision: 3,
      name: "Northstar",
      style: { templateId: "e521bff1-8f56-43da-9868-1adf1d42dc5d" },
    });
  });

  test("explicit profile selection requires the optional template to be a member", () => {
    expect(resolveProfileStyleSelection({ requestedTemplateId: null, defaultTemplateId: "e521bff1-8f56-43da-9868-1adf1d42dc5d", memberTemplateIds: ["e521bff1-8f56-43da-9868-1adf1d42dc5d"] })).toBe("e521bff1-8f56-43da-9868-1adf1d42dc5d");
    expect(() => resolveProfileStyleSelection({ requestedTemplateId: "other", defaultTemplateId: "e521bff1-8f56-43da-9868-1adf1d42dc5d", memberTemplateIds: ["e521bff1-8f56-43da-9868-1adf1d42dc5d"] })).toThrow();
  });
});

const track = (id: string, kind: "music" | "sfx", title: string, deletedAt: Date | null = null) => ({
  audio: { id, kind, title, durationSec: 12.5, deletedAt },
});
const MUSIC_A = "b2f1b0c4-7a33-4c25-9d54-1ef3a8c1a001";
const MUSIC_B = "b2f1b0c4-7a33-4c25-9d54-1ef3a8c1a002";
const SFX_A = "b2f1b0c4-7a33-4c25-9d54-1ef3a8c1a003";

describe("Brand Profile audio snapshot", () => {
  test("splits live tracks by kind in attachment order and drops deleted ones", () => {
    const audio = brandAudioSnapshot([
      track(MUSIC_A, "music", "Theme"),
      track(SFX_A, "sfx", "Whoosh"),
      track(MUSIC_B, "music", "Gone", new Date()),
    ]);
    expect(audio).toEqual({
      music: [{ assetId: MUSIC_A, title: "Theme", durationSec: 12.5 }],
      sfx: [{ assetId: SFX_A, title: "Whoosh", durationSec: 12.5 }],
    });
  });

  test("keeps titles inside the snapshot contract", () => {
    const audio = brandAudioSnapshot([
      track(MUSIC_A, "music", "  "),
      track(MUSIC_B, "music", "x".repeat(300)),
    ]);
    expect(audio.music.map((entry) => entry.title.length)).toEqual([8, 120]);
  });

  test("is frozen into the Project snapshot, which parses back; a profile with no audio freezes empty lists", () => {
    const audio = brandAudioSnapshot([track(MUSIC_A, "music", "Theme")]);
    const snapshot = buildBrandProfileSnapshot(profile, template, audio);
    expect(brandProfileSnapshotSchema.parse(snapshot).audio).toEqual(audio);
    const { audio: _omitted, ...withoutAudio } = snapshot;
    expect(brandProfileSnapshotSchema.safeParse(withoutAudio).success).toBe(false);
    expect(buildBrandProfileSnapshot(profile, template, brandAudioSnapshot([])).audio).toEqual({ music: [], sfx: [] });
  });
});

const WORKSPACE = "6a8f6e3c-1111-4c4c-8d8d-000000000001";
const OTHER_WORKSPACE = "6a8f6e3c-1111-4c4c-8d8d-000000000002";
const OWNER = "6a8f6e3c-1111-4c4c-8d8d-000000000003";
const scope: BrandActorScope = {
  actorUserId: OWNER,
  workspaceId: WORKSPACE,
  workspaceOwnerUserId: OWNER,
  role: "owner",
  status: "active",
  pricingTier: "business",
  isPersonalWorkspace: false,
};
const ownKey = `workspaces/${WORKSPACE}/brand-logos/0b6b1a2e-6a7f-4f0e-9d3c-5a1e2b3c4d5e.svg`;
const logo = { storageKey: ownKey, position: "top-left" as const, opacity: 60, scalePct: 20 };
const identityWith = (value: typeof logo | null) => ({ primaryColor: "#102A43", secondaryColor: "#F0B429", accentColor: null, logo: value });

describe("the effective brand style", () => {
  test("a look with the profile's logo: captions from the look, logo from the profile", () => {
    const style = effectiveBrandStyle(template, logo)!;
    expect(style).toMatchObject({ templateId: template.id, captionPreset: DEFAULT_CAPTION_PRESET, logoStorageKey: ownKey, logoPosition: "top-left", logoOpacity: 60, logoScalePct: 20 });
    expect(brandTemplateSnapshotSchema.parse(style)).toEqual(style);
  });

  test("a logo and no look still freezes a style: no template, the no-template look, the logo", () => {
    const style = effectiveBrandStyle(null, logo)!;
    expect(style).toMatchObject({ templateId: null, captionPreset: DEFAULT_CAPTION_PRESET, title: null, accentColor: null, logoStorageKey: ownKey });
    expect(brandTemplateSnapshotSchema.parse(style)).toEqual(style);
  });

  test("neither look nor logo is no style; a look alone has no logo", () => {
    expect(effectiveBrandStyle(null, null)).toBeNull();
    expect(effectiveBrandStyle(template, null)).toMatchObject({ logoStorageKey: null, logoPosition: "bot-right", logoOpacity: 80, logoScalePct: 15 });
  });

  test("the profile snapshot's style is built from the profile's own logo", () => {
    const snapshot = buildBrandProfileSnapshot({ ...profile, visualIdentity: identityWith(logo) }, null, brandAudioSnapshot([]));
    expect(snapshot.identity.logo).toEqual(logo);
    expect(snapshot.style).toEqual(effectiveBrandStyle(null, logo));
    expect(brandProfileSnapshotSchema.parse(snapshot)).toEqual(snapshot);
  });
});

/** A profile row as resolveForProject reads it, with its memberships. */
function profileRow(visualIdentity: unknown, withLook: boolean) {
  return {
    ...profile,
    approvalRule: "none",
    visualIdentity,
    defaultTemplateId: withLook ? template.id : null,
    templates: withLook ? [{ templateId: template.id, template }] : [],
    audio: [],
  };
}

function serviceWith(prisma: Record<string, unknown>, objects: { exists?: boolean; info?: { contentType: string | null; sizeBytes: number | null } | null } = {}) {
  const service = new BrandProfileService();
  const seen: string[] = [];
  Object.assign(service as unknown as Record<string, unknown>, {
    requirePrisma: () => prisma,
    objectExists: async () => objects.exists ?? true,
    logoObjectInfo: async (key: string) => {
      seen.push(key);
      return objects.info === undefined ? { contentType: "image/svg+xml", sizeBytes: 2048 } : objects.info;
    },
  });
  return { service, seen };
}

describe("Brand Profile project resolution with a logo", () => {
  for (const withLook of [true, false]) {
    test(`${withLook ? "a profile with a look" : "a logo-only profile"} freezes one style into both Project fields`, async () => {
      const { service } = serviceWith({ brandProfile: { findFirst: async () => profileRow(identityWith(logo), withLook) } });
      const resolved = await service.resolveForProject(scope, { profileId: profile.id });
      expect(resolved.templateId).toBe(withLook ? template.id : null);
      expect(resolved.templateSnapshot).toMatchObject({ templateId: withLook ? template.id : null, logoStorageKey: ownKey });
      // Campaign checks compare these as JSON, after a database round trip.
      const stored = JSON.parse(JSON.stringify(resolved));
      expect(JSON.stringify(brandProfileSnapshotSchema.parse(stored.profileSnapshot).style)).toBe(JSON.stringify(brandTemplateSnapshotSchema.parse(stored.templateSnapshot)));
    });
  }

  test("a profile with neither look nor logo freezes no style", async () => {
    const { service } = serviceWith({ brandProfile: { findFirst: async () => profileRow(identityWith(null), false) } });
    const resolved = await service.resolveForProject(scope, { profileId: profile.id });
    expect(resolved.templateSnapshot).toBeNull();
    expect(resolved.profileSnapshot.style).toBeNull();
  });

  test("a logo whose object is gone refuses application", async () => {
    const { service } = serviceWith({ brandProfile: { findFirst: async () => profileRow(identityWith(logo), false) } }, { exists: false });
    await expect(service.resolveForProject(scope, { profileId: profile.id })).rejects.toMatchObject({ code: "brand_profile_asset_missing" });
  });
});

describe("Brand Profile logo admission", () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  test("owner logo keys are this owner's presigned keys only", () => {
    expect(isOwnedBrandLogoKey(scope, ownKey)).toBe(true);
    expect(isOwnedBrandLogoKey(scope, ownKey.replace(WORKSPACE, OTHER_WORKSPACE))).toBe(false);
    expect(isOwnedBrandLogoKey(scope, `workspaces/${WORKSPACE}/visual-assets/0b6b1a2e-6a7f-4f0e-9d3c-5a1e2b3c4d5e.png`)).toBe(false);
    expect(isOwnedBrandLogoKey(scope, `workspaces/${WORKSPACE}/brand-logos/../../${OTHER_WORKSPACE}/brand-logos/x.png`)).toBe(false);
    expect(isOwnedBrandLogoKey({ ...scope, isPersonalWorkspace: true }, `brand-logos/${OWNER}/0b6b1a2e-6a7f-4f0e-9d3c-5a1e2b3c4d5e.png`)).toBe(true);
  });

  test("a create naming another owner's key is refused before anything is stored or signed", async () => {
    const sign = spyOn(storage, "presignDownloadUrl");
    spies.push(sign);
    const touched: string[] = [];
    const { service, seen } = serviceWith(new Proxy({}, { get: (_target, name) => { touched.push(String(name)); return undefined; } }));
    const foreign = { ...logo, storageKey: ownKey.replace(WORKSPACE, OTHER_WORKSPACE) };
    await expect(service.create(scope, { name: "Acme", slug: "acme", identity: identityWith(foreign) })).rejects.toBeInstanceOf(BrandProfileMembershipError);
    expect(seen).toEqual([]);
    expect(touched).toEqual([]);
    expect(sign).not.toHaveBeenCalled();
  });

  test("a PATCH naming another owner's key is refused before it is stored or signed", async () => {
    const sign = spyOn(storage, "presignDownloadUrl");
    spies.push(sign);
    const writes: unknown[] = [];
    const { service, seen } = serviceWith({
      brandProfile: {
        findFirst: async () => ({ visualIdentity: identityWith(null), approvalRule: "none" }),
        updateMany: async (input: unknown) => { writes.push(input); return { count: 1 }; },
      },
    });
    const foreign = { ...logo, storageKey: ownKey.replace(WORKSPACE, OTHER_WORKSPACE) };
    await expect(service.update(scope, profile.id, { revision: 3, identity: identityWith(foreign) })).rejects.toBeInstanceOf(BrandProfileMembershipError);
    expect(seen).toEqual([]);
    expect(writes).toEqual([]);
    expect(sign).not.toHaveBeenCalled();
  });

  for (const [label, info] of [
    ["is missing", null],
    ["is not an image the logo accepts", { contentType: "text/html", sizeBytes: 100 }],
    ["is over 2 MB", { contentType: "image/png", sizeBytes: 3 * 1024 * 1024 }],
  ] as const) {
    test(`an owned key whose object ${label} is refused`, async () => {
      const writes: unknown[] = [];
      const { service, seen } = serviceWith({
        brandProfile: {
          findFirst: async () => ({ visualIdentity: identityWith(null), approvalRule: "none" }),
          updateMany: async (input: unknown) => { writes.push(input); return { count: 1 }; },
        },
      }, { info });
      await expect(service.update(scope, profile.id, { revision: 3, identity: identityWith(logo) })).rejects.toBeInstanceOf(BrandProfileLogoError);
      expect(seen).toEqual([ownKey]);
      expect(writes).toEqual([]);
    });
  }

  test("an owned, verified upload is stored; the logo already on the profile is kept without a check", async () => {
    const writes: Array<{ data: { visualIdentity?: unknown } }> = [];
    let stored: unknown = identityWith(null);
    const { service, seen } = serviceWith({
      brandProfile: {
        findFirst: async () => ({ visualIdentity: stored, approvalRule: "none" }),
        updateMany: async (input: { data: { visualIdentity?: unknown } }) => { writes.push(input); stored = input.data.visualIdentity ?? stored; return { count: 1 }; },
      },
    });
    (service as unknown as { get: () => Promise<unknown> }).get = async () => ({ id: profile.id });
    await service.update(scope, profile.id, { revision: 3, identity: identityWith(logo) });
    expect(writes[0]!.data.visualIdentity).toEqual(identityWith(logo));
    await service.update(scope, profile.id, { revision: 4, identity: identityWith({ ...logo, opacity: 90 }) });
    expect(seen).toEqual([ownKey]);
  });

  test("clearing the logo is cleanup a downgraded plan can still do; moving it is not", async () => {
    const { service } = serviceWith({
      brandProfile: {
        findFirst: async () => ({ visualIdentity: identityWith(logo), approvalRule: "none" }),
        updateMany: async () => ({ count: 1 }),
      },
    });
    (service as unknown as { get: () => Promise<unknown> }).get = async () => ({ id: profile.id });
    const free = { ...scope, pricingTier: "free" };
    await expect(service.update(free, profile.id, { revision: 3, identity: identityWith(null) })).resolves.toEqual({ id: profile.id });
    await expect(service.update(free, profile.id, { revision: 3, identity: identityWith({ ...logo, position: "center" }) })).rejects.toMatchObject({ code: "plan_feature_required" });
    await expect(service.update({ ...free, role: "viewer" }, profile.id, { revision: 3, identity: identityWith(null) })).rejects.toMatchObject({ code: "brand_forbidden" });
  });

  test("the presign issues a fresh key under the owner's logo prefix, on the profile plan", async () => {
    spies.push(spyOn(storage, "isR2Configured").mockReturnValue(true));
    const put = spyOn(storage, "presignSingleUploadUrl").mockResolvedValue("https://upload.test/put");
    spies.push(put);
    const service = new BrandProfileService();
    const first = await service.presignLogoUpload(scope, { contentType: "image/svg+xml", sizeBytes: 2048 });
    const second = await service.presignLogoUpload(scope, { contentType: "image/png", sizeBytes: 2048 });
    expect(isOwnedBrandLogoKey(scope, first.key)).toBe(true);
    expect(first.key.endsWith(".svg")).toBe(true);
    expect(second.key).not.toBe(first.key);
    expect(put).toHaveBeenCalledWith({ key: first.key, contentType: "image/svg+xml" });
    await expect(service.presignLogoUpload({ ...scope, pricingTier: "free" }, { contentType: "image/png", sizeBytes: 2048 })).rejects.toMatchObject({ code: "plan_feature_required" });
    await expect(service.presignLogoUpload({ ...scope, role: "viewer" }, { contentType: "image/png", sizeBytes: 2048 })).rejects.toMatchObject({ code: "brand_forbidden" });
  });
});
