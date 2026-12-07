import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPTION_PRESET,
  editorDocumentSchema,
  libraryMediaReferences,
  type EditorDocument,
} from "@narriflow/validators";
import { libraryStorageUsage } from "./asset-library-storage";
import { ASSET_LIBRARY_DELETE_GRACE_MS } from "./media-cleanup-holds";
import {
  audioRow,
  emptyWorld,
  fakeDatabase,
  OTHER_WORKSPACE,
  scope,
  visualRow,
  WORKSPACE,
  type FakeRender,
  type FakeWorld,
} from "./asset-library-delete-test-support";

const fingerprint = "e".repeat(32);
const reference = (id: string) => ({ kind: "visual_asset" as const, id, fingerprint });

const ID = {
  image: "a1000000-0000-4000-8000-000000000001",
  video: "a1000000-0000-4000-8000-000000000002",
  other: "a1000000-0000-4000-8000-000000000003",
  replacement: "a1000000-0000-4000-8000-000000000004",
  logo: "a1000000-0000-4000-8000-000000000005",
  music: "b1000000-0000-4000-8000-000000000001",
  sfx: "b1000000-0000-4000-8000-000000000002",
  project: "c1000000-0000-4000-8000-000000000001",
  purgedProject: "c1000000-0000-4000-8000-000000000002",
  foreignProject: "c1000000-0000-4000-8000-000000000003",
  kit: "e1000000-0000-4000-8000-000000000001",
  otherKit: "e1000000-0000-4000-8000-000000000002",
  scene: "f1000000-0000-4000-8000-000000000001",
  broll: "f1000000-0000-4000-8000-000000000002",
  overlay: "f1000000-0000-4000-8000-000000000003",
} as const;

const NOW = new Date("2026-12-07T12:00:00.000Z");
const MINUTE = 60_000;

/** A schema-valid Clip Editor Document, so the paths the scan reads are the ones the stored documents carry. */
function document(parts: { sceneBlocks?: unknown[]; studioEdits?: Record<string, unknown> } = {}): EditorDocument {
  return editorDocumentSchema.parse({
    version: 1, clipStartSec: 10, clipEndSec: 40, captionPreset: DEFAULT_CAPTION_PRESET, transcriptSlice: [], brollUrl: null,
    deletedRanges: [], sceneBlocks: parts.sceneBlocks ?? [], studioEdits: parts.studioEdits ?? {},
  });
}

const motion = { entrance: "none", exit: "none", durationSec: 0.5 };

/** One document per layer that can name a library file. */
const LAYERS = {
  imageScene: (id: string) => document({ sceneBlocks: [{ schemaVersion: 1, id: ID.scene, anchorSec: 13, durationSec: 2, templateSnapshot: null, content: { kind: "image", asset: reference(id), fit: "contain", backgroundColor: "#000000" }, motion }] }),
  videoScene: (id: string) => document({ sceneBlocks: [{ schemaVersion: 1, id: ID.scene, anchorSec: 0, durationSec: 3, templateSnapshot: null, content: { kind: "video", asset: reference(id), sourceStartSec: 0, sourceEndSec: 5, fit: "contain", backgroundColor: "#000000", muted: false, volume: 100 }, motion }] }),
  broll: (id: string) => document({ studioEdits: { visualBroll: [{ id: ID.broll, asset: reference(id), startSec: 6, endSec: 8, fit: "cover" }] } }),
  motionGraphic: (id: string) => document({ studioEdits: { motionGraphics: [{ id: "graphic-1", templateId: "big-number-classic", startSec: 2, endSec: 5, images: { photo: reference(ID.logo), logo: reference(id) } }] } }),
  mediaOverlay: (id: string) => document({ studioEdits: { mediaOverlays: [{ id: ID.overlay, asset: reference(id), startSec: 3, endSec: 7, sourceStartSec: 1 }] } }),
  musicBlock: (id: string) => document({ studioEdits: { music: { blocks: [{ id: "music-1", url: "https://example.com/a.mp3", startSec: 0, endSec: 5 }, { id: "music-2", assetId: id, title: "Bed", startSec: 5, endSec: 10 }], ducking: false } } }),
  sfx: (id: string) => document({ studioEdits: { sfx: [{ id: "sfx-1", assetId: id, startSec: 4 }] } }),
} as const;

