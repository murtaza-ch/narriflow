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

  test("the clip limit round-trips from the form's field", () => {
    expect(readContentPackFromForm(form({ maxClips: "22" })).maxClips).toBe(22);
  });
});

test("speech cleanup defaults off and travels through the form as one JSON field", () => {
  expect(readContentPackFromForm(new FormData()).speechCleanup).toEqual({ mode: "off" });
  const ai = { mode: "ai", pauses: "aggressive", fillers: "light", badTakes: true };
  expect(readContentPackFromForm(form({ speechCleanup: JSON.stringify(ai) })).speechCleanup).toEqual(ai);
  // A value outside the schema, or not JSON, is off rather than a failed submit.
  expect(readContentPackFromForm(form({ speechCleanup: JSON.stringify({ mode: "ai" }) })).speechCleanup).toEqual({ mode: "off" });
  expect(readContentPackFromForm(form({ speechCleanup: "{" })).speechCleanup).toEqual({ mode: "off" });
});

test("Add emojis defaults off and travels through the form", () => {
  expect(readContentPackFromForm(new FormData()).addEmojis).toBe(false);
  // The regenerate form posts the switch as a hidden "true"/"false" field.
  expect(readContentPackFromForm(form({ addEmojis: "true" })).addEmojis).toBe(true);
});
