import { expect, test } from "bun:test";
import { exportBundleSizeIssue, MAX_EXPORT_BUNDLE_INPUT_BYTES } from "./campaign-operation";

test("a ZIP takes files up to its limit, and the refusal names a size over it", () => {
  expect(exportBundleSizeIssue(MAX_EXPORT_BUNDLE_INPUT_BYTES)).toBeNull();
  // One byte over still reads as more than the limit.
  expect(exportBundleSizeIssue(MAX_EXPORT_BUNDLE_INPUT_BYTES + 1)).toBe("One ZIP holds up to 4 GB, and these files are 4.1 GB. Choose fewer clips.");
});
