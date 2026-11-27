import { describe, expect, test } from "bun:test";
import { buildGenerationContentPack } from "./integration";
import { storedPackStart } from "./generation-draft";

describe("what a stored pack starts with", () => {
  const row = { id: "pack-1", draft: false, finishing: null, ...buildGenerationContentPack({ clipCountTarget: 6 }) };

  test("Configure's pack runs in the language its record keeps, even detection over the Project's", () => {
    expect(storedPackStart({ ...row, configureDraft: { version: 2, languageCode: "fr", finishing: null } }, "en")).toEqual({
      contentPack: buildGenerationContentPack({ clipCountTarget: 6 }),
      languageCode: "fr",
    });
    expect(storedPackStart({ ...row, configureDraft: { version: 2, languageCode: null, finishing: null } }, "en").languageCode).toBeNull();
  });

  test("any other pack runs in the Project's language", () => {
    expect(storedPackStart({ ...row, configureDraft: null }, "en").languageCode).toBe("en");
  });
});
