import { describe, expect, test } from "bun:test";
import { readContentPackFromForm } from "./content-pack-form";

/** The project page's regenerate form, as it posts its fields. */
function form(fields: Record<string, string | string[]>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const entry of Array.isArray(value) ? value : [value]) data.append(key, entry);
  }
  return data;
}

describe("content pack form parsing", () => {
  test("missing timeframe fields parse as null", () => {
    const contentPack = readContentPackFromForm(new FormData());

    expect(contentPack.processingStartSec).toBeNull();
    expect(contentPack.processingEndSec).toBeNull();
  });

  test("selected caption preset id is preserved", () => {
    expect(readContentPackFromForm(form({ captionPreset: "karaoke" })).captionPreset).toBe("karaoke");
  });

  test("advanced controls round-trip from the form's fields", () => {
    const contentPack = readContentPackFromForm(form({ clipCountTarget: "22", platformTargets: ["tiktok"], toneConstraints: "energetic, punchy" }));
    expect(contentPack.clipCountTarget).toBe(22);
    expect(contentPack.platformTargets).toEqual(["tiktok"]);
    expect(contentPack.toneConstraints).toEqual(["energetic", "punchy"]);
  });
});

test("silence and filler-word removal default off and travel through the form", () => {
  expect(readContentPackFromForm(new FormData())).toMatchObject({ removeSilences: false, removeFillerWords: false });
  expect(readContentPackFromForm(form({ removeSilences: "true", removeFillerWords: "true" }))).toMatchObject({ removeSilences: true, removeFillerWords: true });
});

test("Add emojis defaults off and travels through the form", () => {
  expect(readContentPackFromForm(new FormData()).addEmojis).toBe(false);
  // The regenerate form posts the switch as a hidden "true"/"false" field.
  expect(readContentPackFromForm(form({ addEmojis: "true" })).addEmojis).toBe(true);
});
