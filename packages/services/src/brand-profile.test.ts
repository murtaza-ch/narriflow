import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { brandProfileSnapshotSchema, brandTemplateSnapshotSchema, DEFAULT_CAPTION_PRESET, DEFAULT_LAYOUT_PREFERENCES, type BrandLogo } from "@narriflow/validators";
import { PENDING_UPLOADS_PREFIX, type BrandActorScope } from "./brand-ownership";
import {
  BrandProfileLogoError,
  BrandProfileMembershipError,
  BrandProfileService,
  brandAudioSnapshot,
  buildBrandProfileSnapshot,
  effectiveBrandStyle,
  brandLogoKeyKind,
  logoBytesMatchType,
  resolveProfileStyleSelection,
  brandProfileSlugBase,
  firstFreeSlug,
} from "./brand-profile.service";
import { brandProfileCreateSchema } from "@narriflow/validators";
import { createOperationReceiptExecutor, operationFingerprint, type OperationReceipt } from "./operation-receipt";
import * as receiptRuntime from "./operation-receipt-runtime";
import * as prismaModule from "./require-prisma";
import { workspaceService } from "./workspace.service";
import { analyticsService } from "./analytics.service";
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

describe("Brand Profile layout", () => {
  const portraitSplitOnly = { ...DEFAULT_LAYOUT_PREFERENCES, "9:16": { layouts: ["split"], fitCrop: "1:1" } };

  test("a kit never edited freezes the default layouts; an edited one freezes its own", () => {
    expect(buildBrandProfileSnapshot({ ...profile, layoutPreferences: null }, template, brandAudioSnapshot([])).layout).toEqual(DEFAULT_LAYOUT_PREFERENCES);
    const snapshot = buildBrandProfileSnapshot({ ...profile, layoutPreferences: portraitSplitOnly }, template, brandAudioSnapshot([]));
    expect(brandProfileSnapshotSchema.parse(JSON.parse(JSON.stringify(snapshot))).layout).toEqual(portraitSplitOnly);
  });

  test("a PATCH writes the layout only when it sends one", async () => {
    const writes: Array<{ data: Record<string, unknown> }> = [];
    const service = new BrandProfileService();
    Object.assign(service as unknown as Record<string, unknown>, {
      requirePrisma: () => withKitChecks({
        brandProfile: {
          findFirst: async () => ({ visualIdentity: {}, approvalRule: "none" }),
          updateMany: async (input: { data: Record<string, unknown> }) => {
            writes.push(input);
            return { count: 1 };
          },
        },
      }),
      get: async () => ({ id: profile.id }),
    });
    await service.update(scope, profile.id, { revision: 3, name: "Renamed" });
    await service.update(scope, profile.id, { revision: 4, layout: portraitSplitOnly });
    expect(writes[0]!.data).not.toHaveProperty("layoutPreferences");
    expect(writes[1]!.data.layoutPreferences).toEqual(portraitSplitOnly);
    // A layout edit is brand work, not cleanup: a plan without brand kits cannot make it.
    await expect(service.update({ ...scope, pricingTier: "free" }, profile.id, { revision: 5, layout: portraitSplitOnly })).rejects.toMatchObject({ code: "plan_feature_required" });
  });
});

const WORKSPACE = "6a8f6e3c-1111-4c4c-8d8d-000000000001";
const OTHER_WORKSPACE = "6a8f6e3c-1111-4c4c-8d8d-000000000002";
const OTHER_OWNER = "6a8f6e3c-1111-4c4c-8d8d-000000000004";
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
const uploadKey = `pending-uploads/brand-logos/workspaces/${WORKSPACE}/7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f.svg`;
const logo = { storageKey: ownKey, position: "top-left" as const, opacity: 60, scalePct: 20, center: null };
const identityWith = (value: BrandLogo | null) => ({ primaryColor: "#102A43", secondaryColor: "#F0B429", accentColor: null, logo: value });

/**
 * What the kit check reads and writes around an edit: the owner's live kits (the profile under test,
 * unless `kits` says otherwise), the default, and the one `editedAt` write, recorded in `edited`.
 * `$transaction` runs on the same fake, so an edit and its check see one client.
 */
function withKitChecks(prisma: Record<string, any>, kits: Array<{ id: string; editedAt: Date }> = [{ id: profile.id, editedAt: new Date(0) }], defaultId: string | null = null, onEdited: () => void = () => {}) {
  const edited: string[][] = [];
  const db: Record<string, any> = {
    ...prisma,
    $queryRaw: prisma.$queryRaw ?? (async () => []),
    brandProfile: {
      findMany: async () => kits,
      ...prisma.brandProfile,
      updateMany: async (args: { where: { id: { in?: string[] } | string }; data: Record<string, unknown> }) => {
        if (Object.keys(args.data).length === 1 && "editedAt" in args.data) {
          edited.push((args.where.id as { in: string[] }).in);
          onEdited();
          return { count: 1 };
        }
        return prisma.brandProfile?.updateMany ? prisma.brandProfile.updateMany(args) : { count: 1 };
      },
    },
    workspace: { findUnique: async () => ({ defaultBrandProfileId: defaultId }), ...prisma.workspace },
    user: { findUnique: async () => ({ defaultBrandProfileId: defaultId }), ...prisma.user },
  };
  db.$transaction = prisma.$transaction ?? (async (run: (client: unknown) => Promise<unknown>) => run(db));
  return Object.assign(db, { edited });
}