/** Every layer at once. */
function everyLayer(): EditorDocument {
  return document({
    sceneBlocks: [
      { schemaVersion: 1, id: ID.scene, anchorSec: 13, durationSec: 2, templateSnapshot: null, content: { kind: "image", asset: reference(ID.image), fit: "contain", backgroundColor: "#000000" }, motion },
      { schemaVersion: 1, id: "f1000000-0000-4000-8000-000000000009", anchorSec: 20, durationSec: 1, templateSnapshot: null, content: { kind: "color", color: "#1D4ED8" }, motion },
    ],
    studioEdits: {
      visualBroll: [{ id: ID.broll, asset: reference(ID.video), startSec: 6, endSec: 8, fit: "cover" }],
      motionGraphics: [{ id: "graphic-1", templateId: "big-number-classic", startSec: 2, endSec: 5, images: { photo: reference(ID.other), logo: reference(ID.logo) } }],
      mediaOverlays: [{ id: ID.overlay, asset: reference(ID.replacement), startSec: 3, endSec: 7, sourceStartSec: 1 }],
      music: { blocks: [{ id: "music-1", assetId: ID.music, startSec: 0, endSec: 10 }, { id: "music-2", url: "https://example.com/a.mp3", startSec: 10, endSec: null }], ducking: true },
      sfx: [{ id: "sfx-1", assetId: ID.sfx, startSec: 4 }],
    },
  });
}

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** A Workspace with the library files, a live Project, a Project whose purge has started, and two kits. */
function setup(build: (world: FakeWorld) => void = () => {}) {
  const world = emptyWorld();
  world.visual.push(
    visualRow(ID.image, { sizeBytes: 4000 }),
    visualRow(ID.video, { kind: "video", durationSec: 12.5, thumbnailStorageKey: null, sizeBytes: 9000 }),
    visualRow(ID.other),
    visualRow(ID.replacement),
    visualRow(ID.logo),
  );
  world.audio.push(audioRow(ID.music, { sizeBytes: 700 }), audioRow(ID.sfx));
  world.projects.push(
    { id: ID.project, workspaceId: WORKSPACE, purgeStartedAt: null },
    { id: ID.purgedProject, workspaceId: WORKSPACE, purgeStartedAt: new Date("2026-12-01T00:00:00.000Z") },
    { id: ID.foreignProject, workspaceId: OTHER_WORKSPACE, purgeStartedAt: null },
  );
  world.profiles.push(
    { id: ID.kit, workspaceId: WORKSPACE, name: "Launch kit", deletedAt: null, editedAt: new Date(0) },
    { id: ID.otherKit, workspaceId: WORKSPACE, name: "Old kit", deletedAt: null, editedAt: new Date(0) },
  );
  build(world);
  return fakeDatabase(world, { now: NOW });
}

let clipCount = 0;
function addClip(world: FakeWorld, doc: EditorDocument, options: { projectId?: string; title?: string | null; updatedAt?: Date; editorOriginal?: unknown } = {}) {
  clipCount += 1;
  const id = `d1000000-0000-4000-8000-${String(clipCount).padStart(12, "0")}`;
  world.clips.push({
    id, projectId: options.projectId ?? ID.project, title: options.title === undefined ? `Clip ${clipCount}` : options.title,
    updatedAt: options.updatedAt ?? new Date(NOW.getTime() - clipCount * MINUTE),
    sceneBlocks: json(doc.sceneBlocks), studioEdits: json(doc.studioEdits), editorOriginal: options.editorOriginal,
  });
  return id;
}

