import { describe, expect, test } from "bun:test";
import { DEFAULT_CAPTION_PRESET, type BrandTemplateSummary } from "@narriflow/validators";
import { styleFontIds } from "./upload-lock";

const font = (id: string) => ({ kind: "brand_font", id, fingerprint: "a".repeat(64) });

describe("styleFontIds", () => {
  test("a look in built-in fonts holds no upload", () => {
    expect(styleFontIds({ captionPreset: DEFAULT_CAPTION_PRESET, title: null })).toEqual([]);
  });

  test("lists the caption font and the title font, both uploads a copy would use again", () => {
    const captionPreset = { ...DEFAULT_CAPTION_PRESET, fontAsset: font("11111111-1111-4111-8111-111111111111") } as BrandTemplateSummary["captionPreset"];
    const title = { style: { fontAsset: font("22222222-2222-4222-8222-222222222222") } } as unknown as BrandTemplateSummary["title"];
    expect(styleFontIds({ captionPreset, title })).toEqual(["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"]);
  });
});
