import { describe, expect, test } from "bun:test";
import { draftAfterSavedName, nameToSave } from "./brand-name";

describe("committing the brand name", () => {
  test("an edit is saved, trimmed", () => {
    expect(nameToSave("  Acme Studio ", "Acme")).toBe("Acme Studio");
  });

  test("a second commit of the name already saving sends nothing (focus moving twice)", () => {
    // The first commit made "Acme Studio" the latest name while its PATCH is out.
    expect(nameToSave("Acme Studio", "Acme Studio")).toBeNull();
  });

  test("a newer name typed while a save is out is saved after it", () => {
    expect(nameToSave("Acme Studios", "Acme Studio")).toBe("Acme Studios");
  });

  test("going back to the saved name while another is saving is still a change", () => {
    // Saved "Acme", saving "Acme Studio": the latest is "Acme Studio", so "Acme" must be written again.
    expect(nameToSave("Acme", "Acme Studio")).toBe("Acme");
  });

  test("an empty name is never saved", () => {
    expect(nameToSave("   ", "Acme")).toBeNull();
  });
});

describe("the field when the saved name changes", () => {
  test("follows a save that landed", () => {
    expect(draftAfterSavedName("Acme Studio", "Acme", "Acme Studio", "Acme Studio")).toBe("Acme Studio");
  });

  test("keeps a newer name typed while the save was out", () => {
    expect(draftAfterSavedName("Acme Studios", "Acme", "Acme Studio", "Acme Studio")).toBe("Acme Studios");
  });

  test("follows another session's rename when the field holds no edit", () => {
    expect(draftAfterSavedName("Acme", "Acme", null, "Acme Co")).toBe("Acme Co");
  });
});