/** An export-bound row whose frozen snapshot names the file, on a clip whose current document no longer does. */
function addExport(world: FakeWorld, doc: EditorDocument, render: Partial<FakeRender>) {
  const clipId = addClip(world, document());
  world.renders.push({
    clipId, exportVariantId: "90000000-0000-4000-8000-000000000001", status: "pending", createdAt: NOW,
    clipSnapshot: { sceneBlocks: json(doc.sceneBlocks), studioEdits: json(doc.studioEdits) }, ...render,
  });
  return clipId;
}

const visual = (ids: string[], extra: { replacementId?: string; provenances?: Array<"uploaded" | "generated" | "extracted_frame"> } = {}) =>
  ({ kind: "visual" as const, ids, ...extra });
const audio = (ids: string[]) => ({ kind: "audio" as const, ids });

describe("mediaUsage", () => {
  test("matches every reference path the validators list, for its kind", async () => {
    const doc = everyLayer();
    const env = setup((world) => { addClip(world, doc, { title: "Everything" }); });
    const references = libraryMediaReferences(doc);
    expect(new Set(references.map((entry) => entry.layer.type))).toEqual(new Set(["sceneBlock", "brollPlacement", "motionGraphic", "mediaOverlay", "musicBlock", "sfx"]));
    for (const entry of references) {
      const usage = await env.service.mediaUsage(scope, { id: entry.assetId, kind: entry.kind });
      expect(usage.clips.map((clip) => clip.title)).toEqual(["Everything"]);
    }
    // The other kind never matches: an audio id is not a visual reference.
    expect((await env.service.mediaUsage(scope, { id: ID.music, kind: "visual" })).clips).toEqual([]);
    expect((await env.service.mediaUsage(scope, { id: ID.image, kind: "audio" })).clips).toEqual([]);
  });

  test.each(Object.keys(LAYERS) as Array<keyof typeof LAYERS>)("finds a file used only by a %s", async (layer) => {
    const kind = layer === "musicBlock" || layer === "sfx" ? "audio" : "visual";
    const id = kind === "audio" ? ID.music : ID.image;
    const env = setup((world) => { addClip(world, LAYERS[layer](id), { title: "Only" }); });
    expect((await env.service.mediaUsage(scope, { id, kind })).clips.map((clip) => clip.title)).toEqual(["Only"]);
  });

  test("an upper-case id in a document still matches", async () => {
    const env = setup((world) => { addClip(world, LAYERS.mediaOverlay(ID.image.toUpperCase()), { title: "Shouty" }); });
    expect((await env.service.mediaUsage(scope, { id: ID.image, kind: "visual" })).clips.map((clip) => clip.title)).toEqual(["Shouty"]);
  });

  test("clips of live Projects only, plus Scene Templates and exporting; an image kit shelf is no place", async () => {
    const env = setup((world) => {
      addClip(world, LAYERS.broll(ID.image), { title: "Live" });
      addClip(world, LAYERS.broll(ID.image), { title: "Purging", projectId: ID.purgedProject });
      addClip(world, LAYERS.broll(ID.image), { title: "Foreign", projectId: ID.foreignProject });
      world.sceneTemplates.push(
        { id: "t1", profileId: ID.kit, name: "Hero", sourceAssetId: ID.image, deletedAt: null },
        { id: "t2", profileId: ID.kit, name: "Gone", sourceAssetId: ID.image, deletedAt: NOW },
        { id: "t3", profileId: ID.otherKit, name: "In deleted kit", sourceAssetId: ID.image, deletedAt: null },
      );
      world.profiles[1]!.deletedAt = NOW;
      world.assetMemberships.push({ id: "m1", profileId: ID.kit, assetId: ID.image }, { id: "m2", profileId: ID.otherKit, assetId: ID.image });
      addExport(world, LAYERS.imageScene(ID.image), { status: "rendering" });
    });
    const usage = await env.service.mediaUsage(scope, { id: ID.image, kind: "visual" });
    expect(usage).toEqual({
      clips: [{ clipId: expect.any(String), projectId: ID.project, title: "Live" }],
      moreClips: 0,
      sceneTemplates: [{ id: "t1", name: "Hero", brandKitId: ID.kit }],
      brandKits: [],
      exporting: true,
    });
  });

  test("names the five most recently edited clips and counts the rest; an untitled clip reads as such", async () => {
    const env = setup((world) => {
      for (let index = 0; index < 7; index += 1) addClip(world, LAYERS.sfx(ID.sfx), { title: index === 0 ? null : `Clip ${index}`, updatedAt: new Date(NOW.getTime() - (7 - index) * MINUTE) });
    });
    const usage = await env.service.mediaUsage(scope, { id: ID.sfx, kind: "audio" });
    expect(usage.clips.map((clip) => clip.title)).toEqual(["Clip 6", "Clip 5", "Clip 4", "Clip 3", "Clip 2"]);
    expect(usage.moreClips).toBe(2);
    expect(usage.sceneTemplates).toEqual([]);
  });

  test("takes no lock and opens no transaction; audio runs no Scene Template statement, visual no kit statement", async () => {
    const env = setup((world) => { addClip(world, LAYERS.musicBlock(ID.music)); });
    await env.service.mediaUsage(scope, { id: ID.image, kind: "visual" });
    await env.service.mediaUsage(scope, { id: ID.music, kind: "audio" });
    expect(env.transactions).toEqual([]);
    expect(env.labels().filter((label) => label.includes("lock"))).toEqual([]);
    for (const call of env.calls) expect(call.sql).not.toMatch(/FOR (UPDATE|SHARE|NO KEY UPDATE|KEY SHARE)|pg_advisory/);
    expect(env.labels()).toEqual(["scan clips", "scan templates", "scan exports", "scan clips", "scan exports", "scan kits"]);
  });

  test("another Workspace's file reads as unused; a malformed id runs nothing", async () => {
    const env = setup((world) => { world.visual.push(visualRow(ID.logo.replace("a1", "a2"), { workspaceId: OTHER_WORKSPACE })); });
    const empty = { clips: [], moreClips: 0, sceneTemplates: [], brandKits: [], exporting: false };
    expect(await env.service.mediaUsage(scope, { id: ID.logo.replace("a1", "a2"), kind: "visual" })).toEqual(empty);
    env.reset();
    expect(await env.service.mediaUsage(scope, { id: "not-a-uuid", kind: "visual" })).toEqual(empty);
    expect(env.calls).toEqual([]);
  });
});

