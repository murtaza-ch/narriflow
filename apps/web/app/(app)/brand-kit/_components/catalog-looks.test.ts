import { describe, expect, mock, test } from "bun:test";
import { CAPTION_PRESETS } from "@narriflow/validators";
import { ApiError } from "@narriflow/api-client";

mock.module("next/navigation", () => ({
  RedirectType: { push: "push", replace: "replace" },
  redirect: () => {},
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/brand-kit",
  notFound: () => {},
}));
const { catalogActions, catalogBrandsOf, catalogCreate, lookForBrand, wasRefused } = await import("./catalog-looks");

const named = CAPTION_PRESETS[0]!;
const brand = { id: "40000000-0000-4000-8000-000000000001", name: "Acme", colors: { primaryColor: "#102A43", secondaryColor: "#F0B429" }, logoUrl: null, defaultTemplateId: null, lookNames: [] as string[] };
const pro = { tier: "pro" as const, headline: "Upgrade to save more looks", canManageBilling: true };

describe("catalog look actions", () => {
  const open = { canManage: true, createBlocked: null, brandUseBlocked: null };

  test("Use in a brand offers the one upgrade that unlocks it, not the brand plan's lower tier", () => {
    expect(catalogActions({ ...open, brandUseBlocked: { upgrade: pro } }, [], named.id).brandUse).toEqual({ upgrade: pro });
    expect(catalogActions(open, [], named.id).brandUse).toBe("menu");
  });

  test("when no plan lifts the limit, nothing is offered and the action is unavailable", () => {
    const blocked = { ...open, createBlocked: { upgrade: null }, brandUseBlocked: { upgrade: null } };
    expect(catalogActions(blocked, [], named.id)).toEqual({ brandUse: "blocked", duplicate: "blocked" });
  });

  test("a create already sent for this look can always be retried, even once the refreshed quota is full", () => {
    const full = { ...open, createBlocked: { upgrade: null }, brandUseBlocked: { upgrade: null } };
    const sent = { target: brand.id, presetId: named.id, body: lookForBrand(named, brand), key: "k" };
    expect(catalogActions(full, [sent], named.id).brandUse).toBe("menu");
    expect(catalogActions(full, [{ ...sent, target: "duplicate" }], named.id).duplicate).toBe("ok");
    // Another look is new work: the limit applies.
    expect(catalogActions(full, [sent], CAPTION_PRESETS[1]!.id).brandUse).toBe("blocked");
  });
});

describe("a catalog create's retry", () => {
  test("keeps the name and key it was first sent with, though the refreshed brand now lists that name", () => {
    const first = catalogCreate([], brand.id, named.id, () => lookForBrand(named, brand), () => "key-1");
    const refreshed = { ...brand, lookNames: [first.body.name], defaultTemplateId: "50000000-0000-4000-8000-000000000001" };
    const retry = catalogCreate([first], brand.id, named.id, () => lookForBrand(named, refreshed), () => "key-2");
    expect(retry).toBe(first);
    expect(retry.body).toMatchObject({ name: named.name, makeDefault: true });
  });

  test("another brand or another look is a new create", () => {
    const first = catalogCreate([], brand.id, named.id, () => lookForBrand(named, brand), () => "key-1");
    expect(catalogCreate([first], "other", named.id, () => lookForBrand(named, brand), () => "key-2").key).toBe("key-2");
    expect(catalogCreate([first], brand.id, CAPTION_PRESETS[1]!.id, () => lookForBrand(CAPTION_PRESETS[1]!, brand), () => "key-3").key).toBe("key-3");
  });
});

describe("a catalog create that failed", () => {
  test("a lost response is not a refusal: the create stays to replay; only a definite 4xx drops it", () => {
    const lost = new ApiError({ code: "network_error", message: "Could not reach the server.", status: 0 });
    expect(wasRefused(lost)).toBe(false);
    expect(wasRefused(new ApiError({ code: "internal_error", message: "Boom", status: 502 }))).toBe(false);
    expect(wasRefused(new TypeError("Unexpected response body"))).toBe(false);
    expect(wasRefused(new ApiError({ code: "plan_limit_reached", message: "Full", status: 403 }))).toBe(true);
    expect(wasRefused(new ApiError({ code: "brand_profile_not_found", message: "Gone", status: 404 }))).toBe(true);
  });

  test("another create sent meanwhile does not replace it: each unconfirmed create replays its own body and key", () => {
    const first = catalogCreate([], brand.id, named.id, () => lookForBrand(named, brand), () => "key-1");
    const other = catalogCreate([first], "duplicate", CAPTION_PRESETS[1]!.id, () => lookForBrand(CAPTION_PRESETS[1]!, brand), () => "key-2");
    const refreshed = { ...brand, lookNames: [first.body.name], defaultTemplateId: "50000000-0000-4000-8000-000000000001" };
    expect(catalogCreate([first, other], brand.id, named.id, () => lookForBrand(named, refreshed), () => "key-3")).toBe(first);
    const full = { canManage: true, createBlocked: { upgrade: null }, brandUseBlocked: { upgrade: null } };
    expect(catalogActions(full, [first, other], named.id).brandUse).toBe("menu");
  });
});

describe("the brands a catalog look can be added to", () => {
  const profile = (id: string, editable: boolean) => ({
    id,
    name: `Brand ${id}`,
    identity: { primaryColor: "#102A43", secondaryColor: "#F0B429", accentColor: null },
    logoUrl: null,
    defaultTemplateId: null,
    templates: [{ id: "look-1" }],
    editable,
  });
  const profiles = [profile("a", true), profile("b", false)] as unknown as Parameters<typeof catalogBrandsOf>[0];
  const looks = [{ id: "look-1", name: "Bold pop" }];

  test("a brand the plan has locked is carried through as locked, so it can't be a destination", () => {
    const brands = catalogBrandsOf(profiles, looks, true);
    expect(brands.map(({ id, locked }) => [id, locked])).toEqual([["a", false], ["b", true]]);
    expect(brands[0]!.lookNames).toEqual(["Bold pop"]);
  });

  test("on a plan without kits nothing is marked locked: the page already explains the plan", () => {
    expect(catalogBrandsOf(profiles, looks, false).every((brand) => !brand.locked)).toBe(true);
  });
});
