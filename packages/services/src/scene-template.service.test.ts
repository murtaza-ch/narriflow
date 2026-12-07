import { describe, expect, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import type { BrandActorScope } from "./brand-ownership";
import { assertDefinitionAsset, assertDefinitionUploadAllowed, sceneTemplateService } from "./scene-template.service";

const WORKSPACE = "00000000-0000-4000-8000-0000000000a1", PROFILE = "00000000-0000-4000-8000-0000000000b1";
const TEMPLATE = "00000000-0000-4000-8000-0000000000c1", ASSET = "00000000-0000-4000-8000-0000000000d1";
const scope: BrandActorScope = {
  actorUserId: "00000000-0000-4000-8000-0000000000e1", workspaceId: WORKSPACE, workspaceOwnerUserId: "00000000-0000-4000-8000-0000000000e1",
  role: "owner", status: "active", pricingTier: "business", isPersonalWorkspace: false,
};

/** A video definition selecting `[sourceStartSec, sourceEndSec]` of the stored 2 s asset. */
function videoDefinition(sourceStartSec: number, sourceEndSec: number) {
  return {
    schemaVersion: 1, durationSec: sourceEndSec - sourceStartSec,
    content: { kind: "video", asset: { kind: "visual_asset", id: ASSET, fingerprint: "e".repeat(64) }, sourceStartSec, sourceEndSec,
      fit: "cover", backgroundColor: "#000000", muted: false, volume: 100 },
    motion: { entrance: "none", exit: "none" },
  } as const;
}

function fakeDatabase(
  asset: { durationSec: number | null },
  options: { kits?: Array<{ id: string; editedAt: Date }>; provenance?: string; defaultId?: string | null; assetLive?: boolean; assetKind?: string; assetContentType?: string; failShareTimes?: number } = {},
) {
  const writes: string[] = [];
  /** Statement order of the library guard and the owner lock, apart from the row writes. */
  const log: string[] = [];
  let shareFailures = options.failShareTimes ?? 0;
  const kits = options.kits ?? [{ id: PROFILE, editedAt: new Date(0) }];
  const provenance = options.provenance ?? "uploaded";
  const defaultId = "defaultId" in options ? options.defaultId! : PROFILE;
  const template = { id: TEMPLATE, profileId: PROFILE, role: "intro", name: "Intro", revision: 1, fingerprint: "1".repeat(64),
    definition: videoDefinition(0, 1), deletedAt: null, profile: { defaultIntroSceneTemplateId: null, defaultOutroSceneTemplateId: null } };
  const client = {
    $transaction: async (operation: (tx: unknown) => Promise<unknown>) => operation(client),
    // The kit check: the owner lock, the owner's live kits and default, and the one editedAt write.
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes("pg_advisory_xact_lock_shared")) { log.push("library lock"); return [{ locked: false }]; }
      if (sql.includes('FROM "VisualAsset"')) {
        log.push("share asset");
        if (shareFailures > 0) { shareFailures -= 1; throw Object.assign(new Error("could not serialize access"), { code: "40001" }); }
        return options.assetLive === false ? [] : [{ id: ASSET }];
      }
      if (sql.includes("pg_advisory_xact_lock")) log.push("lock owner");
      return [];
    },
    workspace: { findUnique: async () => ({ defaultBrandProfileId: defaultId }) },
    user: { findUnique: async () => ({ defaultBrandProfileId: defaultId }) },
    brandProfile: {
      findFirst: async () => ({ id: PROFILE }),
      findMany: async () => kits,
      update: async () => { writes.push("profile"); },
      updateMany: async () => { writes.push("edited"); return { count: 1 }; },
    },
    visualAsset: { findFirst: async () => ({ fingerprint: "e".repeat(64), kind: options.assetKind ?? "video", contentType: options.assetContentType, durationSec: asset.durationSec, provenance }) },
    brandFont: { findFirst: async () => null },
    sceneTemplate: {
      findFirst: async () => template,
      create: async ({ data }: { data: object }) => { writes.push("create"); return { ...template, ...data }; },
      updateMany: async () => { writes.push("update"); return { count: 1 }; },
      findUniqueOrThrow: async () => template,
    },
  };
  const run = <T>(operation: () => Promise<T>) =>
    withDatabaseScope(createDatabaseScope({ createClient: () => ({ client: client as never, dispose: async () => {} }) }), operation);
  return { client, writes, log, run };
}

const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: { code?: string }) => error.code ?? String(error));