describe("deleteMedia: one Read Committed transaction in the ticket's order", () => {
  test("no isolation option; the library lock first; rows before the scan; no kit row without a replacement", async () => {
    const env = setup((world) => { world.assetMemberships.push({ id: "m1", profileId: ID.kit, assetId: ID.image }); });
    await env.service.deleteMedia(scope, visual([ID.image]));
    expect(env.transactions).toEqual([{ options: undefined }]);
    expect(env.labels()).toEqual(["BEGIN", "library lock", "lock rows", "scan clips", "scan templates", "scan exports", "remove memberships", "mark deleted", "admit cleanup", "COMMIT"]);
    for (const call of env.calls) {
      if (call.sql?.includes('"BrandProfile"')) expect(call.sql).not.toMatch(/FOR (UPDATE|SHARE|NO KEY UPDATE|KEY SHARE)/);
    }
    expect(env.labels()).not.toContain("owner lock");
    expect(env.labels()).not.toContain("read kits");
    expect(env.labels()).not.toContain("mark edited");
  });

  test("the row lock is one statement over the owner's live rows of the allowed provenances, in id order", async () => {
    const env = setup();
    await env.service.deleteMedia(scope, visual([ID.other, ID.image]));
    const lock = env.calls.find((call) => call.label === "lock rows")!.sql!;
    expect(lock).toContain('"deletedAt" IS NULL');
    expect(lock).toContain('"provenance"::text = ANY(');
    expect(lock).toContain('ORDER BY v."id" FOR UPDATE');
    expect(lock).toContain('v."workspaceId" = ');
    expect(env.world.visual.filter((row) => row.deletedAt).map((row) => row.id).sort()).toEqual([ID.image, ID.other]);
  });

  test("audio: the same order, no Scene Template statement, user rows of the Workspace only", async () => {
    const env = setup((world) => { world.audioMemberships.push({ id: "a1", profileId: ID.kit, audioId: ID.music }); });
    await env.service.deleteMedia(scope, audio([ID.music]));
    expect(env.transactions).toEqual([{ options: undefined }]);
    expect(env.labels()).toEqual(["BEGIN", "library lock", "lock rows", "scan clips", "scan exports", "scan kits", "remove memberships", "mark deleted", "admit cleanup", "COMMIT"]);
    const lock = env.calls.find((call) => call.label === "lock rows")!.sql!;
    expect(lock).toContain('"userId" IS NOT NULL');
    expect(lock).toContain('ORDER BY "id" FOR UPDATE');
  });

  test("with a replacement: the owner lock comes second, memberships move and markKitsEdited runs", async () => {
    const env = setup((world) => {
      world.assetMemberships.push(
        { id: "m1", profileId: ID.kit, assetId: ID.image },
        { id: "m2", profileId: ID.otherKit, assetId: ID.image },
        { id: "m3", profileId: ID.otherKit, assetId: ID.replacement },
      );
    });
    await env.service.deleteMedia(scope, visual([ID.image], { replacementId: ID.replacement }));
    const labels = env.labels();
    expect(labels.slice(0, 4)).toEqual(["BEGIN", "library lock", "owner lock", "lock rows"]);
    expect(labels.indexOf("lock rows")).toBeLessThan(labels.indexOf("scan clips"));
    expect(labels).toContain("move membership");
    expect(labels).toContain("drop duplicate membership");
    expect(labels.indexOf("mark edited")).toBeLessThan(labels.indexOf("mark deleted"));
    expect(env.world.assetMemberships.map((row) => `${row.profileId}:${row.assetId}`).sort()).toEqual([`${ID.kit}:${ID.replacement}`, `${ID.otherKit}:${ID.replacement}`]);
  });

  test("a replacement must be a live file of the same kind, not one being deleted, and never for audio", async () => {
    const env = setup();
    await expect(env.service.deleteMedia(scope, visual([ID.image], { replacementId: ID.video }))).rejects.toMatchObject({ code: "visual_asset_replacement_invalid" });
    await expect(env.service.deleteMedia(scope, visual([ID.image], { replacementId: ID.image }))).rejects.toMatchObject({ code: "visual_asset_replacement_invalid" });
    await expect(env.service.deleteMedia(scope, { kind: "audio", ids: [ID.music], replacementId: ID.sfx as never })).rejects.toMatchObject({ code: "visual_asset_replacement_invalid" });
    expect(env.world.visual.every((row) => row.deletedAt === null)).toBe(true);
    expect(env.world.audio.every((row) => row.deletedAt === null)).toBe(true);
  });
});

