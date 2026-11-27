import { describe, expect, test } from "bun:test";
import { createDatabaseScope, withDatabaseScope } from "@narriflow/db/client";
import type { BrandActorScope } from "./brand-ownership";
import { assertDefinitionAsset, sceneTemplateService } from "./scene-template.service";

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

function fakeDatabase(asset: { durationSec: number | null }) {
  const writes: string[] = [];
  const template = { id: TEMPLATE, profileId: PROFILE, role: "intro", name: "Intro", revision: 1, fingerprint: "1".repeat(64),
    definition: videoDefinition(0, 1), deletedAt: null, profile: { defaultIntroSceneTemplateId: null, defaultOutroSceneTemplateId: null } };
  const client = {
    $transaction: async (operation: (tx: unknown) => Promise<unknown>) => operation(client),
    brandProfile: { findFirst: async () => ({ id: PROFILE }), update: async () => { writes.push("profile"); } },
    visualAsset: { findFirst: async () => ({ fingerprint: "e".repeat(64), kind: "video", durationSec: asset.durationSec }) },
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
  return { client, writes, run };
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