describe("a video Scene Template range must lie within its stored asset", () => {
  test("the shared definition-asset check accepts a range inside the asset and refuses one past its end", async () => {
    const { client } = fakeDatabase({ durationSec: 2 });
    const check = (definition: ReturnType<typeof videoDefinition>, db = client) =>
      refusal(assertDefinitionAsset(db as never, scope, PROFILE, definition as never));
    expect(await check(videoDefinition(0, 2))).toBeNull();
    expect(await check(videoDefinition(5, 6))).toBe("scene_template_asset_range_invalid");
    expect(await check(videoDefinition(1, 2.5))).toBe("scene_template_asset_range_invalid");
    expect(await check(videoDefinition(0, 1), fakeDatabase({ durationSec: null }).client)).toBe("scene_template_asset_range_invalid");
  });

  test("create refuses the range and writes nothing", async () => {
    const { run, writes } = fakeDatabase({ durationSec: 2 });
    const code = await run(() => refusal(sceneTemplateService.create(scope, PROFILE, { name: "Intro", role: "intro", definition: videoDefinition(5, 6), makeDefault: true })));
    expect(code).toBe("scene_template_asset_range_invalid");
    expect(writes).toEqual([]);
  });

  test("update refuses the range and writes nothing", async () => {
    const { run, writes } = fakeDatabase({ durationSec: 2 });
    const code = await run(() => refusal(sceneTemplateService.update(scope, PROFILE, TEMPLATE, { expectedRevision: 1, definition: videoDefinition(5, 6) })));
    expect(code).toBe("scene_template_asset_range_invalid");
    expect(writes).toEqual([]);
  });

  test("campaign Apply Scene's freeze refuses a stored template whose range left its asset", async () => {
    // Campaign preview and mutation both freeze through `freezeForInsertion`.
    const { run } = fakeDatabase({ durationSec: 0.5 });
    const code = await run(() => refusal(sceneTemplateService.freezeForInsertion(scope, PROFILE, TEMPLATE, { id: crypto.randomUUID(), anchorSec: 0 })));
    expect(code).toBe("scene_template_asset_range_invalid");
  });
});

const textDefinition = (fontAsset?: { kind: "brand_font"; id: string; fingerprint: string }) => ({
  schemaVersion: 1, durationSec: 3,
  content: { kind: "text", text: "Hello", fontFamily: "Acme", ...(fontAsset ? { fontAsset } : {}), color: "#ffffff", backgroundColor: "#000000", align: "center", sizePct: 8 },
  motion: { entrance: "none", exit: "none" },
}) as never;

describe("uploads in a Scene Template need the upload entitlement", () => {
  const creator: BrandActorScope = { ...scope, pricingTier: "creator", isPersonalWorkspace: true };
  const pro: BrandActorScope = { ...scope, pricingTier: "pro", isPersonalWorkspace: true };

  test("an uploaded image or video, or a custom font, is a new selection a Creator cannot make", async () => {
    const uploaded = fakeDatabase({ durationSec: 2 }).client;
    await expect(refusal(assertDefinitionUploadAllowed(uploaded as never, creator, videoDefinition(0, 1) as never))).resolves.toBe("plan_feature_required");
    await expect(refusal(assertDefinitionUploadAllowed(uploaded as never, creator, textDefinition({ kind: "brand_font", id: ASSET, fingerprint: "f".repeat(64) })))).resolves.toBe("plan_feature_required");
  });

  test("built-in text, generated media, and a plan with uploads all pass", async () => {
    const uploaded = fakeDatabase({ durationSec: 2 }).client;
    const generated = fakeDatabase({ durationSec: 2 }, { provenance: "generated" }).client;
    expect(await refusal(assertDefinitionUploadAllowed(uploaded as never, creator, textDefinition()))).toBeNull();
    expect(await refusal(assertDefinitionUploadAllowed(generated as never, creator, videoDefinition(0, 1) as never))).toBeNull();
    expect(await refusal(assertDefinitionUploadAllowed(uploaded as never, pro, videoDefinition(0, 1) as never))).toBeNull();
  });

  test("create refuses an uploaded asset on a Creator and writes nothing; a generated one is created", async () => {
    const refused = fakeDatabase({ durationSec: 2 });
    const code = await refused.run(() => refusal(sceneTemplateService.create(creator, PROFILE, { name: "Intro", role: "intro", definition: videoDefinition(0, 1) })));
    expect(code).toBe("plan_feature_required");
    expect(refused.writes).toEqual([]);
    const generated = fakeDatabase({ durationSec: 2 }, { provenance: "generated" });
    expect(await generated.run(() => refusal(sceneTemplateService.create(creator, PROFILE, { name: "Intro", role: "intro", definition: videoDefinition(0, 1) })))).toBeNull();
    expect(generated.writes).toEqual(["create", "edited"]);
  });

  test("inserting a template whose asset is an upload is a new selection too", async () => {
    const { run } = fakeDatabase({ durationSec: 2 });
    expect(await run(() => refusal(sceneTemplateService.freezeForInsertion(creator, PROFILE, TEMPLATE, { id: crypto.randomUUID(), anchorSec: 0 })))).toBe("plan_feature_required");
    expect(await run(() => refusal(sceneTemplateService.freezeForInsertion(pro, PROFILE, TEMPLATE, { id: crypto.randomUUID(), anchorSec: 0 })))).toBeNull();
  });

  test("an update that keeps its upload stays allowed; one that swaps it for another upload does not", async () => {
    const keep = fakeDatabase({ durationSec: 2 });
    expect(await keep.run(() => refusal(sceneTemplateService.update(creator, PROFILE, TEMPLATE, { expectedRevision: 1, name: "Renamed" })))).toBeNull();
    expect(keep.writes).toEqual(["update", "edited"]);
    const swap = fakeDatabase({ durationSec: 2 });
    const other = { ...videoDefinition(0, 1), content: { ...videoDefinition(0, 1).content, asset: { kind: "visual_asset", id: ASSET, fingerprint: "a".repeat(64) } } };
    swap.client.visualAsset.findFirst = async () => ({ fingerprint: "a".repeat(64), kind: "video", durationSec: 2, provenance: "uploaded" }) as never;
    expect(await swap.run(() => refusal(sceneTemplateService.update(creator, PROFILE, TEMPLATE, { expectedRevision: 1, definition: other })))).toBe("plan_feature_required");
    expect(swap.writes).toEqual([]);
  });
});