describe("after a delete", () => {
  test("the row leaves reads and the storage sum, and the object and thumbnail are admitted 24 hours out", async () => {
    const env = setup();
    const before = await libraryStorageUsage(env.tx as never, scope);
    await env.service.deleteMedia(scope, visual([ID.image]));
    const after = await libraryStorageUsage(env.tx as never, scope);
    expect(before.usedBytes - after.usedBytes).toBe(4000);
    expect((await env.prisma.visualAsset.findMany({ where: { workspaceId: WORKSPACE, deletedAt: null } })).map((row) => row.id)).not.toContain(ID.image);
    const row = env.world.visual.find((candidate) => candidate.id === ID.image)!;
    const notBefore = new Date(NOW.getTime() + ASSET_LIBRARY_DELETE_GRACE_MS);
    expect(ASSET_LIBRARY_DELETE_GRACE_MS).toBe(24 * 60 * MINUTE);
    expect(env.obligations).toEqual([
      { origin: "asset_library_delete", cleanupClass: "owner_object", objectKey: row.storageKey, notBefore },
      { origin: "asset_library_delete", cleanupClass: "owner_object", objectKey: row.thumbnailStorageKey!, notBefore },
    ]);
  });

  test("one obligation for a visual without a thumbnail, and one for audio", async () => {
    const env = setup();
    await env.service.deleteMedia(scope, visual([ID.video]));
    expect(env.obligations.map((obligation) => obligation.objectKey)).toEqual([env.world.visual.find((row) => row.id === ID.video)!.storageKey]);
    const before = await libraryStorageUsage(env.tx as never, scope);
    await env.service.deleteMedia(scope, audio([ID.music]));
    expect(before.usedBytes - (await libraryStorageUsage(env.tx as never, scope)).usedBytes).toBe(700);
    expect(env.obligations).toHaveLength(2);
    expect(env.obligations[1]).toEqual({ origin: "asset_library_delete", cleanupClass: "owner_object", objectKey: env.world.audio.find((row) => row.id === ID.music)!.storageKey, notBefore: new Date(NOW.getTime() + ASSET_LIBRARY_DELETE_GRACE_MS) });
  });

  test("the deleted row keeps its keys, fingerprint, width, height and duration: only deletedAt is written", async () => {
    const env = setup();
    const before = structuredClone(env.world.visual.find((row) => row.id === ID.video)!);
    const audioBefore = structuredClone(env.world.audio.find((row) => row.id === ID.music)!);
    await env.service.deleteMedia(scope, visual([ID.video]));
    await env.service.deleteMedia(scope, audio([ID.music]));
    expect(env.updates).toEqual([{ table: "VisualAsset", data: { deletedAt: NOW } }, { table: "AudioAsset", data: { deletedAt: NOW } }]);
    expect(env.world.visual.find((row) => row.id === ID.video)).toEqual({ ...before, deletedAt: NOW });
    expect(env.world.audio.find((row) => row.id === ID.music)).toEqual({ ...audioBefore, deletedAt: NOW });
  });
});

