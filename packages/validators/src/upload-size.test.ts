import { expect, test } from "bun:test";
import { MAX_UPLOAD_SIZE_BYTES, MAX_UPLOAD_SIZE_LABEL } from ".";

test("the upload size label names the one upload limit", () => {
  expect(MAX_UPLOAD_SIZE_LABEL).toBe(`${MAX_UPLOAD_SIZE_BYTES / 1024 ** 3} GB`);
  expect(MAX_UPLOAD_SIZE_LABEL).toBe("10 GB");
});
