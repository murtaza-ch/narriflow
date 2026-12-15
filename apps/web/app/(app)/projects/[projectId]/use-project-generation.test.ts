import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack } from "@narriflow/validators";
import { transcriptionStartInput } from "./use-project-generation";

describe("what Start transcription sends", () => {
  const form = new FormData();
  form.set("languageCode", "en");
  form.set("maxClips", "5");
  form.append("clipLengthRanges", "60_to_89s");
  form.append("clipLengthRanges", "30_to_59s");

  test("a committed pack sends its own settings, whatever the form holds", () => {
    const committed = { contentPack: buildGenerationContentPack({ maxClips: 6 }), languageCode: "fr" };
    expect(transcriptionStartInput(form, committed)).toEqual({ ...committed, forceRegenerate: false });
  });

  test("otherwise the form's settings and language", () => {
    expect(transcriptionStartInput(form, null)).toMatchObject({ forceRegenerate: false, languageCode: "en", contentPack: { maxClips: 5, clipLengthRanges: ["30_to_59s", "60_to_89s"] } });
  });
});