describe("a scene in a locked kit", () => {
  // A Pro-sized plan (2 kits) with three: PROFILE is the oldest and not the default.
  const pro: BrandActorScope = { ...scope, pricingTier: "pro", isPersonalWorkspace: true };
  const kits = [{ id: PROFILE, editedAt: new Date(1) }, { id: "other-1", editedAt: new Date(3) }, { id: "other-2", editedAt: new Date(2) }];
  const generated = { kits, provenance: "generated", defaultId: null };

  test("create and a non-cleanup update are refused before any write", async () => {
    const created = fakeDatabase({ durationSec: 2 }, generated);
    expect(await created.run(() => refusal(sceneTemplateService.create(pro, PROFILE, { name: "Intro", role: "intro", definition: videoDefinition(0, 1) })))).toBe("brand_kit_locked");
    expect(created.writes).toEqual([]);
    const updated = fakeDatabase({ durationSec: 2 }, generated);
    expect(await updated.run(() => refusal(sceneTemplateService.update(pro, PROFILE, TEMPLATE, { expectedRevision: 1, name: "Renamed" })))).toBe("brand_kit_locked");
    expect(updated.writes).toEqual([]);
  });

  test("clearing a default is cleanup and never writes editedAt; deleting stays open", async () => {
    const cleared = fakeDatabase({ durationSec: 2 }, generated);
    expect(await cleared.run(() => refusal(sceneTemplateService.update(pro, PROFILE, TEMPLATE, { expectedRevision: 1, makeDefault: false })))).toBeNull();
    expect(cleared.writes).toEqual(["update"]);
    const deleted = fakeDatabase({ durationSec: 2 }, generated);
    deleted.client.sceneTemplate.updateMany = async () => { deleted.writes.push("delete"); return { count: 1 }; };
    (deleted.client as unknown as { $transaction: unknown }).$transaction = async (operation: (tx: unknown) => Promise<unknown>) => operation(deleted.client);
    deleted.client.$queryRaw = async () => { deleted.writes.push("lock owner"); return []; };
    expect(await deleted.run(() => refusal(sceneTemplateService.softDelete(pro, PROFILE, TEMPLATE, { expectedRevision: 1 })))).toBeNull();
    // The owner lock comes before any row, like every kit writer; cleanup writes no editedAt.
    expect(deleted.writes).toEqual(["lock owner", "delete"]);
  });

  test("the kit that is the default takes the edit and becomes the most recent", async () => {
    const asDefault = fakeDatabase({ durationSec: 2 }, { ...generated, defaultId: PROFILE });
    expect(await asDefault.run(() => refusal(sceneTemplateService.update(pro, PROFILE, TEMPLATE, { expectedRevision: 1, name: "Renamed" })))).toBeNull();
    expect(asDefault.writes).toEqual(["update", "edited"]);
  });
});