describe("the effective brand style", () => {
  test("a look with the profile's logo: captions from the look, logo from the profile", () => {
    const style = effectiveBrandStyle(template, logo)!;
    expect(style).toMatchObject({ templateId: template.id, captionPreset: DEFAULT_CAPTION_PRESET, logoStorageKey: ownKey, logoPosition: "top-left", logoOpacity: 60, logoScalePct: 20 });
    expect(brandTemplateSnapshotSchema.parse(style)).toEqual(style);
  });

  test("a free logo centre freezes into the style", () => {
    const style = effectiveBrandStyle(template, { ...logo, center: { xPct: 25, yPct: 60 } })!;
    expect(style.logoCenter).toEqual({ xPct: 25, yPct: 60 });
    expect(effectiveBrandStyle(template, logo)!.logoCenter).toBeNull();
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

const SVG_BYTES = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');

type FakeObject = { contentType: string | null; sizeBytes: number | null; etag: string | null; bytes: Uint8Array };

/** A logo store holding `objects`; records every call. */
function fakeLogoStorage(objects: Record<string, FakeObject>) {
  const calls: string[] = [];
  const copies: Array<{ sourceKey: string; destinationKey: string; etag: string }> = [];
  return {
    calls,
    copies,
    storage: {
      head: async (key: string) => {
        calls.push(`head ${key}`);
        const object = objects[key];
        return object ? { contentType: object.contentType, sizeBytes: object.sizeBytes, etag: object.etag } : null;
      },
      readPrefix: async (key: string, etag: string) => {
        calls.push(`read ${key}`);
        const object = objects[key];
        if (!object || object.etag !== etag) throw new Error("PreconditionFailed");
        return object.bytes.subarray(0, 16);
      },
      copy: async (sourceKey: string, destinationKey: string, etag: string) => {
        calls.push(`copy ${sourceKey}`);
        if (objects[sourceKey]?.etag !== etag) throw new Error("PreconditionFailed");
        copies.push({ sourceKey, destinationKey, etag });
      },
    },
  };
}

const uploadedSvg = (): Record<string, FakeObject> => ({
  [uploadKey]: { contentType: "image/svg+xml", sizeBytes: 2048, etag: '"e1"', bytes: SVG_BYTES },
});

function serviceWith(prisma: Record<string, unknown>, objects: Record<string, FakeObject> = uploadedSvg()) {
  const service = new BrandProfileService();
  const logo = fakeLogoStorage(objects);
  Object.assign(service as unknown as Record<string, unknown>, {
    requirePrisma: () => prisma,
    logoStorage: logo.storage,
  });
  return { service, calls: logo.calls, copies: logo.copies };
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

  test("a deleted default look is never applied: the profile resolves with its logo alone", async () => {
    const row = profileRow(identityWith(logo), true);
    const deleted = { ...row, templates: [{ templateId: template.id, template: { ...template, deletedAt: new Date("2026-11-28T00:00:00Z") } }] };
    const { service } = serviceWith({ brandProfile: { findFirst: async () => deleted } });
    const resolved = await service.resolveForProject(scope, { profileId: profile.id });
    expect(resolved.templateId).toBeNull();
    expect(resolved.templateSnapshot).toEqual(effectiveBrandStyle(null, logo));
    // Naming the deleted look outright is refused, as for any look the profile does not hold.
    await expect(service.resolveForProject(scope, { profileId: profile.id, templateId: template.id })).rejects.toBeInstanceOf(BrandProfileMembershipError);
  });

  test("intake makes no storage call: a logo whose object is gone is still frozen, and render omits it", async () => {
    const head = spyOn(storage, "headObject").mockRejectedValue(new Error("NotFound"));
    try {
      const { service, calls } = serviceWith({ brandProfile: { findFirst: async () => profileRow(identityWith(logo), false) } }, {});
      const resolved = await service.resolveForProject(scope, { profileId: profile.id });
      expect(resolved.templateSnapshot).toMatchObject({ logoStorageKey: ownKey });
      expect(calls).toEqual([]);
      expect(head).not.toHaveBeenCalled();
    } finally {
      head.mockRestore();
    }
  });
});

describe("logo signatures", () => {
  const bytes = (...values: number[]) => Uint8Array.from(values);
  const text = (value: string) => new TextEncoder().encode(value);
  test("each declared type needs its own signature", () => {
    expect(logoBytesMatchType("image/png", bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0))).toBe(true);
    expect(logoBytesMatchType("image/png", bytes(0x89, 0x50, 0x4e, 0x47))).toBe(false);
    expect(logoBytesMatchType("image/jpeg", bytes(0xff, 0xd8, 0xff, 0xe0))).toBe(true);
    expect(logoBytesMatchType("image/jpeg", bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toBe(false);
    expect(logoBytesMatchType("image/webp", text("RIFF\x10\x00\x00\x00WEBPVP8 "))).toBe(true);
    expect(logoBytesMatchType("image/webp", text("RIFF\x10\x00\x00\x00WAVEfmt "))).toBe(false);
  });

  test("an SVG starts with < after an optional BOM and whitespace", () => {
    expect(logoBytesMatchType("image/svg+xml", text("<?xml version"))).toBe(true);
    expect(logoBytesMatchType("image/svg+xml", text("\uFEFF \n\t<svg"))).toBe(true);
    expect(logoBytesMatchType("image/svg+xml", text("  hello <svg"))).toBe(false);
    expect(logoBytesMatchType("image/svg+xml", text(" ".repeat(16)))).toBe(false);
    expect(logoBytesMatchType("image/svg+xml", bytes())).toBe(false);
  });
});

describe("Brand Profile logo attachment", () => {
  const spies: Array<{ mockRestore: () => void }> = [];
  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  /** A profile row PATCH reads and writes, starting from `initial`. */
  function patchablePrisma(initial: unknown) {
    const writes: Array<{ data: { visualIdentity?: unknown } }> = [];
    let stored = initial;
    return {
      writes,
      prisma: withKitChecks({
        brandProfile: {
          findFirst: async () => ({ visualIdentity: stored, approvalRule: "none" }),
          updateMany: async (input: { data: { visualIdentity?: unknown } }) => {
            writes.push(input);
            stored = input.data.visualIdentity ?? stored;
            return { count: 1 };
          },
        },
      }),
    };
  }

  test("an owner's keys are upload keys or attached keys; nothing else is", () => {
    const personal = { ...scope, isPersonalWorkspace: true };
    const id = "0b6b1a2e-6a7f-4f0e-9d3c-5a1e2b3c4d5e";
    expect(uploadKey.startsWith(PENDING_UPLOADS_PREFIX)).toBe(true);
    expect(brandLogoKeyKind(scope, uploadKey)).toBe("upload");
    expect(brandLogoKeyKind(scope, ownKey)).toBe("attached");
    expect(brandLogoKeyKind(scope, ownKey.replace(WORKSPACE, OTHER_WORKSPACE))).toBeNull();
    expect(brandLogoKeyKind(scope, uploadKey.replace(WORKSPACE, OTHER_WORKSPACE))).toBeNull();
    expect(brandLogoKeyKind(scope, `workspaces/${WORKSPACE}/visual-assets/${id}.png`)).toBeNull();
    expect(brandLogoKeyKind(scope, `workspaces/${WORKSPACE}/brand-logos/../../${OTHER_WORKSPACE}/brand-logos/x.png`)).toBeNull();
    expect(brandLogoKeyKind(scope, `pending-uploads/brand-logos/workspaces/${WORKSPACE}/../${OTHER_WORKSPACE}/${id}.png`)).toBeNull();
    // The old in-owner upload layout and a pending key nested in an attached prefix are neither kind.
    expect(brandLogoKeyKind(scope, `workspaces/${WORKSPACE}/brand-logos/uploads/${id}.svg`)).toBeNull();
    expect(brandLogoKeyKind(scope, `workspaces/${WORKSPACE}/brand-logos/${uploadKey}`)).toBeNull();
    expect(brandLogoKeyKind(scope, `pending-uploads/brand-logos/workspaces/${WORKSPACE}/uploads/${id}.svg`)).toBeNull();
    // A workspace's pending key is not its owner's personal one, and the reverse.
    expect(brandLogoKeyKind(scope, `pending-uploads/brand-logos/users/${OWNER}/${id}.png`)).toBeNull();
    expect(brandLogoKeyKind(personal, uploadKey)).toBeNull();
    expect(brandLogoKeyKind(personal, `brand-logos/${OWNER}/${id}.png`)).toBe("attached");
    expect(brandLogoKeyKind(personal, `pending-uploads/brand-logos/users/${OWNER}/${id}.png`)).toBe("upload");
    expect(brandLogoKeyKind(personal, `pending-uploads/brand-logos/users/${OTHER_OWNER}/${id}.png`)).toBeNull();
  });

  test("a create naming another owner's key is refused before anything is stored or signed", async () => {
    const sign = spyOn(storage, "presignDownloadUrl");
    spies.push(sign);
    const touched: string[] = [];
    const { service, calls } = serviceWith(new Proxy({}, { get: (_target, name) => { touched.push(String(name)); return undefined; } }));
    const foreign = { ...logo, storageKey: uploadKey.replace(WORKSPACE, OTHER_WORKSPACE) };
    await expect(service.create(scope, { name: "Acme", slug: "acme", identity: identityWith(foreign) })).rejects.toBeInstanceOf(BrandProfileMembershipError);
    expect(calls).toEqual([]);
    expect(touched).toEqual([]);
    expect(sign).not.toHaveBeenCalled();
  });

  for (const [label, key] of [
    ["another owner's upload key", uploadKey.replace(WORKSPACE, OTHER_WORKSPACE)],
    ["an attached key that is not the profile's logo", ownKey],
  ] as const) {
    test(`a PATCH naming ${label} is refused before it is stored or signed`, async () => {
      const sign = spyOn(storage, "presignDownloadUrl");
      spies.push(sign);
      const { prisma, writes } = patchablePrisma(identityWith(null));
      const { service, calls } = serviceWith(prisma);
      await expect(service.update(scope, profile.id, { revision: 3, identity: identityWith({ ...logo, storageKey: key }) })).rejects.toBeInstanceOf(BrandProfileMembershipError);
      expect(calls).toEqual([]);
      expect(writes).toEqual([]);
      expect(sign).not.toHaveBeenCalled();
    });
  }

  for (const [label, object] of [
    ["is missing", null],
    ["is not an image the logo accepts", { contentType: "text/html", sizeBytes: 100, etag: '"e1"', bytes: SVG_BYTES }],
    ["is over 2 MB", { contentType: "image/png", sizeBytes: 3 * 1024 * 1024, etag: '"e1"', bytes: SVG_BYTES }],
    ["has bytes that are not its declared type", { contentType: "image/png", sizeBytes: 2048, etag: '"e1"', bytes: SVG_BYTES }],
    ["is an SVG that does not start with <", { contentType: "image/svg+xml", sizeBytes: 2048, etag: '"e1"', bytes: new TextEncoder().encode("hello <svg/>") }],
  ] as const) {
    test(`an upload whose object ${label} is refused and nothing is copied`, async () => {
      const { prisma, writes } = patchablePrisma(identityWith(null));
      const { service, copies } = serviceWith(prisma, object ? { [uploadKey]: object } : {});
      await expect(service.update(scope, profile.id, { revision: 3, identity: identityWith({ ...logo, storageKey: uploadKey }) })).rejects.toBeInstanceOf(BrandProfileLogoError);
      expect(copies).toEqual([]);
      expect(writes).toEqual([]);
    });
  }

  test("an upload replaced after its HEAD is refused: read and copy are pinned to the checked ETag", async () => {
    const objects = uploadedSvg();
    const { prisma, writes } = patchablePrisma(identityWith(null));
    const { service, copies } = serviceWith(prisma, objects);
    const head = (service as unknown as { logoStorage: { head: (key: string) => Promise<unknown> } }).logoStorage;
    const original = head.head;
    head.head = async (key) => {
      const info = await original(key);
      objects[uploadKey] = { ...objects[uploadKey]!, etag: '"e2"', bytes: new Uint8Array(16) };
      return info;
    };
    await expect(service.update(scope, profile.id, { revision: 3, identity: identityWith({ ...logo, storageKey: uploadKey }) })).rejects.toBeInstanceOf(BrandProfileLogoError);
    expect(copies).toEqual([]);
    expect(writes).toEqual([]);
  });

  test("a verified upload is stored as a fresh attached copy; the logo already on the profile is kept without a storage call", async () => {
    const { prisma, writes } = patchablePrisma(identityWith(null));
    const { service, calls, copies } = serviceWith(prisma);
    (service as unknown as { get: () => Promise<unknown> }).get = async () => ({ id: profile.id });
    await service.update(scope, profile.id, { revision: 3, identity: identityWith({ ...logo, storageKey: uploadKey }) });
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ sourceKey: uploadKey, etag: '"e1"' });
    const attached = copies[0]!.destinationKey;
    expect(brandLogoKeyKind(scope, attached)).toBe("attached");
    expect(attached).toMatch(new RegExp(`^workspaces/${WORKSPACE}/brand-logos/[0-9a-f-]{36}\\.svg$`));
    expect(attached.endsWith(".svg")).toBe(true);
    expect(writes[0]!.data.visualIdentity).toEqual(identityWith({ ...logo, storageKey: attached }));
    calls.length = 0;
    await service.update(scope, profile.id, { revision: 4, identity: identityWith({ ...logo, storageKey: attached, opacity: 90 }) });
    expect(calls).toEqual([]);
    expect(writes[1]!.data.visualIdentity).toEqual(identityWith({ ...logo, storageKey: attached, opacity: 90 }));
  });

  test("clearing the logo is cleanup a downgraded plan can still do; moving it is not", async () => {
    const { prisma } = patchablePrisma(identityWith(logo));
    const { service } = serviceWith(prisma);
    (service as unknown as { get: () => Promise<unknown> }).get = async () => ({ id: profile.id });
    const free = { ...scope, pricingTier: "free" };
    await expect(service.update(free, profile.id, { revision: 3, identity: identityWith(null) })).resolves.toEqual({ id: profile.id });
    await expect(service.update(free, profile.id, { revision: 3, identity: identityWith({ ...logo, position: "center" }) })).rejects.toMatchObject({ code: "plan_feature_required" });
    await expect(service.update({ ...free, role: "viewer" }, profile.id, { revision: 3, identity: identityWith(null) })).rejects.toMatchObject({ code: "brand_forbidden" });
  });

  test("the presign signs a fresh upload key, never an attached one, on the profile plan", async () => {
    spies.push(spyOn(storage, "isR2Configured").mockReturnValue(true));
    const put = spyOn(storage, "presignSingleUploadUrl").mockResolvedValue("https://upload.test/put");
    spies.push(put);
    const service = new BrandProfileService();
    const first = await service.presignLogoUpload(scope, { contentType: "image/svg+xml", sizeBytes: 2048 });
    const second = await service.presignLogoUpload(scope, { contentType: "image/png", sizeBytes: 2048 });
    expect(brandLogoKeyKind(scope, first.key)).toBe("upload");
    expect(first.key.startsWith(`pending-uploads/brand-logos/workspaces/${WORKSPACE}/`)).toBe(true);
    expect(first.key.endsWith(".svg")).toBe(true);
    const personal = await service.presignLogoUpload({ ...scope, isPersonalWorkspace: true }, { contentType: "image/png", sizeBytes: 2048 });
    expect(personal.key.startsWith(`pending-uploads/brand-logos/users/${OWNER}/`)).toBe(true);
    expect(brandLogoKeyKind({ ...scope, isPersonalWorkspace: true }, personal.key)).toBe("upload");
    expect(second.key).not.toBe(first.key);
    expect(put).toHaveBeenCalledWith({ key: first.key, contentType: "image/svg+xml" });
    await expect(service.presignLogoUpload({ ...scope, pricingTier: "free" }, { contentType: "image/png", sizeBytes: 2048 })).rejects.toMatchObject({ code: "plan_feature_required" });
    await expect(service.presignLogoUpload({ ...scope, role: "viewer" }, { contentType: "image/png", sizeBytes: 2048 })).rejects.toMatchObject({ code: "brand_forbidden" });
  });

  describe("a create with a receipt", () => {
    const input = { name: "Acme", slug: "acme", identity: identityWith({ ...logo, storageKey: uploadKey }) };

    function receipts(existing: OperationReceipt | null, tx: unknown = {}) {
      const created: OperationReceipt[] = [];
      spies.push(spyOn(receiptRuntime, "getOperationReceiptExecutor").mockReturnValue(createOperationReceiptExecutor({
        read: async () => existing ?? created[0] ?? null,
        transaction: async (run) => run(tx),
        lock: async () => {},
        readInTransaction: async () => existing,
        create: async (_tx, receipt) => {
          created.push(receipt);
        },
      })));
      spies.push(spyOn(workspaceService, "requireActor").mockResolvedValue({} as never));
      spies.push(spyOn(analyticsService, "recordBrandProgramEvent").mockResolvedValue(undefined as never));
      spies.push(spyOn(prismaModule, "requirePrisma").mockReturnValue(withKitChecks({
        visualAsset: { findMany: async () => [] },
        brandFont: { findMany: async () => [] },
      }) as never));
      spies.push(spyOn(storage, "headObject").mockRejectedValue(new Error("storage down")));
      return created;
    }

    /** The profile row and aggregate a create transaction writes and reads. */
    function creatingTx(takenSlugs: string[] = [], racedSlugs: string[] = []) {
      const rows: Array<Record<string, unknown>> = [];
      const row = (data: Record<string, unknown>) => ({
        id: profile.id, revision: 1, defaultTemplateId: null, defaultIntroSceneTemplateId: null, defaultOutroSceneTemplateId: null,
        createdAt: new Date(0), updatedAt: new Date(0), voiceGuidance: {}, approvalRule: "none", templates: [], assets: [], fonts: [], audio: [], ...data,
      });
      return {
        rows,
        tx: {
          $queryRaw: async () => [],
          brandProfile: {
            count: async () => 0,
            findMany: async ({ where }: { where: { slug: { startsWith: string } } }) =>
              takenSlugs.filter((slug) => slug.startsWith(where.slug.startsWith)).map((slug) => ({ slug })),
            // ON CONFLICT DO NOTHING: a slug another writer committed after the read inserts nothing.
            createMany: async ({ data, skipDuplicates }: { data: Record<string, unknown>; skipDuplicates?: boolean }) => {
              if (racedSlugs.includes(data.slug as string)) {
                if (!skipDuplicates) throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
                return { count: 0 };
              }
              rows.push(data);
              return { count: 1 };
            },
            findFirstOrThrow: async () => row(rows[0]!),
          },
        },
      };
    }

    test("verifies and copies the upload after the replay lookup and stores the attached key", async () => {
      const { tx, rows } = creatingTx();
      const created = receipts(null, tx);
      const { service, copies } = serviceWith(tx);
      const result = await service.create(scope, input, { clientIdempotencyKey: "k1" });
      expect(copies).toHaveLength(1);
      const attached = copies[0]!.destinationKey;
      expect((rows[0]!.visualIdentity as { logo: { storageKey: string } }).logo.storageKey).toBe(attached);
      expect((created[0]!.result as { identity: { logo: { storageKey: string } } }).identity.logo.storageKey).toBe(attached);
      expect(result.identity.logo?.storageKey).toBe(attached);
    });

    test("derives the slug from the name and suffixes one the owner already used, deleted rows included", async () => {
      const { tx, rows } = creatingTx(["acme", "acme-2", "acme-coffee"]);
      receipts(null, tx);
      const { service } = serviceWith(tx);
      await service.create(scope, { name: "Acme" }, { clientIdempotencyKey: "k2" });
      expect(rows[0]!.slug).toBe("acme-3");
    });

    test("a slug another writer took after the read moves to the next suffix in the same create", async () => {
      const { tx, rows } = creatingTx(["acme"], ["acme-2", "acme-3"]);
      receipts(null, tx);
      const { service } = serviceWith(tx);
      await service.create(scope, { name: "Acme" }, { clientIdempotencyKey: "k3" });
      expect(rows.map((row) => row.slug)).toEqual(["acme-4"]);
    });

    test("gives up with a conflict after five taken slugs", async () => {
      const { tx, rows } = creatingTx([], ["acme", "acme-2", "acme-3", "acme-4", "acme-5"]);
      receipts(null, tx);
      const { service } = serviceWith(tx);
      await expect(service.create(scope, { name: "Acme" }, { clientIdempotencyKey: "k4" })).rejects.toMatchObject({ code: "brand_profile_conflict" });
      expect(rows).toEqual([]);
    });

    /** A create naming an initial default look, logging its locks and writes in order. */
    function creatingWithLook(templateLive: boolean) {
      const base = creatingTx();
      const log: string[] = [];
      const tx = {
        ...base.tx,
        $queryRaw: async (strings: TemplateStringsArray) => {
          const sql = strings.join("?");
          if (sql.includes('"BrandTemplate"') && sql.includes("FOR SHARE") && sql.includes('"deletedAt" IS NULL')) {
            log.push("share template");
            return templateLive ? [{ id: template.id }] : [];
          }
          log.push(sql.includes("pg_advisory_xact_lock") ? "lock owner" : `raw ${sql}`);
          return [];
        },
        brandTemplate: { findFirst: async () => { log.push("read template"); return { ...template, deletedAt: null }; } },
        brandProfile: {
          ...base.tx.brandProfile,
          createMany: async (args: { data: Record<string, unknown>; skipDuplicates?: boolean }) => {
            log.push("insert profile");
            return base.tx.brandProfile.createMany(args);
          },
        },
        brandProfileTemplate: { create: async () => { log.push("write membership"); return {}; } },
      };
      return { tx, log, rows: base.rows };
    }

    test("a create with an initial default look share-locks the live template before it inserts the profile", async () => {
      const { tx, log, rows } = creatingWithLook(true);
      receipts(null, tx);
      const { service } = serviceWith(tx);
      await service.create(scope, { name: "Acme", defaultTemplateId: template.id }, { clientIdempotencyKey: "k5" });
      expect(log).toEqual(["lock owner", "share template", "read template", "insert profile", "write membership"]);
      expect(rows[0]!.defaultTemplateId).toBe(template.id);
    });

    test("a create naming a look deleted while it waited for the lock is refused and inserts nothing", async () => {
      const { tx, log, rows } = creatingWithLook(false);
      receipts(null, tx);
      const { service } = serviceWith(tx);
      await expect(service.create(scope, { name: "Acme", defaultTemplateId: template.id }, { clientIdempotencyKey: "k6" }))
        .rejects.toBeInstanceOf(BrandProfileMembershipError);
      expect(log).toEqual(["lock owner", "share template"]);
      expect(rows).toEqual([]);
    });

    test("an accepted create replays from its receipt without touching storage", async () => {
      const value = { id: profile.id, identity: identityWith({ ...logo, storageKey: ownKey }), logoUrl: null, assets: [], fonts: [] };
      receipts({
        id: "r1", workspaceId: WORKSPACE, actorUserId: OWNER, command: "create_brand_profile", clientIdempotencyKey: "k1",
        fingerprint: operationFingerprint(brandProfileCreateSchema.parse(input)), resourceType: "brand_profile", resourceId: profile.id, result: value,
      });
      const { service, calls } = serviceWith(new Proxy({}, { get: () => { throw new Error("no database write on replay"); } }));
      let replayed = false;
      const result = await service.create(scope, input, { clientIdempotencyKey: "k1", onReplay: () => { replayed = true; } });
      expect(replayed).toBe(true);
      expect(calls).toEqual([]);
      expect(result).toMatchObject({ id: profile.id, logoUrl: null, identity: { logo: { storageKey: ownKey } } });
    });
  });
});

describe("Brand Profile slugs", () => {
  test("a name becomes lowercase ASCII words joined by hyphens", () => {
    expect(brandProfileSlugBase("  Northstar Coffee!  ")).toBe("northstar-coffee");
    expect(brandProfileSlugBase("Café Crème")).toBe("cafe-creme");
    expect(brandProfileSlugBase("اردو")).toBe("brand");
    expect(brandProfileSlugBase("a".repeat(120))).toHaveLength(72);
  });

  test("a taken slug gets the first free number", () => {
    expect(firstFreeSlug("acme", new Set())).toBe("acme");
    expect(firstFreeSlug("acme", new Set(["acme", "acme-2"]))).toBe("acme-3");
  });
});

describe("making a music track the default", () => {
  const track = (audioId: string, position: number, kind = "music", deletedAt: Date | null = null) => ({ id: `m-${audioId}`, audioId, position, audio: { kind, deletedAt } });

  function promotable(memberships: ReturnType<typeof track>[], locked = 1) {
    const moves: Array<{ id: string; position: number }> = [];
    const tx = withKitChecks({
      brandProfile: { updateMany: async () => ({ count: locked }) },
      brandProfileAudio: {
        findMany: async () => memberships,
        update: async ({ where, data }: { where: { id: string }; data: { position: number } }) => moves.push({ id: where.id, position: data.position }),
      },
    });
    const { service } = serviceWith(tx);
    (service as unknown as { get: () => Promise<unknown> }).get = async () => ({ id: profile.id });
    return { service, moves };
  }

  test("moves the track first and keeps every other track's order, ties included", async () => {
    // Read in attachment order: the two tied at 0 stay in the order they were read.
    const { service, moves } = promotable([track("a", 0), track("b", 0), track("s", 1, "sfx"), track("c", 2)]);
    const already = promotable([track("a", 0), track("b", 1)]);
    await already.service.promoteMusic(scope, profile.id, "a");
    expect(already.moves).toEqual([]);
    await expect(service.promoteMusic(scope, profile.id, "c")).resolves.toEqual({ id: profile.id });
    expect(moves).toEqual([
      { id: "m-c", position: 0 },
      { id: "m-a", position: 1 },
      { id: "m-b", position: 2 },
      { id: "m-s", position: 3 },
    ]);
  });

  test("refuses a track that is not attached, not music or deleted, and an unknown profile", async () => {
    await expect(promotable([track("a", 0)]).service.promoteMusic(scope, profile.id, "z")).rejects.toBeInstanceOf(BrandProfileMembershipError);
    await expect(promotable([track("s", 0, "sfx")]).service.promoteMusic(scope, profile.id, "s")).rejects.toBeInstanceOf(BrandProfileMembershipError);
    await expect(promotable([track("d", 0, "music", new Date())]).service.promoteMusic(scope, profile.id, "d")).rejects.toBeInstanceOf(BrandProfileMembershipError);
    await expect(promotable([track("a", 0)], 0).service.promoteMusic(scope, profile.id, "a")).rejects.toMatchObject({ code: "brand_profile_not_found" });
  });

  test("is a profile edit: a viewer or a plan without Brand Profiles cannot reorder", async () => {
    const { service, moves } = promotable([track("a", 0), track("b", 1)]);
    await expect(service.promoteMusic({ ...scope, role: "viewer" }, profile.id, "b")).rejects.toMatchObject({ code: "brand_forbidden" });
    await expect(service.promoteMusic({ ...scope, pricingTier: "free" }, profile.id, "b")).rejects.toMatchObject({ code: "plan_feature_required" });
    expect(moves).toEqual([]);
  });
});

describe("membership writes take the profile lock first", () => {
  const ASSET = "8f0d1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
  const FONT = "9a0d1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
  const face = { name: "Brand Sans", file: "", assName: "Brand Sans", weight: 400, style: "normal", ascent: 0.9, descent: 0.2, capHeight: 0.7 };
  function recorded(options: { assetLive?: boolean; fontLive?: boolean; templateLive?: boolean; kits?: Array<{ id: string; editedAt: Date }>; defaultId?: string | null; assetProvenance?: string; assetContentType?: string } = {}) {
    const log: string[] = [];
    const isolation: unknown[] = [];
    const base = {
      brandProfile: {
        findMany: async () => { log.push("read kits"); return options.kits ?? [{ id: profile.id, editedAt: new Date(0) }]; },
        updateMany: async () => { log.push("lock profile"); return { count: 1 }; },
        findFirst: async () => { log.push("read profile"); return { id: profile.id }; },
        update: async () => { log.push("lock profile"); return {}; },
      },
      // Behaves like the row lock: `deletedAt IS NULL` is re-checked once the lock is held.
      $queryRaw: async (strings: TemplateStringsArray) => {
        const sql = strings.join("?");
        if (sql.includes('"BrandTemplate"') && sql.includes("FOR SHARE") && sql.includes('"deletedAt" IS NULL')) {
          log.push("share template");
          return options.templateLive === false ? [] : [{ id: template.id }];
        }
        if (sql.includes('"BrandFont"') && sql.includes("FOR SHARE") && sql.includes('"deletedAt" IS NULL')) {
          log.push("share font");
          return options.fontLive === false ? [] : [{ id: FONT }];
        }
        if (sql.includes("pg_advisory_xact_lock_shared")) {
          log.push("library lock");
          return [];
        }
        if (sql.includes("pg_advisory_xact_lock")) {
          log.push("lock owner");
          return [];
        }
        log.push(sql.includes('"VisualAsset"') && sql.includes("FOR SHARE") ? "share asset" : `raw ${sql}`);
        return options.assetLive === false ? [] : [{ id: ASSET }];
      },
      brandTemplate: { findFirst: async () => { log.push("read template"); return { id: template.id }; } },
      brandProfileTemplate: {
        findUnique: async () => null,
        upsert: async () => { log.push("write membership"); return {}; },
      },
      brandFont: { findFirst: async () => { log.push("read font"); return { id: FONT, face }; } },
      brandProfileFont: { upsert: async () => { log.push("write membership"); return {}; } },
      visualAsset: { findFirst: async () => { log.push("read asset"); return { id: ASSET, provenance: options.assetProvenance ?? "uploaded", kind: "image", contentType: options.assetContentType ?? "image/png" }; } },
      brandProfileAsset: { findUnique: async () => null, upsert: async () => { log.push("write membership"); return {}; } },
      brandProfileAudio: { deleteMany: async () => { log.push("write membership"); return { count: 1 }; } },
      generatedMediaJob: { updateMany: async () => ({ count: 0 }) },
    };
    const tx = withKitChecks(base, options.kits, options.defaultId ?? null, () => log.push("mark edited"));
    const { service } = serviceWith({
      $transaction: async (run: (client: typeof tx) => Promise<unknown>, transactionOptions?: { isolationLevel?: string }) => {
        isolation.push(transactionOptions?.isolationLevel ?? "default");
        return run(tx);
      },
    });
    (service as unknown as { get: () => Promise<unknown> }).get = async () => ({ id: profile.id });
    return { service, log, isolation };
  }

  test("removing a track locks the profile before its membership row, as promotion does", async () => {
    const { service, log } = recorded();
    await service.setMembership(scope, profile.id, { kind: "audio", resourceId: ASSET, position: 0, remove: true });
    expect(log).toEqual(["lock profile", "write membership"]);
  });

  test("attaching an image holds a share lock on the asset before it writes the membership", async () => {
    const { service, log } = recorded();
    await service.setMembership(scope, profile.id, { kind: "asset", resourceId: ASSET, role: "image", position: 0 });
    // The library lock and the file's row lock come first, ahead of the owner lock and every kit row.
    expect(log).toEqual(["library lock", "share asset", "lock owner", "read kits", "lock profile", "read asset", "write membership", "mark edited"]);
  });

  test("assigning a font holds a share lock on the live font before it writes the membership, at the font delete's isolation", async () => {
    const { service, log, isolation } = recorded();
    await service.setMembership(scope, profile.id, { kind: "font", resourceId: FONT, role: "display", position: 0 });
    expect(log).toEqual(["lock owner", "read kits", "lock profile", "share font", "read font", "write membership", "mark edited"]);
    expect(isolation).toEqual(["Serializable"]);
  });

  test("a font deleted while the assignment waited for its lock is refused", async () => {
    const { service, log } = recorded({ fontLive: false });
    await expect(service.setMembership(scope, profile.id, { kind: "font", resourceId: FONT, role: "display", position: 0 }))
      .rejects.toBeInstanceOf(BrandProfileMembershipError);
    expect(log).toEqual(["lock owner", "read kits", "lock profile", "share font"]);
  });

  test("attaching a look share-locks the live template before the profile, in the order its delete takes them", async () => {
    const { service, log } = recorded();
    await service.setMembership(scope, profile.id, { kind: "template", resourceId: template.id, position: 0 });
    expect(log).toEqual(["lock owner", "read kits", "share template", "lock profile", "read template", "write membership", "mark edited"]);
  });

  test("a look deleted while the attach waited for its lock is refused before the profile is locked", async () => {
    const { service, log } = recorded({ templateLive: false });
    await expect(service.setMembership(scope, profile.id, { kind: "template", resourceId: template.id, position: 0 }))
      .rejects.toBeInstanceOf(BrandProfileMembershipError);
    expect(log).toEqual(["lock owner", "read kits", "share template"]);
  });

  test("an asset deleted while the attach waited for its lock is refused", async () => {
    const { service, log } = recorded({ assetLive: false });
    await expect(service.setMembership(scope, profile.id, { kind: "asset", resourceId: ASSET, role: "image", position: 0 }))
      .rejects.toBeInstanceOf(BrandProfileMembershipError);
    // Refused at the guard: no owner lock, no kit row was touched.
    expect(log).toEqual(["library lock", "share asset"]);
  });

  test("an image attach and an audio attach run at Read Committed; only the font assignment is Serializable", async () => {
    const image = recorded();
    await image.service.setMembership(scope, profile.id, { kind: "asset", resourceId: ASSET, role: "image", position: 0 });
    expect(image.isolation).toEqual(["default"]);
    const template = recorded();
    await template.service.setMembership(scope, profile.id, { kind: "template", resourceId: ASSET, position: 0 });
    expect(template.isolation).toEqual(["default"]);
  });

  test("an animated image is refused as the kit thumbnail with a typed validation failure; a still one is attached", async () => {
    const animated = recorded({ assetContentType: "image/gif" });
    await expect(animated.service.setMembership(scope, profile.id, { kind: "asset", resourceId: ASSET, role: "thumbnail", position: 0 }))
      .rejects.toMatchObject({ code: "brand_profile_still_image_required", kind: "invalid", message: "Choose a still image." });
    expect(animated.log).not.toContain("write membership");
    // The same animated image is a fine intro source, and a still image a fine thumbnail.
    await animated.service.setMembership(scope, profile.id, { kind: "asset", resourceId: ASSET, role: "intro_source", position: 0 });
    expect(animated.log).toContain("write membership");
    const still = recorded({ assetContentType: "image/png" });
    await still.service.setMembership(scope, profile.id, { kind: "asset", resourceId: ASSET, role: "thumbnail", position: 0 });
    expect(still.log).toContain("write membership");
  });
});

describe("Brand Profile choices", () => {
  test("one query of the live profiles' name and identity; only a logo is signed", async () => {
    const queries: unknown[] = [];
    const rows = [
      { id: "b1", name: "With logo", visualIdentity: identityWith(logo) },
      { id: "b2", name: "Plain", visualIdentity: identityWith(null) },
    ];
    const { service } = serviceWith({ brandProfile: { findMany: async (args: unknown) => { queries.push(args); return rows; } } });
    const head = spyOn(storage, "headObject").mockResolvedValue({} as never);
    const sign = spyOn(storage, "presignDownloadUrl").mockResolvedValue("https://signed/logo.svg");
    try {
      const choices = await service.listChoices(scope, 100);
      expect(choices).toEqual([
        { id: "b1", name: "With logo", identity: identityWith(logo), logoUrl: "https://signed/logo.svg" },
        { id: "b2", name: "Plain", identity: identityWith(null), logoUrl: null },
      ]);
      expect(queries).toHaveLength(1);
      expect(queries[0]).toMatchObject({
        where: { deletedAt: null },
        select: { id: true, name: true, visualIdentity: true },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 100,
      });
      expect(queries[0]).not.toHaveProperty("include");
      expect(sign).toHaveBeenCalledTimes(1);
    } finally {
      head.mockRestore();
      sign.mockRestore();
    }
  });
});

describe("kit eligibility on a Brand Profile", () => {
  // A Pro-sized personal plan (2 kits) holding three: the profile under test is the oldest and not the default.
  const pro: BrandActorScope = { ...scope, pricingTier: "pro", isPersonalWorkspace: true };
  const creator: BrandActorScope = { ...scope, pricingTier: "creator", isPersonalWorkspace: true };
  const three = [{ id: profile.id, editedAt: new Date(1) }, { id: "other-1", editedAt: new Date(3) }, { id: "other-2", editedAt: new Date(2) }];

  function patchable(kits = three, defaultId: string | null = null) {
    const writes: Array<Record<string, unknown>> = [];
    const db = withKitChecks({
      brandProfile: {
        findFirst: async () => ({ visualIdentity: identityWith(logo), approvalRule: "none" }),
        updateMany: async (input: { data: Record<string, unknown> }) => { writes.push(input.data); return { count: 1 }; },
      },
    }, kits, defaultId);
    const { service } = serviceWith(db);
    (service as unknown as { get: () => Promise<unknown> }).get = async () => ({ id: profile.id });
    return { service, writes, db };
  }

  test("a PATCH of a locked kit is refused with a typed code and writes nothing", async () => {
    const { service, writes, db } = patchable();
    await expect(service.update(pro, profile.id, { revision: 3, name: "Renamed" })).rejects.toMatchObject({ code: "brand_kit_locked", kind: "payment_required" });
    expect(writes).toEqual([]);
    expect(db.edited).toEqual([]);
  });

  test("an allowed PATCH makes the kit the most recent in the same transaction, once the write succeeded", async () => {
    const { service, writes, db } = patchable(three, profile.id);
    await service.update(pro, profile.id, { revision: 3, name: "Renamed" });
    expect(writes).toHaveLength(1);
    expect(db.edited).toEqual([[profile.id]]);
  });

  test("a stale PATCH conflicts and its transaction, with the editedAt write, is abandoned", async () => {
    const { service, db } = patchable(three, profile.id);
    // The revision guard matches no row; the row still exists, so the answer is a conflict.
    db.brandProfile.updateMany = async () => ({ count: 0 });
    db.brandProfile.count = async () => 1;
    await expect(service.update(pro, profile.id, { revision: 1, name: "Renamed" })).rejects.toMatchObject({ code: "brand_profile_conflict" });
    expect(db.edited).toEqual([]);
  });

  test("clearing the logo is cleanup: a locked kit takes it and nothing is promoted", async () => {
    const { service, writes, db } = patchable();
    await service.update(pro, profile.id, { revision: 3, identity: identityWith(null) });
    expect(writes).toHaveLength(1);
    expect(db.edited).toEqual([]);
  });

  test("a new logo needs the upload entitlement, checked before storage is touched", async () => {
    const { prisma } = (() => {
      const db = withKitChecks({ brandProfile: { findFirst: async () => ({ visualIdentity: identityWith(null), approvalRule: "none" }) } }, [{ id: profile.id, editedAt: new Date(1) }]);
      return { prisma: db };
    })();
    const { service, calls } = serviceWith(prisma);
    await expect(service.update(creator, profile.id, { revision: 3, identity: identityWith({ ...logo, storageKey: uploadKey }) })).rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
    expect(calls).toEqual([]);
    await expect(service.create(creator, { name: "Acme", identity: identityWith({ ...logo, storageKey: uploadKey }) })).rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
    expect(calls).toEqual([]);
  });

  test("a logo already on the kit keeps working on a plan without uploads", async () => {
    const { prisma } = (() => ({ prisma: withKitChecks({ brandProfile: { findFirst: async () => ({ visualIdentity: identityWith(logo), approvalRule: "none" }), updateMany: async () => ({ count: 1 }) } }, [{ id: profile.id, editedAt: new Date(1) }]) }))();
    const { service, calls } = serviceWith(prisma);
    (service as unknown as { get: () => Promise<unknown> }).get = async () => ({ id: profile.id });
    await expect(service.update(creator, profile.id, { revision: 3, identity: identityWith({ ...logo, opacity: 90 }) })).resolves.toEqual({ id: profile.id });
    expect(calls).toEqual([]);
  });

  test("the logo presign is an upload: a Creator is refused, a Pro is not", async () => {
    const configured = spyOn(storage, "isR2Configured").mockReturnValue(true);
    const signed = spyOn(storage, "presignSingleUploadUrl").mockResolvedValue("https://upload.test/put");
    try {
      const service = new BrandProfileService();
      await expect(service.presignLogoUpload(creator, { contentType: "image/png", sizeBytes: 2048 })).rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
      await expect(service.presignLogoUpload(pro, { contentType: "image/png", sizeBytes: 2048 })).resolves.toMatchObject({ contentType: "image/png" });
    } finally {
      configured.mockRestore();
      signed.mockRestore();
    }
  });

  test("a membership write on a locked kit is refused after the owner lock, before the profile row", async () => {
    const { service, log } = membershipRecorder({ kits: three });
    await expect(service.setMembership(pro, profile.id, { kind: "audio", resourceId: ASSET_ID, position: 0 })).rejects.toMatchObject({ code: "brand_kit_locked" });
    // The guard's library lock is the transaction's first statement, ahead of the owner lock.
    expect(log).toEqual(["library lock", "lock owner", "read kits"]);
  });

  test("attaching audio takes the library lock before the owner lock; a deleted or foreign track is refused there", async () => {
    const live = membershipRecorder({ audio: "curated" });
    await live.service.setMembership(pro, profile.id, { kind: "audio", resourceId: ASSET_ID, position: 0 });
    expect(live.log).toEqual(["library lock", "lock owner", "read kits", "lock profile", "write membership", "mark edited"]);
    const gone = membershipRecorder({ audioLive: false });
    await expect(gone.service.setMembership(pro, profile.id, { kind: "audio", resourceId: ASSET_ID, position: 0 })).rejects.toBeInstanceOf(BrandProfileMembershipError);
    expect(gone.log).toContain("library lock");
    expect(gone.log).not.toContain("write membership");
  });

  test("attaching the Workspace's own audio upload needs the upload entitlement; curated audio does not; detaching never does", async () => {
    await expect(membershipRecorder({ audio: "user" }).service.setMembership(creator, profile.id, { kind: "audio", resourceId: ASSET_ID, position: 0 }))
      .rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
    const curated = membershipRecorder({ audio: "curated" });
    await curated.service.setMembership(creator, profile.id, { kind: "audio", resourceId: ASSET_ID, position: 0 });
    expect(curated.log).toContain("write membership");
    // A track that is already attached keeps working.
    const kept = membershipRecorder({ audio: "user", attached: true });
    await kept.service.setMembership(creator, profile.id, { kind: "audio", resourceId: ASSET_ID, position: 0 });
    expect(kept.log).toContain("write membership");
    const detach = membershipRecorder({ audio: "user" });
    await detach.service.setMembership(creator, profile.id, { kind: "audio", resourceId: ASSET_ID, position: 0, remove: true });
    expect(detach.log).toEqual(["lock profile", "write membership"]);
    // A Pro (upload entitlement) attaches it.
    const pro_ = membershipRecorder({ audio: "user" });
    await pro_.service.setMembership(pro, profile.id, { kind: "audio", resourceId: ASSET_ID, position: 0 });
    expect(pro_.log).toContain("write membership");
  });

  test("removing a member is cleanup: it checks nothing and promotes nothing", async () => {
    const { service, log } = membershipRecorder({ kits: three });
    await service.setMembership(pro, profile.id, { kind: "template", resourceId: template.id, position: 0, remove: true });
    expect(log).not.toContain("lock owner");
    expect(log).not.toContain("mark edited");
  });

  test("attaching an uploaded image needs the upload entitlement; a generated one does not; an attachment that exists is kept", async () => {
    await expect(membershipRecorder().service.setMembership(creator, profile.id, { kind: "asset", resourceId: ASSET_ID, role: "image", position: 0 }))
      .rejects.toMatchObject({ code: "plan_feature_required", details: { feature: "brand.customFonts" } });
    const generated = membershipRecorder({ assetProvenance: "generated" });
    await generated.service.setMembership(creator, profile.id, { kind: "asset", resourceId: ASSET_ID, role: "image", position: 0 });
    expect(generated.log).toContain("write membership");
    const attached = membershipRecorder({ attached: true });
    await attached.service.setMembership(creator, profile.id, { kind: "asset", resourceId: ASSET_ID, role: "thumbnail", position: 1 });
    expect(attached.log).toContain("write membership");
  });

  test("music promotion on a locked kit is refused; on an editable one it makes the kit the most recent", async () => {
    const locked = withKitChecks({ brandProfile: { updateMany: async () => ({ count: 1 }) }, brandProfileAudio: { findMany: async () => [], update: async () => ({}) } }, three);
    await expect(serviceWith(locked).service.promoteMusic(pro, profile.id, "a")).rejects.toMatchObject({ code: "brand_kit_locked" });
    const memberships = [{ id: "m-a", audioId: "a", position: 1, audio: { kind: "music", deletedAt: null } }];
    const open = withKitChecks({ brandProfile: { updateMany: async () => ({ count: 1 }) }, brandProfileAudio: { findMany: async () => memberships, update: async () => ({}) } }, three, profile.id);
    const { service } = serviceWith(open);
    (service as unknown as { get: () => Promise<unknown> }).get = async () => ({ id: profile.id });
    await service.promoteMusic(pro, profile.id, "a");
    expect(open.edited).toEqual([[profile.id]]);
  });

  test("switching the default is allowed on a locked kit and promotes it, under the owner lock", async () => {
    const log: string[] = [];
    const db = withKitChecks({
      $queryRaw: async () => { log.push("lock owner"); return []; },
      brandProfile: { findFirst: async () => { log.push("read kit"); return { id: profile.id }; } },
      user: { update: async () => { log.push("set default"); return {}; } },
    }, three, null, () => log.push("mark edited"));
    const { service } = serviceWith(db);
    await service.setDefault(pro, profile.id);
    expect(log).toEqual(["lock owner", "read kit", "set default", "mark edited"]);
    expect(db.edited).toEqual([[profile.id]]);
  });

  test("deleting a kit takes the owner lock first and never writes editedAt", async () => {
    const log: string[] = [];
    const db = withKitChecks({
      $queryRaw: async (strings: TemplateStringsArray) => { log.push(strings.join("?").includes("pg_advisory_xact_lock") ? "lock owner" : "lock kits"); return []; },
      brandProfile: { findFirst: async () => ({ id: profile.id }), update: async () => { log.push("mark deleted"); return {}; } },
      user: { updateMany: async () => ({ count: 0 }) },
      workspace: { updateMany: async () => ({ count: 0 }) },
      recipe: { findMany: async () => [] },
    }, three, null, () => log.push("mark edited"));
    db.user.updateMany = async () => { log.push("clear default"); return { count: 0 }; };
    db.workspace.updateMany = async () => { log.push("clear default"); return { count: 0 }; };
    await serviceWith(db).service.softDelete(pro, profile.id, { revision: 3 });
    // Owner lock, then the Workspace/user default, then the kit rows: the same order as a default switch.
    expect(log).toEqual(["lock owner", "clear default", "clear default", "lock kits", "mark deleted"]);
  });
});

const ASSET_ID = "8f0d1a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b";

/** A transaction for membership writes, logging the order of locks, checks and writes. */
function membershipRecorder(options: { kits?: Array<{ id: string; editedAt: Date }>; assetProvenance?: string; attached?: boolean; audio?: "user" | "curated"; audioLive?: boolean } = {}) {
  const log: string[] = [];
  const base = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes("pg_advisory_xact_lock_shared")) { log.push("library lock"); return []; }
      if (sql.includes("pg_advisory_xact_lock")) { log.push("lock owner"); return []; }
      // The guard's audio reads: the Workspace's own upload, then curated music.
      if (sql.includes('"AudioAsset"')) {
        if (options.audioLive === false) return [];
        const own = sql.includes('"userId" IS NOT NULL');
        return (options.audio === "curated") === own ? [] : [{ id: ASSET_ID }];
      }
      return [{ id: ASSET_ID }];
    },
    audioAsset: { findFirst: async () => ({ id: ASSET_ID, userId: options.audio === "curated" ? null : "00000000-0000-4000-8000-0000000000e1" }) },
    brandProfileAudio: {
      findUnique: async () => (options.attached ? { id: "m1" } : null),
      aggregate: async () => ({ _max: { position: 2 } }),
      upsert: async () => { log.push("write membership"); return {}; },
      deleteMany: async () => { log.push("write membership"); return { count: 1 }; },
    },
    brandProfile: {
      findMany: async () => { log.push("read kits"); return options.kits ?? [{ id: profile.id, editedAt: new Date(1) }]; },
      updateMany: async () => { log.push("lock profile"); return { count: 1 }; },
    },
    brandProfileTemplate: { deleteMany: async () => { log.push("write membership"); return { count: 1 }; } },
    visualAsset: { findFirst: async () => ({ id: ASSET_ID, provenance: options.assetProvenance ?? "uploaded", kind: "image", contentType: "image/png" }) },
    brandProfileAsset: {
      findUnique: async () => (options.attached ? { id: "m1" } : null),
      upsert: async () => { log.push("write membership"); return {}; },
    },
    generatedMediaJob: { updateMany: async () => ({ count: 0 }) },
  };
  const tx = withKitChecks(base, options.kits, null, () => log.push("mark edited"));
  const { service } = serviceWith({ $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) });
  (service as unknown as { get: () => Promise<unknown> }).get = async () => ({ id: profile.id });
  return { service, log };
}
