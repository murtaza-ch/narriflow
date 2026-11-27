import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack } from "@narriflow/validators";
import { transcriptionStartInput } from "./use-project-generation";

describe("what Start transcription sends", () => {
  const form = new FormData();
  form.set("languageCode", "en");
  form.set("clipLengthPreset", "30_to_60s");

  test("a committed pack sends its own settings, whatever the form holds", () => {
    const committed = { contentPack: buildGenerationContentPack({ clipCountTarget: 6 }), languageCode: "fr" };
    expect(transcriptionStartInput(form, committed)).toEqual({ ...committed, forceRegenerate: false });
  });

  test("otherwise the form's settings and language", () => {
    expect(transcriptionStartInput(form, null)).toMatchObject({ forceRegenerate: false, languageCode: "en", contentPack: { clipLengthPreset: "30_to_60s" } });
  });
});