describe("Scene Template writers take the library lock first", () => {
  const imageDefinition = (id = ASSET) => ({
    schemaVersion: 1, durationSec: 3,
    content: { kind: "image", asset: { kind: "visual_asset", id, fingerprint: "e".repeat(64) }, fit: "contain", backgroundColor: "#000000" },
    motion: { entrance: "none", exit: "none" },
  }) as never;

  test("create: the library lock and the file's row lock come before the owner lock and every write", async () => {
    const { run, log, writes } = fakeDatabase({ durationSec: 2 });
    expect(await run(() => refusal(sceneTemplateService.create(scope, PROFILE, { name: "Intro", role: "intro", definition: videoDefinition(0, 1) })))).toBeNull();
    expect(log).toEqual(["library lock", "share asset", "lock owner"]);
    expect(writes).toEqual(["create", "edited"]);
  });

  test("update with a new definition: the same order; without one, no library statement", async () => {
    const changed = fakeDatabase({ durationSec: 2 });
    expect(await changed.run(() => refusal(sceneTemplateService.update(scope, PROFILE, TEMPLATE, { expectedRevision: 1, definition: videoDefinition(0, 1) })))).toBeNull();
    expect(changed.log).toEqual(["library lock", "share asset", "lock owner"]);
    const renamed = fakeDatabase({ durationSec: 2 });
    expect(await renamed.run(() => refusal(sceneTemplateService.update(scope, PROFILE, TEMPLATE, { expectedRevision: 1, name: "Renamed" })))).toBeNull();
    expect(renamed.log).toEqual(["lock owner"]);
  });

  test("a definition with no library file takes no library lock", async () => {
    const { run, log } = fakeDatabase({ durationSec: 2 });
    const color = { schemaVersion: 1, durationSec: 2, content: { kind: "color", color: "#111827" }, motion: { entrance: "none", exit: "none" } } as never;
    expect(await run(() => refusal(sceneTemplateService.create(scope, PROFILE, { name: "Plain", role: "intro", definition: color })))).toBeNull();
    expect(log).toEqual(["lock owner"]);
  });

  test("a file deleted a moment ago is refused with the asset refusal, before the owner lock or any write", async () => {
    const created = fakeDatabase({ durationSec: 2 }, { assetLive: false });
    expect(await created.run(() => refusal(sceneTemplateService.create(scope, PROFILE, { name: "Intro", role: "intro", definition: videoDefinition(0, 1) })))).toBe("scene_template_asset_invalid");
    expect(created.log).toEqual(["library lock", "share asset"]);
    expect(created.writes).toEqual([]);
    const updated = fakeDatabase({ durationSec: 2 }, { assetLive: false });
    expect(await updated.run(() => refusal(sceneTemplateService.update(scope, PROFILE, TEMPLATE, { expectedRevision: 1, definition: videoDefinition(0, 1) })))).toBe("scene_template_asset_invalid");
    expect(updated.log).toEqual(["library lock", "share asset"]);
    expect(updated.writes).toEqual([]);
  });

  test("SQLSTATE 40001 on the guard's row lock once: the wrapper retries and the second attempt refuses cleanly", async () => {
    const fixture = fakeDatabase({ durationSec: 2 }, { assetLive: false, failShareTimes: 1 });
    const code = await fixture.run(() => refusal(sceneTemplateService.update(scope, PROFILE, TEMPLATE, { expectedRevision: 1, definition: videoDefinition(0, 1) })));
    expect(code).toBe("scene_template_asset_invalid");
    expect(fixture.log).toEqual(["library lock", "share asset", "library lock", "share asset"]);
    expect(fixture.writes).toEqual([]);
  });

  test("the transaction stays Serializable inside the retry wrapper", async () => {
    const fixture = fakeDatabase({ durationSec: 2 });
    const options: unknown[] = [];
    (fixture.client as unknown as { $transaction: unknown }).$transaction = async (operation: (tx: unknown) => Promise<unknown>, transactionOptions?: { isolationLevel?: string }) => {
      options.push(transactionOptions?.isolationLevel);
      return operation(fixture.client);
    };
    await fixture.run(() => sceneTemplateService.create(scope, PROFILE, { name: "Intro", role: "intro", definition: videoDefinition(0, 1) }));
    expect(options).toEqual(["Serializable"]);
  });

  test("an animated image is allowed as a scene's image media", async () => {
    const { run, writes, log } = fakeDatabase({ durationSec: 2 }, { assetKind: "image", assetContentType: "image/gif" });
    expect(await run(() => refusal(sceneTemplateService.create(scope, PROFILE, { name: "Outro", role: "outro", definition: imageDefinition() })))).toBeNull();
    expect(writes).toEqual(["create", "edited"]);
    expect(log[0]).toBe("library lock");
  });
});
