import { describe, expect, test } from "bun:test";
import { PLAN_CATALOG } from "@narriflow/validators";
import {
  ADD_FONTS_HREF,
  copyAddsUpload,
  customFontGroup,
  fontCapNote,
  fontLimitNotice,
  fontMenuName,
  isUploadedAsset,
  kitIsLocked,
  kitLockedMessage,
  pickableAssets,
  pickableFonts,
} from "./brand-uploads";

const assets = [
  { id: "up", provenance: "uploaded" },
  { id: "gen", provenance: "generated" },
  { id: "frame", provenance: "extracted_frame" },
  { id: "unknown" },
];

describe("pickableAssets", () => {
  test("with the upload entitlement every asset is offered", () => {
    expect(pickableAssets(assets, true).map(({ id }) => id)).toEqual(["up", "gen", "frame", "unknown"]);
  });

  test("without it, uploads leave the picker and generated media stays", () => {
    expect(pickableAssets(assets, false).map(({ id }) => id)).toEqual(["gen", "frame", "unknown"]);
  });

  test("an upload already in use stays listed so it keeps showing", () => {
    expect(pickableAssets(assets, false, ["up"]).map(({ id }) => id)).toEqual(["up", "gen", "frame", "unknown"]);
  });

  test("never mutates the library it filters", () => {
    const before = [...assets];
    pickableAssets(assets, false);
    expect(assets).toEqual(before);
  });
});

describe("pickableFonts", () => {
  const fonts = [{ id: "a" }, { id: "b" }];
  test("every font is an upload: all with the entitlement, only the ones in use without it", () => {
    expect(pickableFonts(fonts, true)).toEqual(fonts);
    expect(pickableFonts(fonts, false)).toEqual([]);
    expect(pickableFonts(fonts, false, ["b"])).toEqual([{ id: "b" }]);
  });
});

test("isUploadedAsset is true only for a person's own upload", () => {
  expect(isUploadedAsset({ provenance: "uploaded" })).toBe(true);
  expect(isUploadedAsset({ provenance: "generated" })).toBe(false);
  expect(isUploadedAsset({})).toBe(false);
});

describe("copyAddsUpload", () => {
  test("with the upload entitlement a copy is never blocked", () => {
    expect(copyAddsUpload({ assetIds: ["up"], fontIds: ["f"] }, assets, true)).toBe(false);
  });

  test("without it, copying a held upload or font is blocked", () => {
    expect(copyAddsUpload({ assetIds: ["up"] }, assets, false)).toBe(true);
    expect(copyAddsUpload({ fontIds: ["f"] }, assets, false)).toBe(true);
  });

  test("generated and extracted media, and nothing held, copy freely", () => {
    expect(copyAddsUpload({ assetIds: ["gen", "frame", "unknown", "absent"] }, assets, false)).toBe(false);
    expect(copyAddsUpload({}, assets, false)).toBe(false);
  });
});

describe("the locked kit message", () => {
  test("names the plan's editable kit count from the catalog", () => {
    expect(kitLockedMessage("creator")).toBe(
      "Your plan lets you edit 1 brand kit. Make this kit the default or delete another to edit it.",
    );
    expect(kitLockedMessage("pro")).toBe(
      `Your plan lets you edit ${PLAN_CATALOG.pro.limits.brandProfiles} brand kits. Make this kit the default or delete another to edit it.`,
    );
  });

  test("a kit is shown locked only on a plan that has kits", () => {
    expect(kitIsLocked({ editable: false }, true)).toBe(true);
    expect(kitIsLocked({ editable: true }, true)).toBe(false);
    expect(kitIsLocked({ editable: false }, false)).toBe(false);
  });
});

describe("the font cap note", () => {
  test("states the paid plans' caps and stays quiet where there is none to state", () => {
    expect(fontCapNote("pro")).toBe("Your plan includes up to 3 custom fonts.");
    expect(fontCapNote("business")).toBe("Your plan includes up to 20 custom fonts.");
    expect(fontCapNote("creator")).toBeNull();
    expect(fontCapNote("free")).toBeNull();
  });
});

describe("the font limit a slot shows before uploading", () => {
  test("Pro at its 3 fonts offers Business and its 20", () => {
    expect(fontLimitNotice("pro", 3)).toEqual({ title: "You've used all 3 fonts", description: "Business includes 20 fonts.", upgradeTier: "business" });
    expect(fontLimitNotice("pro", 4)?.title).toBe("You've used all 3 fonts");
  });

  test("Business at its 20 fonts can only delete one", () => {
    expect(fontLimitNotice("business", 20)).toEqual({ title: "You've reached 20 fonts", description: "Delete a font to add another." });
  });

  test("room left: no message", () => {
    expect(fontLimitNotice("pro", 2)).toBeNull();
    expect(fontLimitNotice("business", 19)).toBeNull();
  });
});

describe("the menus' Custom fonts group", () => {
  const face = { name: "x" };
  const font = (id: string, family: string, extra: Partial<{ accessUrl: string | null; face: unknown; insertable: boolean }> = {}) => ({
    id,
    family,
    accessUrl: "https://storage.test/f",
    face,
    ...extra,
  });

  test("lists live library fonts by family name, without deleted, fileless or unmeasured ones", () => {
    const group = customFontGroup(
      [font("z", "Zeta"), font("a", "Alpha"), font("gone", "Gone", { insertable: false }), font("nofile", "No file", { accessUrl: null }), font("noface", "No face", { face: null })],
      true,
    );
    expect(group.fonts.map((entry) => entry.id)).toEqual(["a", "z"]);
    expect(group.empty).toBe(false);
  });

  test("with the entitlement and no fonts, asks for the empty line", () => {
    expect(customFontGroup([], true)).toEqual({ fonts: [], empty: true });
  });

  test("without the entitlement, only fonts already in use stay, and there is no empty line", () => {
    const fonts = [font("a", "Alpha"), font("b", "Beta", { insertable: false })];
    expect(customFontGroup(fonts, false, ["b"]).fonts.map((entry) => entry.id)).toEqual(["b"]);
    expect(customFontGroup(fonts, false)).toEqual({ fonts: [], empty: false });
  });

  test("a family is named without a file extension; Add fonts opens the Asset library", () => {
    expect(fontMenuName("Brand Sans.ttf")).toBe("Brand Sans");
    expect(fontMenuName("Brand Sans")).toBe("Brand Sans");
    expect(ADD_FONTS_HREF).toBe("/asset-library");
  });
});
