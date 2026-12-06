import { describe, expect, test } from "bun:test";
import { assertKitsEditable, editableKitIds, markKitsEdited, readEditableKitIds } from "./brand-kit-eligibility";
import type { BrandActorScope } from "./brand-ownership";

const at = (value: number) => new Date(value);
const ids = (set: ReadonlySet<string>) => [...set].sort();

describe("which kits a plan lets an owner edit", () => {
  const kits = [
    { id: "a", editedAt: at(10) },
    { id: "b", editedAt: at(30) },
    { id: "c", editedAt: at(20) },
    { id: "d", editedAt: at(5) },
  ];

  test("the live default comes first, then the most recently edited, up to the plan's count", () => {
    expect(ids(editableKitIds(kits, "d", 2))).toEqual(["b", "d"]);
    expect(ids(editableKitIds(kits, null, 2))).toEqual(["b", "c"]);
    expect(ids(editableKitIds(kits, "a", 3))).toEqual(["a", "b", "c"]);
  });

  test("ties in recency break by id, ascending", () => {
    const tied = [{ id: "z", editedAt: at(1) }, { id: "m", editedAt: at(1) }, { id: "q", editedAt: at(1) }];
    expect(ids(editableKitIds(tied, null, 1))).toEqual(["m"]);
    expect(ids(editableKitIds(tied, null, 2))).toEqual(["m", "q"]);
  });

  test("a default that is not one of the kits gives nobody the first slot", () => {
    expect(ids(editableKitIds(kits, "gone", 1))).toEqual(["b"]);
  });

  test("every kit is editable within the count, and none on a plan with no kits", () => {
    expect(ids(editableKitIds(kits, null, 4))).toEqual(["a", "b", "c", "d"]);
    expect(ids(editableKitIds(kits, null, 10))).toEqual(["a", "b", "c", "d"]);
    expect(editableKitIds(kits, "a", 0).size).toBe(0);
  });

  test("does not reorder the caller's list", () => {
    const copy = [...kits];
    editableKitIds(copy, "d", 1);
    expect(copy).toEqual(kits);
  });
});

const WORKSPACE = "00000000-0000-4000-8000-0000000000a1";
const OWNER = "00000000-0000-4000-8000-0000000000e1";
const scope = (pricingTier: string, isPersonalWorkspace = true): BrandActorScope => ({
  actorUserId: OWNER, workspaceId: WORKSPACE, workspaceOwnerUserId: OWNER, role: "owner", status: "active", pricingTier, isPersonalWorkspace,
});

/** The reads and the lock the check takes, recorded in order. */
function fakeTx(kits: Array<{ id: string; editedAt: Date }>, defaultId: string | null = null) {
  const log: string[] = [];
  const writes: Array<Record<string, unknown>> = [];
  const tx = {
    $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      log.push(`lock ${String(values[0])}`);
      return [];
    },
    brandProfile: {
      findMany: async () => { log.push("read kits"); return kits; },
      updateMany: async (args: Record<string, unknown>) => { log.push("write editedAt"); writes.push(args); return { count: 1 }; },
    },
    user: { findUnique: async () => ({ defaultBrandProfileId: defaultId }) },
    workspace: { findUnique: async () => ({ defaultBrandProfileId: defaultId }) },
  };
  return { tx: tx as never, log, writes };
}

describe("the kit check", () => {
  const three = [{ id: "p1", editedAt: at(1) }, { id: "p2", editedAt: at(3) }, { id: "p3", editedAt: at(2) }];

  test("takes the owner's kit lock before it reads any kit", async () => {
    const { tx, log } = fakeTx(three);
    await assertKitsEditable(tx, scope("business"), ["p1"]);
    expect(log).toEqual([`lock brand-profiles:user:${OWNER}`, "read kits"]);
    const shared = fakeTx(three);
    await assertKitsEditable(shared.tx, scope("business", false), ["p1"]);
    expect(shared.log[0]).toBe(`lock brand-profiles:workspace:${WORKSPACE}`);
  });

  test("refuses a locked kit with a typed payment refusal naming the plan's count and the tier that fits", async () => {
    const { tx, writes } = fakeTx(three);
    const error = await assertKitsEditable(tx, scope("pro"), ["p1"]).catch((caught) => caught);
    expect(error).toMatchObject({
      code: "brand_kit_locked",
      kind: "payment_required",
      details: { profileId: "p1", limit: "brandProfiles", max: 2, currentTier: "pro", requiredTier: "business" },
    });
    expect(writes).toEqual([]);
  });

  test("lets the default through whatever its recency, and locks the kit it displaced", async () => {
    const asDefault = fakeTx(three, "p1");
    expect(await assertKitsEditable(asDefault.tx, scope("pro"), ["p1"])).toEqual(["p1"]);
    const displaced = fakeTx(three, "p1");
    await expect(assertKitsEditable(displaced.tx, scope("pro"), ["p3"])).rejects.toMatchObject({ code: "brand_kit_locked" });
  });

  test("checks every affected kit and refuses the lot when one is locked", async () => {
    const { tx } = fakeTx(three);
    await expect(assertKitsEditable(tx, scope("pro"), ["p2", "p3", "p1"])).rejects.toMatchObject({ details: { profileId: "p1" } });
    expect(await assertKitsEditable(fakeTx(three).tx, scope("pro"), ["p2", "p3"])).toEqual(["p2", "p3"]);
  });

  test("ignores ids that are not live kits of the owner, and passes within the count", async () => {
    expect(await assertKitsEditable(fakeTx(three).tx, scope("pro"), ["missing"])).toEqual([]);
    expect(await assertKitsEditable(fakeTx(three).tx, scope("business"), ["p1", "p2", "p3"])).toEqual(["p1", "p2", "p3"]);
  });

  test("a plan with no kits can edit none", async () => {
    await expect(assertKitsEditable(fakeTx(three).tx, scope("free"), ["p2"])).rejects.toMatchObject({ code: "brand_kit_locked" });
  });

  test("the read model flags the same kits, without taking the lock", async () => {
    const { tx, log } = fakeTx(three);
    expect(ids(await readEditableKitIds(tx, scope("pro")))).toEqual(["p2", "p3"]);
    expect(log).toEqual(["read kits"]);
  });

  test("editedAt is written only when asked, for live kits, once", async () => {
    const { tx, writes } = fakeTx(three);
    await markKitsEdited(tx, []);
    expect(writes).toEqual([]);
    await markKitsEdited(tx, ["p2"]);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ where: { id: { in: ["p2"] }, deletedAt: null }, data: { editedAt: expect.any(Date) } });
  });
});
