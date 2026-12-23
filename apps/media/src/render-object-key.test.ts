import { expect, test } from "bun:test";
import { classifyRenderObjectKey, clipExportAttemptStorageKey, isAttemptUniqueProjectRenderObjectKey } from "./render-object-key";

test("render object key diagnostics use one namespace vocabulary", () => {
  expect(
    classifyRenderObjectKey(
      "projects/project/renders/clip/9x16-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.mp4",
    ),
  ).toBe("attempt_unique_render");
  expect(
    classifyRenderObjectKey(
      "projects/project/exports/export/variant-9x16-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.mp4",
    ),
  ).toBe("attempt_unique_export");
  expect(classifyRenderObjectKey("projects/project/source/input.mp4")).toBe(
    "other",
  );
});

test("an Editor Package's key ends in .zip and is still unique to its attempt", () => {
  const key = (deliverable?: "video" | "editor_package") => clipExportAttemptStorageKey({ projectId: "project", exportId: "export", variantId: "variant",
    aspectRatioSlug: "9x16", attemptId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", deliverable });
  expect(key("editor_package")).toBe("projects/project/exports/export/variant-9x16-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.zip");
  expect(key("video")).toBe(key());
  expect(key()).toEndWith(".mp4");
  for (const value of [key(), key("editor_package")]) expect(isAttemptUniqueProjectRenderObjectKey(value, "project")).toBe(true);
});