describe("deleteMedia: negative cases", () => {
  test("another Workspace's id, an already-deleted id, an unknown id: returns and changes nothing", async () => {
    const foreign = "a2000000-0000-4000-8000-000000000001";
    const deleted = "a2000000-0000-4000-8000-000000000002";
    const env = setup((world) => {
      world.visual.push(visualRow(foreign, { workspaceId: OTHER_WORKSPACE }), visualRow(deleted, { deletedAt: new Date("2026-12-01T00:00:00.000Z") }));
      world.audio.push(audioRow("b2000000-0000-4000-8000-000000000001", { workspaceId: OTHER_WORKSPACE }), audioRow("b2000000-0000-4000-8000-000000000002", { userId: null }));
      world.assetMemberships.push({ id: "m1", profileId: ID.kit, assetId: deleted });
    });
    const snapshot = structuredClone(env.world);
    for (const ids of [[foreign], [deleted], ["a2000000-0000-4000-8000-00000000ffff"], ["not-a-uuid"]]) {
      await expect(env.service.deleteMedia(scope, visual(ids))).resolves.toBeUndefined();
    }
    // Foreign audio, and curated audio (no user), are not the Workspace's to delete.
    for (const id of ["b2000000-0000-4000-8000-000000000001", "b2000000-0000-4000-8000-000000000002"]) {
      await expect(env.service.deleteMedia(scope, audio([id]))).resolves.toBeUndefined();
    }
    expect(env.world).toEqual(snapshot);
    expect(env.obligations).toEqual([]);
    expect(env.labels()).not.toContain("mark deleted");
    expect(env.labels()).not.toContain("remove memberships");
  });

  test("a viewer is refused before any statement; a Workspace without the entitlement may delete", async () => {
    const env = setup();
    await expect(env.service.deleteMedia({ ...scope, role: "viewer" }, visual([ID.image]))).rejects.toMatchObject({ code: "brand_forbidden" });
    expect(env.calls).toEqual([]);
    await env.service.deleteMedia({ ...scope, pricingTier: "free" }, visual([ID.image]));
    await env.service.deleteMedia({ ...scope, pricingTier: "creator" }, audio([ID.music]));
    expect(env.world.visual.find((row) => row.id === ID.image)!.deletedAt).toEqual(NOW);
    expect(env.world.audio.find((row) => row.id === ID.music)!.deletedAt).toEqual(NOW);
  });

  test("used by one clip in a live Project: refused naming it; the same clip in a Project whose purge started: allowed", async () => {
    let clipId = "";
    const env = setup((world) => { clipId = addClip(world, LAYERS.broll(ID.image), { title: "Launch teaser" }); });
    const error = await env.service.deleteMedia(scope, visual([ID.image])).catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: "asset_library_asset_in_use",
      kind: "conflict",
      details: { clips: [{ clipId, projectId: ID.project, title: "Launch teaser" }], moreClips: 0, sceneTemplates: [], brandKits: [], exporting: false },
    });
    expect(env.world.visual.find((row) => row.id === ID.image)!.deletedAt).toBeNull();
    expect(env.obligations).toEqual([]);
    expect(env.labels().at(-1)).toBe("ROLLBACK");
    env.world.clips.find((clip) => clip.id === clipId)!.projectId = ID.purgedProject;
    await env.service.deleteMedia(scope, visual([ID.image]));
    expect(env.world.visual.find((row) => row.id === ID.image)!.deletedAt).toEqual(NOW);
  });

  test("used by a live Scene Template: refused naming it", async () => {
    const env = setup((world) => { world.sceneTemplates.push({ id: "t1", profileId: ID.kit, name: "Hero intro", sourceAssetId: ID.image, deletedAt: null }); });
    await expect(env.service.deleteMedia(scope, visual([ID.image]))).rejects.toMatchObject({ code: "asset_library_asset_in_use", details: { sceneTemplates: [{ id: "t1", name: "Hero intro", brandKitId: ID.kit }] } });
  });

  test.each(["visual", "audio"] as const)("used only by a brand kit (%s): allowed, membership removed, no kit row locked or updated", async (kind) => {
    const env = setup((world) => {
      world.assetMemberships.push({ id: "m1", profileId: ID.kit, assetId: ID.image });
      world.audioMemberships.push({ id: "a1", profileId: ID.kit, audioId: ID.music });
    });
    // An image or video kit membership is only the Intro & outro picker's shelf: not reported as a place.
    expect((await env.service.mediaUsage(scope, { id: kind === "visual" ? ID.image : ID.music, kind })).brandKits).toEqual(kind === "visual" ? [] : [{ id: ID.kit, name: "Launch kit" }]);
    env.reset();
    await env.service.deleteMedia(scope, kind === "visual" ? visual([ID.image]) : audio([ID.music]));
    if (kind === "visual") expect(env.world.assetMemberships).toEqual([]);
    else expect(env.world.audioMemberships).toEqual([]);
    expect(env.labels()).not.toContain("owner lock");
    expect(env.labels()).not.toContain("read kits");
    expect(env.labels()).not.toContain("mark edited");
  });

  test.each(Object.keys(LAYERS) as Array<keyof typeof LAYERS>)("used by a %s: refused", async (layer) => {
    const kind = layer === "musicBlock" || layer === "sfx" ? "audio" : "visual";
    const id = kind === "audio" ? ID.music : ID.image;
    const env = setup((world) => { addClip(world, LAYERS[layer](id), { title: "Uses it" }); });
    await expect(env.service.deleteMedia(scope, kind === "audio" ? audio([id]) : visual([id]))).rejects.toMatchObject({ code: "asset_library_asset_in_use", details: { clips: [{ title: "Uses it" }] } });
  });

  const exportCases: Array<{ name: string; render: Partial<FakeRender>; refused: boolean }> = [
    { name: "pending, created a minute ago", render: { status: "pending", createdAt: new Date(NOW.getTime() - MINUTE) }, refused: true },
    { name: "pending, created three days ago (still queued)", render: { status: "pending", createdAt: new Date(NOW.getTime() - 3 * 24 * 60 * MINUTE) }, refused: true },
    { name: "rendering", render: { status: "rendering" }, refused: true },
    { name: "failed", render: { status: "failed" }, refused: false },
    { name: "completed", render: { status: "completed" }, refused: false },
    { name: "an ordinary render row that is rendering", render: { status: "rendering", exportVariantId: null }, refused: false },
  ];

  test.each(exportCases)("an export row whose snapshot names the file, $name", async ({ render, refused }) => {
    for (const [kind, id, doc] of [["visual", ID.image, LAYERS.mediaOverlay(ID.image)], ["audio", ID.sfx, LAYERS.sfx(ID.sfx)]] as const) {
      const env = setup((world) => { addExport(world, doc, render); });
      const result = env.service.deleteMedia(scope, kind === "visual" ? visual([id]) : audio([id]));
      if (refused) {
        await expect(result).rejects.toMatchObject({ code: "asset_library_asset_in_use", details: { clips: [], exporting: true } });
      } else {
        await expect(result).resolves.toBeUndefined();
      }
    }
  });

  test("an export that failed and was reset to pending by a retry is refused again", async () => {
    const env = setup((world) => { addExport(world, LAYERS.imageScene(ID.image), { status: "failed", createdAt: new Date(NOW.getTime() - 2 * 24 * 60 * MINUTE) }); });
    expect((await env.service.mediaUsage(scope, { id: ID.image, kind: "visual" })).exporting).toBe(false);
    env.world.renders[0]!.status = "pending";
    await expect(env.service.deleteMedia(scope, visual([ID.image]))).rejects.toMatchObject({ details: { exporting: true } });
  });

  test("the export statement has no time condition", async () => {
    const env = setup();
    await env.service.deleteMedia(scope, visual([ID.image]));
    const exports = env.calls.find((call) => call.label === "scan exports")!.sql!;
    expect(exports).toContain('r."exportVariantId" IS NOT NULL');
    expect(exports).toContain(`r."status" IN ('pending', 'rendering')`);
    expect(exports).not.toMatch(/createdAt|updatedAt|interval|now\(\)|clock_timestamp/i);
  });

  test("used only by Clip.editorOriginal: allowed, and no statement reads it or Project.brandProfileSnapshot", async () => {
    const env = setup((world) => { addClip(world, document(), { editorOriginal: json(LAYERS.broll(ID.image)) }); });
    await env.service.deleteMedia(scope, visual([ID.image]));
    expect(env.world.visual.find((row) => row.id === ID.image)!.deletedAt).toEqual(NOW);
    for (const call of env.calls) expect(call.sql ?? "").not.toMatch(/editorOriginal|brandProfileSnapshot/);
  });

  test("the old audio bug: audio used by a Music Block is refused and nothing is deleted or admitted", async () => {
    const env = setup((world) => { addClip(world, LAYERS.musicBlock(ID.music), { title: "Podcast cut" }); });
    await expect(env.service.deleteMedia(scope, audio([ID.music]))).rejects.toMatchObject({ code: "asset_library_asset_in_use", details: { clips: [{ title: "Podcast cut" }] } });
    expect(env.world.audio.find((row) => row.id === ID.music)!.deletedAt).toBeNull();
    expect(env.obligations).toEqual([]);
  });

  test("a generated image used by a Motion Graphic slot is refused; an upload is not deleted through the generated path", async () => {
    const generated = "a3000000-0000-4000-8000-000000000001";
    const env = setup((world) => {
      world.visual.push(visualRow(generated, { provenance: "generated" }));
      addClip(world, LAYERS.motionGraphic(generated), { title: "Stats" });
    });
    await expect(env.service.deleteMedia(scope, visual([generated], { provenances: ["generated"] }))).rejects.toMatchObject({ code: "asset_library_asset_in_use" });
    await env.service.deleteMedia(scope, visual([ID.image], { provenances: ["generated"] }));
    expect(env.world.visual.find((row) => row.id === ID.image)!.deletedAt).toBeNull();
    // The library delete (uploads) does not take a generated row either.
    await env.service.deleteMedia(scope, visual([generated]));
    expect(env.world.visual.find((row) => row.id === generated)!.deletedAt).toBeNull();
  });
});
